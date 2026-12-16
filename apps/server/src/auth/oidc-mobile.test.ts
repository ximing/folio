import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const ISSUER = 'https://super-agent-auth.aimo.plus/realms/aimo-plus-test';
const AUTH_ENDPOINT = `${ISSUER}/protocol/openid-connect/auth`;
const TOKEN_ENDPOINT = `${ISSUER}/protocol/openid-connect/token`;
const JWKS_URI = `${ISSUER}/protocol/openid-connect/certs`;

const cfg = vi.hoisted(() => ({
  NODE_ENV: 'test' as const,
  REGISTRATION_ENABLED: true,
  WEB_ORIGIN: 'http://localhost:5196',
  JWT_SECRET: 'jwt-secret-jwt-secret-jwt-secret-32',
  COOKIE_SECRET: 'cookie-secret-cookie-secret-cookie-32',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  REFRESH_TOKEN_TTL_DAYS: 30,
  OIDC_ISSUER: undefined as string | undefined,
  OIDC_CLIENT_ID: undefined as string | undefined,
  OIDC_CLIENT_SECRET: undefined as string | undefined,
  OIDC_REDIRECT_URI: undefined as string | undefined,
  OIDC_AUDIENCE: undefined as string | undefined,
  OIDC_SCOPES: undefined as string | undefined,
  OIDC_ADMIN_USER: undefined as string | undefined,
  OIDC_ADMIN_PASSWORD: undefined as string | undefined,
  ATTACHMENT_S3_ENDPOINT: undefined as string | undefined,
  ATTACHMENT_S3_REGION: undefined as string | undefined,
  ATTACHMENT_S3_BUCKET: undefined as string | undefined,
  ATTACHMENT_S3_ACCESS_KEY_ID: undefined as string | undefined,
  ATTACHMENT_S3_SECRET_ACCESS_KEY: undefined as string | undefined,
}));

vi.mock('../config.js', () => ({ config: cfg }));

type Row = Record<string, unknown>;
const mem = vi.hoisted(() => ({
  users: [] as Row[],
  identities: [] as Row[],
  throwOnDbSelect: false,
  db: (() => {
    throw new Error('db not ready');
  }) as () => unknown,
}));

vi.mock('../db/index.js', () => ({
  getDb: () => mem.db(),
}));

const oidcMock = vi.hoisted(() => ({
  failDiscovery: false,
  jwks: { keys: [] as JWK[] },
  nextAccessToken: '',
  nextIdToken: '',
}));

vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string | URL) => {
    const target = String(url);
    if (target === `${ISSUER}/.well-known/openid-configuration`) {
      if (oidcMock.failDiscovery) {
        return new Response('boom', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          issuer: ISSUER,
          authorization_endpoint: AUTH_ENDPOINT,
          token_endpoint: TOKEN_ENDPOINT,
          jwks_uri: JWKS_URI,
          id_token_signing_alg_values_supported: ['RS256'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (target === JWKS_URI) {
      return new Response(JSON.stringify(oidcMock.jwks), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (target === TOKEN_ENDPOINT) {
      return new Response(
        JSON.stringify({
          access_token: oidcMock.nextAccessToken,
          id_token: oidcMock.nextIdToken,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(null, { status: 404 });
  }),
);

import { oidcIdentities, users } from '../db/schema.js';
import { registerErrorHandler } from '../plugins/error-handler.js';
import { registerOidcRoutes } from './oidc.routes.js';
import { oidcFailureLocation, resetOidcCaches } from './oidc.service.js';
import { verifyToken } from './token.js';

function rowsOf(table: object): Row[] {
  if (table === users) return mem.users;
  if (table === oidcIdentities) return mem.identities;
  throw new Error('unexpected table');
}

function memoryDb() {
  const api = {
    select() {
      return {
        from(table: object) {
          const pending = {
            where() {
              return pending;
            },
            limit() {
              if (mem.throwOnDbSelect) {
                return Promise.reject(new Error('db boom'));
              }
              return Promise.resolve(rowsOf(table).map((row) => ({ ...row })));
            },
          };
          return pending;
        },
      };
    },
    insert(table: object) {
      return {
        values(value: Row) {
          const row = {
            id: `00000000-0000-4000-8000-00000000000${rowsOf(table).length + 1}`,
            sessionVersion: 0,
            displayName: null,
            avatarKey: null,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
            ...value,
          };
          rowsOf(table).push(row);
          const result = Promise.resolve([{ ...row }]);
          return Object.assign(result, { returning: () => Promise.resolve([{ ...row }]) });
        },
      };
    },
    transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      return fn(api);
    },
  };
  return api;
}

function enableOidc(): void {
  cfg.OIDC_ISSUER = ISSUER;
  cfg.OIDC_CLIENT_ID = 'folio';
  cfg.OIDC_CLIENT_SECRET = '1234567890abcdef';
  cfg.OIDC_REDIRECT_URI = 'http://localhost:5196/api/auth/oidc/callback';
  cfg.OIDC_AUDIENCE = 'folio-api';
}

function disableOidc(): void {
  cfg.OIDC_ISSUER = undefined;
  cfg.OIDC_CLIENT_ID = undefined;
  cfg.OIDC_CLIENT_SECRET = undefined;
  cfg.OIDC_REDIRECT_URI = undefined;
  cfg.OIDC_AUDIENCE = undefined;
}

function cookieHeaderFrom(res: { cookies: Array<{ name: string; value: string }> }): string {
  return res.cookies
    .filter((c) => c.value !== '')
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

describe('OIDC mobile flow', () => {
  let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
  let app: FastifyInstance;

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const publicJwk = await exportJWK(pair.publicKey);
    publicJwk.kid = 'test-key-1';
    publicJwk.alg = 'RS256';
    publicJwk.use = 'sig';
    oidcMock.jwks = { keys: [publicJwk] };
  });

  beforeEach(async () => {
    vi.useRealTimers();
    disableOidc();
    cfg.REGISTRATION_ENABLED = true;
    oidcMock.failDiscovery = false;
    oidcMock.nextAccessToken = '';
    oidcMock.nextIdToken = '';
    mem.users = [];
    mem.identities = [];
    mem.throwOnDbSelect = false;
    mem.db = () => memoryDb();
    resetOidcCaches();

    app = Fastify();
    app.decorate('authenticate', async () => undefined);
    await app.register(cookie, { secret: cfg.COOKIE_SECRET });
    registerErrorHandler(app);
    registerOidcRoutes(app);
    await app.ready();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
  });

  async function issueMockIdpTokens(nonce: string, sub = 'kc-user-1', email = 'ada@example.com') {
    oidcMock.nextAccessToken = await new SignJWT({ sub })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
      .setIssuer(ISSUER)
      .setAudience('folio-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

    oidcMock.nextIdToken = await new SignJWT({ sub, nonce, email, name: 'Ada Lovelace' })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
      .setIssuer(ISSUER)
      .setAudience('folio')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
  }

  it('builds mobile vs web failure redirect locations', () => {
    expect(oidcFailureLocation('login', 'OIDC_DENIED', 'mobile')).toBe(
      'folio://auth/callback?oidc_error=OIDC_DENIED',
    );
    expect(oidcFailureLocation('login', undefined, 'mobile')).toBe(
      'folio://auth/callback?oidc_error=OIDC_UNAVAILABLE',
    );
    expect(oidcFailureLocation('login', 'OIDC_DENIED', 'web')).toBe(
      'http://localhost:5196/login?oidc_error=OIDC_DENIED',
    );
    expect(oidcFailureLocation('bind', 'OIDC_IDENTITY_TAKEN')).toBe(
      'http://localhost:5196/settings?oidc_error=OIDC_IDENTITY_TAKEN',
    );
  });

  it.each(['web', 'mobile'])('blocks new %s identities before issuing sessions when closed', async client => {
    enableOidc();
    const start = await app.inject({ method: 'GET', url: '/api/auth/oidc/start?client=' + client });
    const auth = new URL(String(start.headers.location));
    await issueMockIdpTokens(auth.searchParams.get('nonce')!);
    cfg.REGISTRATION_ENABLED = false;
    const res = await app.inject({
      method: 'GET',
      url: '/api/auth/oidc/callback?code=sample&state=' + encodeURIComponent(auth.searchParams.get('state')!),
      headers: { cookie: cookieHeaderFrom(start) },
    });
    expect(res.statusCode).toBe(302);
    const location = new URL(String(res.headers.location));
    expect(location.searchParams.has('code')).toBe(false);
    if (client === 'mobile') {
      expect(location.protocol).toBe('folio:');
      expect(location.searchParams.get('oidc_error')).toContain('无权限');
    } else {
      expect(location.pathname).toBe('/login');
      expect(location.searchParams.get('oidc_error')).toBe('OIDC_ACCESS_DENIED');
    }
    expect(res.cookies.some(c => ['folio_at', 'folio_rt'].includes(c.name))).toBe(false);
    expect(mem.users).toHaveLength(0);
    expect(mem.identities).toHaveLength(0);
  });

  it('completes start(client=mobile) -> callback(code) -> mobile-exchange(bearer tokens) and rejects replay', async () => {
    enableOidc();

    // 1. Start mobile OIDC
    const startRes = await app.inject({
      method: 'GET',
      url: '/api/auth/oidc/start?client=mobile',
    });
    expect(startRes.statusCode).toBe(302);
    const authorizeLoc = new URL(String(startRes.headers.location));
    expect(authorizeLoc.origin + authorizeLoc.pathname).toBe(AUTH_ENDPOINT);
    const state = authorizeLoc.searchParams.get('state')!;
    const nonce = authorizeLoc.searchParams.get('nonce')!;
    expect(state).toBeTruthy();
    expect(nonce).toBeTruthy();

    const oidcCookie = cookieHeaderFrom(startRes);
    expect(oidcCookie).toContain('folio_oidc=');

    await issueMockIdpTokens(nonce);

    // 2. Callback redirects to folio://auth/callback?code=... without web auth cookies
    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/auth/oidc/callback?code=kc-auth-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: oidcCookie },
    });
    expect(cbRes.statusCode).toBe(302);
    const cbLocation = String(cbRes.headers.location);
    expect(cbLocation.startsWith('folio://auth/callback?code=')).toBe(true);
    const cbUrl = new URL(cbLocation);
    const exchangeCode = cbUrl.searchParams.get('code')!;
    expect(exchangeCode.length).toBeGreaterThanOrEqual(32);
    // Must not contain JWT dots or set web auth cookies
    expect(exchangeCode.includes('.')).toBe(false);
    expect(cbRes.cookies.some((c) => c.name === 'folio_at' || c.name === 'folio_rt')).toBe(false);

    // 3. Exchange code for Bearer access + refresh tokens
    const exchangeRes = await app.inject({
      method: 'POST',
      url: '/api/auth/oidc/mobile-exchange',
      payload: { code: exchangeCode },
    });
    expect(exchangeRes.statusCode).toBe(200);
    const body = exchangeRes.json<{
      user: { id: string; email: string; displayName: string | null };
      accessToken?: string;
      refreshToken?: string;
    }>();
    expect(body.user.email).toBe('ada@example.com');
    expect(body.user.displayName).toBe('Ada Lovelace');
    expect(body.accessToken).toBeTruthy();
    expect(body.refreshToken).toBeTruthy();
    expect(verifyToken(body.accessToken!, 'access')).toEqual({
      userId: body.user.id,
      sessionVersion: 0,
    });
    expect(verifyToken(body.refreshToken!, 'refresh')).toEqual({
      userId: body.user.id,
      sessionVersion: 0,
    });
    expect(exchangeRes.cookies.some((c) => c.name === 'folio_at' || c.name === 'folio_rt')).toBe(
      false,
    );

    // 4. Replaying the same code is rejected with 401 INVALID_TOKEN
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/auth/oidc/mobile-exchange',
      payload: { code: exchangeCode },
    });
    expect(replayRes.statusCode).toBe(401);
    expect(replayRes.json<{ error: { code: string } }>().error.code).toBe('INVALID_TOKEN');
  });

  it('rejects expired mobile exchange codes and sessionVersion mismatch', async () => {
    enableOidc();

    // Case A: expired code (> 60s)
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));

    const startTimed = await app.inject({
      method: 'GET',
      url: '/api/auth/oidc/start?client=mobile',
    });
    const authTimed = new URL(String(startTimed.headers.location));
    await issueMockIdpTokens(authTimed.searchParams.get('nonce')!);

    const cbTimed = await app.inject({
      method: 'GET',
      url: `/api/auth/oidc/callback?code=kc-code-1&state=${encodeURIComponent(authTimed.searchParams.get('state')!)}`,
      headers: { cookie: cookieHeaderFrom(startTimed) },
    });
    const expiredCode = new URL(String(cbTimed.headers.location)).searchParams.get('code')!;

    vi.advanceTimersByTime(61_000);
    const expiredRes = await app.inject({
      method: 'POST',
      url: '/api/auth/oidc/mobile-exchange',
      payload: { code: expiredCode },
    });
    expect(expiredRes.statusCode).toBe(401);
    expect(expiredRes.json<{ error: { code: string } }>().error.code).toBe('INVALID_TOKEN');

    vi.useRealTimers();

    // Case B: sessionVersion mismatch
    const start2 = await app.inject({ method: 'GET', url: '/api/auth/oidc/start?client=mobile' });
    const authUrl2 = new URL(String(start2.headers.location));
    await issueMockIdpTokens(authUrl2.searchParams.get('nonce')!);
    const cb2 = await app.inject({
      method: 'GET',
      url: `/api/auth/oidc/callback?code=kc-code-2&state=${encodeURIComponent(authUrl2.searchParams.get('state')!)}`,
      headers: { cookie: cookieHeaderFrom(start2) },
    });
    const code2 = new URL(String(cb2.headers.location)).searchParams.get('code')!;

    // Bump sessionVersion in DB before exchange
    mem.users[0]!.sessionVersion = 1;

    const mismatchRes = await app.inject({
      method: 'POST',
      url: '/api/auth/oidc/mobile-exchange',
      payload: { code: code2 },
    });
    expect(mismatchRes.statusCode).toBe(401);
    expect(mismatchRes.json<{ error: { code: string } }>().error.code).toBe('INVALID_TOKEN');
  });

  it('redirects mobile OIDC errors to folio://auth/callback?oidc_error=...', async () => {
    // 1. OIDC disabled
    const disabledRes = await app.inject({
      method: 'GET',
      url: '/api/auth/oidc/start?client=mobile',
    });
    expect(disabledRes.statusCode).toBe(302);
    expect(disabledRes.headers.location).toBe(
      'folio://auth/callback?oidc_error=OIDC_UNAVAILABLE',
    );

    // Web still goes to web /login when disabled
    const webDisabledRes = await app.inject({
      method: 'GET',
      url: '/api/auth/oidc/start',
    });
    expect(webDisabledRes.statusCode).toBe(302);
    expect(webDisabledRes.headers.location).toBe('http://localhost:5196/login');

    // 2. Discovery unavailable on start
    enableOidc();
    oidcMock.failDiscovery = true;
    const discRes = await app.inject({
      method: 'GET',
      url: '/api/auth/oidc/start?client=mobile',
    });
    expect(discRes.statusCode).toBe(302);
    expect(discRes.headers.location).toBe('folio://auth/callback?oidc_error=OIDC_UNAVAILABLE');

    // 3. Callback denied with mobile cookie
    oidcMock.failDiscovery = false;
    const startRes = await app.inject({
      method: 'GET',
      url: '/api/auth/oidc/start?client=mobile',
    });
    const authUrl = new URL(String(startRes.headers.location));
    const oidcCookie = cookieHeaderFrom(startRes);

    const deniedRes = await app.inject({
      method: 'GET',
      url: `/api/auth/oidc/callback?error=access_denied&state=${encodeURIComponent(authUrl.searchParams.get('state')!)}`,
      headers: { cookie: oidcCookie },
    });
    expect(deniedRes.statusCode).toBe(302);
    expect(deniedRes.headers.location).toBe('folio://auth/callback?oidc_error=OIDC_DENIED');

    // 4. Unexpected error inside callback route catch block still redirects to mobile scheme
    await issueMockIdpTokens(authUrl.searchParams.get('nonce')!);
    mem.throwOnDbSelect = true;
    const crashRes = await app.inject({
      method: 'GET',
      url: `/api/auth/oidc/callback?code=kc-code-crash&state=${encodeURIComponent(authUrl.searchParams.get('state')!)}`,
      headers: { cookie: oidcCookie },
    });
    expect(crashRes.statusCode).toBe(302);
    expect(crashRes.headers.location).toBe('folio://auth/callback?oidc_error=OIDC_UNAVAILABLE');
  });
});
