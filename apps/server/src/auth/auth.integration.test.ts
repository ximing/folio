import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../app.js';
import { config } from '../config.js';
import { users, oidcIdentities } from '../db/schema.js';
import { setDb } from '../db/index.js';
import { closeIsolatedDb, connectIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';
import { loginIdentity } from './oidc.service.js';

const isoCtx = inject('isolatedDb');
const runDb = isoCtx.available ? describe : describe.skip;

function cookieHeaderFrom(res: { cookies: Array<{ name: string; value: string }> }): string {
  return res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

runDb('Auth, PAT & OIDC identity integration (real PG)', () => {
  let iso: IsolatedDb;
  let app: FastifyInstance;

  beforeAll(async () => {
    iso = connectIsolatedDb(isoCtx.schemaName!);
    app = await buildApp({ db: iso.db });
  });

  afterAll(async () => {
    await app.close();
    setDb(null);
    await closeIsolatedDb(iso);
  });

  it('closed registration keeps existing accounts and denies provisioning and email linking', async () => {
    const email = 'private-' + Date.now() + '@example.com';
    const credentials = { email, password: 'password1234' };
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: credentials });
    expect(reg.statusCode).toBe(201);
    const cfg = {
      issuer: 'https://id.example.com', issuerHost: 'id.example.com', clientId: 'folio',
      clientSecret: 'test', redirectUri: 'https://app.example.com/callback',
      audience: 'folio-api', scopes: 'openid profile email',
    };
    const bound = await loginIdentity(cfg, 'known', { email: 'known@example.com' });
    expect(bound).toMatchObject({ jit: true });
    // Other suites create users in the same test schema in parallel.
    const rejectedEmails = ['unknown@example.com', 'new@example.com'];
    const original = config.REGISTRATION_ENABLED;
    config.REGISTRATION_ENABLED = false;
    try {
      const status = await app.inject({ method: 'GET', url: '/api/auth/oidc/status' });
      expect(status.json()).toMatchObject({ registrationEnabled: false });
      for (const payload of [{}, credentials, { ...credentials, email: 'unknown@example.com' }]) {
        const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload });
        expect(res.statusCode).toBe(403);
        expect(res.body).toContain('REGISTRATION_DISABLED');
        expect(res.body).toContain('无权限');
      }
      const login = (payload: typeof credentials) =>
        app.inject({ method: 'POST', url: '/api/auth/login', payload });
      expect((await login(credentials)).statusCode).toBe(200);
      expect((await login({ ...credentials, email: 'unknown@example.com' })).statusCode).toBe(403);
      expect((await login({ ...credentials, password: 'wrong-password' })).statusCode).toBe(403);
      expect(await loginIdentity(cfg, 'known', {})).toMatchObject({ jit: false });
      const denied = { error: 'OIDC_ACCESS_DENIED' };
      expect(await loginIdentity({ ...cfg, issuer: 'https://other.example.com' }, 'known', {})).toEqual(denied);
      for (const claims of [{}, { email }, { email: 'known@example.com' }, { email: 'new@example.com' }]) {
        expect(await loginIdentity(cfg, 'unbound', claims)).toEqual(denied);
      }
      expect(await iso.db.$count(users, inArray(users.email, rejectedEmails))).toBe(0);
      expect(await iso.db.$count(oidcIdentities, eq(oidcIdentities.sub, 'unbound'))).toBe(0);
    } finally {
      config.REGISTRATION_ENABLED = original;
    }
    expect(await loginIdentity(cfg, 'unbound', { email })).toMatchObject({ jit: false });
  });

  it('registers, logs in, refreshes, updates profile, changes password, and logs out', async () => {
    const email = `alice-${Date.now()}@example.com`;

    // 1. Register (bearer mode)
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, password: 'password1234', displayName: 'Alice' },
    });
    expect(regRes.statusCode).toBe(201);
    const regBody = regRes.json<{
      user: { id: string; email: string; displayName: string | null };
      accessToken?: string;
      refreshToken?: string;
    }>();
    expect(regBody.user.email).toBe(email);
    expect(regBody.user.displayName).toBe('Alice');
    expect(regBody.accessToken).toBeTruthy();
    expect(regBody.refreshToken).toBeTruthy();

    // Duplicate email -> 409
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, password: 'password1234' },
    });
    expect(dupRes.statusCode).toBe(409);

    // 2. GET /api/auth/me with Bearer JWT
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${regBody.accessToken}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json<{ id: string }>().id).toBe(regBody.user.id);

    // 3. Refresh token
    const refreshRes = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken: regBody.refreshToken },
    });
    expect(refreshRes.statusCode).toBe(200);
    expect(refreshRes.json<{ accessToken?: string }>().accessToken).toBeTruthy();

    // 4. Cookie mode login (matching WEB_ORIGIN)
    const cookieLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: config.WEB_ORIGIN },
      payload: { email, password: 'password1234' },
    });
    expect(cookieLogin.statusCode).toBe(200);
    const cookieLoginBody = cookieLogin.json<{ accessToken?: string }>();
    expect(cookieLoginBody.accessToken).toBeUndefined();
    const cookies = cookieHeaderFrom(cookieLogin);
    expect(cookies).toContain('folio_at=');
    expect(cookies).toContain('folio_rt=');

    const meCookie = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookies },
    });
    expect(meCookie.statusCode).toBe(200);

    // 5. PATCH /api/me
    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/me',
      headers: { authorization: `Bearer ${regBody.accessToken}` },
      payload: { displayName: 'Alice Updated' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json<{ displayName: string }>().displayName).toBe('Alice Updated');

    // 6. Change password invalidates old JWT & returns new tokens
    const pwRes = await app.inject({
      method: 'POST',
      url: '/api/me/password',
      headers: { authorization: `Bearer ${regBody.accessToken}` },
      payload: { currentPassword: 'password1234', newPassword: 'newpassword5678' },
    });
    expect(pwRes.statusCode).toBe(200);
    const newAccess = pwRes.json<{ accessToken: string }>().accessToken;
    expect(newAccess).toBeTruthy();

    const oldTokenMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${regBody.accessToken}` },
    });
    expect(oldTokenMe.statusCode).toBe(401);

    const newTokenMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${newAccess}` },
    });
    expect(newTokenMe.statusCode).toBe(200);

    // 7. Logout invalidates the active session
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${newAccess}` },
    });
    expect(logoutRes.statusCode).toBe(204);

    const afterLogoutMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${newAccess}` },
    });
    expect(afterLogoutMe.statusCode).toBe(401);
  });

  it('creates, uses, lists, isolates, and revokes Personal Access Tokens (flo_)', async () => {
    const u1 = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `pat1-${Date.now()}@example.com`, password: 'password1234' },
    });
    const u2 = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `pat2-${Date.now()}@example.com`, password: 'password1234' },
    });
    const jwt1 = u1.json<{ accessToken: string; user: { id: string } }>();
    const jwt2 = u2.json<{ accessToken: string; user: { id: string } }>();

    // Create PAT
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { authorization: `Bearer ${jwt1.accessToken}` },
      payload: { name: 'CLI Token', expiresInDays: 30 },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json<{
      token: string;
      item: { id: string; name: string; tokenPrefix: string; expiresAt: string | null };
    }>();
    expect(created.token.startsWith('flo_')).toBe(true);
    expect(created.item.tokenPrefix).toBe(created.token.slice(0, 12));
    expect(created.item.expiresAt).toBeTruthy();

    // Authenticate with PAT
    const meWithPat = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(meWithPat.statusCode).toBe(200);
    expect(meWithPat.json<{ id: string }>().id).toBe(jwt1.user.id);

    // List tokens (only user 1 sees it)
    const list1 = await app.inject({
      method: 'GET',
      url: '/api/tokens',
      headers: { authorization: `Bearer ${jwt1.accessToken}` },
    });
    expect(list1.statusCode).toBe(200);
    expect(list1.json<{ items: Array<{ id: string }> }>().items).toHaveLength(1);

    const list2 = await app.inject({
      method: 'GET',
      url: '/api/tokens',
      headers: { authorization: `Bearer ${jwt2.accessToken}` },
    });
    expect(list2.json<{ items: Array<{ id: string }> }>().items).toHaveLength(0);

    // User 2 cannot delete User 1's PAT
    const crossDelete = await app.inject({
      method: 'DELETE',
      url: `/api/tokens/${created.item.id}`,
      headers: { authorization: `Bearer ${jwt2.accessToken}` },
    });
    expect(crossDelete.statusCode).toBe(404);

    // User 1 revokes PAT
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/tokens/${created.item.id}`,
      headers: { authorization: `Bearer ${jwt1.accessToken}` },
    });
    expect(delRes.statusCode).toBe(204);

    // Revoked PAT is rejected
    const afterRevoke = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(afterRevoke.statusCode).toBe(401);
  });

  it('links same-email local account on first OIDC login and JIT-creates unknown OIDC users', async () => {
    const email = `oidc-link-${Date.now()}@example.com`;
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, password: 'password1234' },
    });
    const localUser = reg.json<{ user: { id: string } }>().user;

    const oidcCfg = {
      issuer: 'https://super-agent-auth.aimo.plus/realms/aimo-plus-test',
      clientId: 'folio',
      clientSecret: '1234567890abcdef',
      redirectUri: 'http://localhost:5196/api/auth/oidc/callback',
      audience: 'folio-api',
      scopes: 'openid profile email',
      issuerHost: 'super-agent-auth.aimo.plus',
    };

    // First OIDC login with matching email links existing local user (no duplicate user created)
    const linked = await loginIdentity(oidcCfg, 'kc-sub-link-1', {
      email: email.toUpperCase(),
      name: 'Should Not Overwrite',
    });
    expect('user' in linked).toBe(true);
    if ('user' in linked) {
      expect(linked.user.id).toBe(localUser.id);
      expect(linked.jit).toBe(false);
    }

    // Different sub with same already-linked email fails with OIDC_IDENTITY_EXISTS
    const conflict = await loginIdentity(oidcCfg, 'kc-sub-different', { email });
    expect(conflict).toEqual({ error: 'OIDC_IDENTITY_EXISTS' });

    // Unknown email JIT-creates local user with passwordHash: null
    const jitEmail = `oidc-jit-${Date.now()}@example.com`;
    const jitRes = await loginIdentity(oidcCfg, 'kc-sub-jit-1', {
      email: jitEmail,
      name: 'JIT Reader',
    });
    expect('user' in jitRes).toBe(true);
    if ('user' in jitRes) {
      expect(jitRes.jit).toBe(true);
      expect(jitRes.user.email).toBe(jitEmail);
      expect(jitRes.user.passwordHash).toBeNull();
      expect(jitRes.user.displayName).toBe('JIT Reader');
    }

    // OIDC status & account endpoints work
    const statusRes = await app.inject({ method: 'GET', url: '/api/auth/oidc/status' });
    expect(statusRes.statusCode).toBe(200);
    expect(typeof statusRes.json<{ enabled: boolean }>().enabled).toBe('boolean');
  });
});
