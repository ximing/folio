import type { FastifyReply } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ISSUER = 'https://super-agent-auth.aimo.plus/realms/aimo-plus-test';
const CREATED_KC_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const cfg = vi.hoisted(() => ({
  NODE_ENV: 'test' as const,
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
  OIDC_ADMIN_USER: undefined as string | undefined,
  OIDC_ADMIN_PASSWORD: undefined as string | undefined,
  ATTACHMENT_S3_ENDPOINT: undefined as string | undefined,
  ATTACHMENT_S3_REGION: undefined as string | undefined,
  ATTACHMENT_S3_BUCKET: undefined as string | undefined,
  ATTACHMENT_S3_ACCESS_KEY_ID: undefined as string | undefined,
  ATTACHMENT_S3_SECRET_ACCESS_KEY: undefined as string | undefined,
}));

const box = vi.hoisted(() => ({
  existingInRealm: false,
  postStatus: 201,
  failIdentityInsert: false,
  calls: [] as Array<{ method: string; url: string; body?: string }>,
}));

vi.mock('../config.js', () => ({ config: cfg }));

type Row = Record<string, unknown>;
const mem = vi.hoisted(() => ({
  users: [] as Row[],
  identities: [] as Row[],
  db: (() => {
    throw new Error('db not ready');
  }) as () => unknown,
}));

vi.mock('../db/index.js', () => ({
  getDb: () => mem.db(),
}));

vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string, init?: RequestInit) => {
    const target = String(url);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : undefined;
    box.calls.push({ method, url: target, body });

    if (target.endsWith('/protocol/openid-connect/token')) {
      return new Response(JSON.stringify({ access_token: 'admin-token', expires_in: 300 }), {
        status: 200,
      });
    }
    if (method === 'GET' && target.includes('/users?')) {
      return new Response(
        JSON.stringify(box.existingInRealm ? [{ id: 'kc-existing-uuid' }] : []),
        { status: 200 },
      );
    }
    if (method === 'POST' && target.endsWith('/users')) {
      if (box.postStatus !== 201) {
        return new Response(null, { status: box.postStatus });
      }
      return new Response(null, {
        status: 201,
        headers: {
          location: `https://super-agent-auth.aimo.plus/admin/realms/aimo-plus-test/users/${CREATED_KC_UUID}`,
        },
      });
    }
    if (method === 'DELETE' && target.includes('/users/')) {
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 204 });
  }),
);

import { oidcIdentities, users } from '../db/schema.js';
import { registerUser } from './auth.service.js';
import { resetOidcCaches } from './oidc.service.js';

function rowsOf(table: object): Row[] {
  if (table === users) return mem.users;
  if (table === oidcIdentities) return mem.identities;
  throw new Error('unexpected table');
}

function memoryDb() {
  return {
    select() {
      return {
        from(table: object) {
          const pending = {
            where() {
              return pending;
            },
            limit() {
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
          if (table === oidcIdentities && box.failIdentityInsert) {
            return Promise.reject(new Error('db identity insert failure'));
          }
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
    delete(table: object) {
      return {
        where() {
          rowsOf(table).splice(0, rowsOf(table).length);
          return Promise.resolve();
        },
      };
    },
  };
}

const reply = { setCookie() {}, clearCookie() {} } as unknown as FastifyReply;

function enableOidc(withAdmin = true): void {
  cfg.OIDC_ISSUER = ISSUER;
  cfg.OIDC_CLIENT_ID = 'folio';
  cfg.OIDC_CLIENT_SECRET = '1234567890abcdef';
  cfg.OIDC_REDIRECT_URI = 'http://localhost:5196/api/auth/oidc/callback';
  cfg.OIDC_AUDIENCE = 'folio-api';
  cfg.OIDC_ADMIN_USER = withAdmin ? 'admin' : undefined;
  cfg.OIDC_ADMIN_PASSWORD = withAdmin ? 'admin-secret-value' : undefined;
}

describe('OIDC registration sync & rollback rules', () => {
  beforeEach(() => {
    cfg.OIDC_ISSUER = undefined;
    cfg.OIDC_CLIENT_ID = undefined;
    cfg.OIDC_CLIENT_SECRET = undefined;
    cfg.OIDC_REDIRECT_URI = undefined;
    cfg.OIDC_AUDIENCE = undefined;
    cfg.OIDC_ADMIN_USER = undefined;
    cfg.OIDC_ADMIN_PASSWORD = undefined;
    box.existingInRealm = false;
    box.postStatus = 201;
    box.failIdentityInsert = false;
    box.calls = [];
    mem.users = [];
    mem.identities = [];
    mem.db = () => memoryDb();
    resetOidcCaches();
  });

  it('registers locally without calling Keycloak when OIDC is disabled', async () => {
    const res = await registerUser(
      { email: 'Ada@Example.com', password: 'correct-horse-battery' },
      reply,
      'bearer',
    );
    expect(res.user.email).toBe('ada@example.com');
    expect(res.accessToken).toBeTruthy();
    expect(mem.identities).toHaveLength(0);
    expect(box.calls).toHaveLength(0);
  });

  it('returns 503 and does not insert local user when OIDC is enabled without admin creds', async () => {
    enableOidc(false);
    await expect(
      registerUser({ email: 'ada@example.com', password: 'correct-horse-battery' }, reply, 'bearer'),
    ).rejects.toMatchObject({ status: 503, code: 'OIDC_PROVISION_FAILED' });
    expect(mem.users).toHaveLength(0);
  });

  it('refuses email already existing in Keycloak realm with 409 and inserts no local user', async () => {
    enableOidc(true);
    box.existingInRealm = true;
    await expect(
      registerUser({ email: 'ada@example.com', password: 'correct-horse-battery' }, reply, 'bearer'),
    ).rejects.toMatchObject({ status: 409, code: 'OIDC_EMAIL_EXISTS' });
    expect(mem.users).toHaveLength(0);
    expect(box.calls.some((c) => c.method === 'POST' && c.url.endsWith('/users'))).toBe(false);
  });

  it('provisions Keycloak user with folio_user_id attribute + argon2id PHC and inserts identity row', async () => {
    enableOidc(true);
    const res = await registerUser(
      { email: 'ada@example.com', password: 'correct-horse-battery', displayName: 'Ada' },
      reply,
      'bearer',
    );
    expect(res.user.email).toBe('ada@example.com');
    expect(mem.identities).toEqual([
      expect.objectContaining({
        userId: res.user.id,
        issuer: ISSUER,
        sub: CREATED_KC_UUID,
      }),
    ]);
    const postCall = box.calls.find((c) => c.method === 'POST' && c.url.endsWith('/users'));
    expect(postCall).toBeDefined();
    const payload = JSON.parse(postCall!.body ?? '{}') as {
      username: string;
      email: string;
      emailVerified: boolean;
      attributes: Record<string, string[]>;
      credentials: Array<{ type: string; secretData: string; credentialData: string }>;
    };
    expect(payload.username).toBe('ada@example.com');
    expect(payload.emailVerified).toBe(true);
    expect(payload.attributes['folio_user_id']).toEqual([res.user.id]);
    expect(payload.credentials[0]?.type).toBe('password');
  });

  it('rolls back both Keycloak user and local user if oidc_identities insert fails', async () => {
    enableOidc(true);
    box.failIdentityInsert = true;
    await expect(
      registerUser({ email: 'ada@example.com', password: 'correct-horse-battery' }, reply, 'bearer'),
    ).rejects.toThrow('db identity insert failure');
    expect(mem.users).toHaveLength(0);
    expect(
      box.calls.some(
        (c) =>
          c.method === 'DELETE' &&
          c.url.endsWith(`/admin/realms/aimo-plus-test/users/${CREATED_KC_UUID}`),
      ),
    ).toBe(true);
  });

  it('does NOT delete Keycloak user on 409 conflict, only rolls back local user', async () => {
    enableOidc(true);
    box.postStatus = 409;
    await expect(
      registerUser({ email: 'ada@example.com', password: 'correct-horse-battery' }, reply, 'bearer'),
    ).rejects.toMatchObject({ status: 409, code: 'OIDC_EMAIL_EXISTS' });
    expect(mem.users).toHaveLength(0);
    expect(box.calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});
