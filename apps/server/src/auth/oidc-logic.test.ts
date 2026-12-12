import { describe, expect, it } from 'vitest';
import {
  decideEmail,
  endpointAllowed,
  idTokenAccepts,
  isSyntheticEmail,
  keycloakPasswordCredential,
  redactOidcUrl,
  resolveOidcConfig,
  sanitizeReturnTo,
  syntheticEmail,
} from './oidc-logic.js';
import { hashPassword } from './password.js';

describe('oidc-logic', () => {
  const baseEnv = {
    NODE_ENV: 'development' as const,
    WEB_ORIGIN: 'http://localhost:5196',
  };

  it('disables cleanly when all OIDC vars are empty, and reports missing names when partial', () => {
    expect(resolveOidcConfig(baseEnv)).toEqual({ enabled: false, error: false, missing: [] });

    const partial = resolveOidcConfig({
      ...baseEnv,
      OIDC_ISSUER: 'https://super-agent-auth.aimo.plus/realms/aimo-plus-test',
    });
    expect(partial.enabled).toBe(false);
    if (!partial.enabled) {
      expect(partial.error).toBe(true);
      expect(partial.missing).toEqual([
        'OIDC_CLIENT_ID',
        'OIDC_CLIENT_SECRET',
        'OIDC_REDIRECT_URI',
        'OIDC_AUDIENCE',
      ]);
    }
  });

  it('enables when all 5 vars are valid and rejects offline_access or wrong redirect origin', () => {
    const valid = resolveOidcConfig({
      ...baseEnv,
      OIDC_ISSUER: 'https://super-agent-auth.aimo.plus/realms/aimo-plus-test',
      OIDC_CLIENT_ID: 'folio',
      OIDC_CLIENT_SECRET: 'super-secret-value-1234',
      OIDC_REDIRECT_URI: 'http://localhost:5196/api/auth/oidc/callback',
      OIDC_AUDIENCE: 'folio-api',
    });
    expect(valid.enabled).toBe(true);

    const withOffline = resolveOidcConfig({
      ...baseEnv,
      OIDC_ISSUER: 'https://super-agent-auth.aimo.plus/realms/aimo-plus-test',
      OIDC_CLIENT_ID: 'folio',
      OIDC_CLIENT_SECRET: 'super-secret-value-1234',
      OIDC_REDIRECT_URI: 'http://localhost:5196/api/auth/oidc/callback',
      OIDC_AUDIENCE: 'folio-api',
      OIDC_SCOPES: 'openid profile email offline_access',
    });
    expect(withOffline.enabled).toBe(false);
    if (!withOffline.enabled) expect(withOffline.missing).toContain('OIDC_SCOPES');

    const badRedirect = resolveOidcConfig({
      ...baseEnv,
      OIDC_ISSUER: 'https://super-agent-auth.aimo.plus/realms/aimo-plus-test',
      OIDC_CLIENT_ID: 'folio',
      OIDC_CLIENT_SECRET: 'super-secret-value-1234',
      OIDC_REDIRECT_URI: 'http://127.0.0.1:5196/api/auth/oidc/callback',
      OIDC_AUDIENCE: 'folio-api',
    });
    expect(badRedirect.enabled).toBe(false);
    if (!badRedirect.enabled) expect(badRedirect.missing).toContain('OIDC_REDIRECT_URI');
  });

  it('converts hashPassword argon2id PHC into Keycloak credential format with padded base64', async () => {
    const phc = await hashPassword('my-strong-password');
    expect(phc).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);

    const cred = keycloakPasswordCredential(phc);
    expect(cred).not.toBeNull();
    const secretData = JSON.parse(cred!.secretData) as { value: string; salt: string };
    const credData = JSON.parse(cred!.credentialData) as {
      hashIterations: number;
      algorithm: string;
      additionalParameters: Record<string, string[]>;
    };
    expect(Buffer.from(secretData.value, 'base64').length).toBe(32);
    expect(secretData.value.endsWith('=')).toBe(true); // 32 bytes base64 has '=' padding
    expect(credData.algorithm).toBe('argon2');
    expect(credData.hashIterations).toBe(2);
    expect(credData.additionalParameters['memory']).toEqual(['19456']);

    expect(keycloakPasswordCredential('$argon2id$v=19$m=65536,t=3,p=4$abc$def')).toBeNull();
  });

  it('builds folio synthetic emails and redacts OIDC callback query params', () => {
    const email = syntheticEmail(
      'https://super-agent-auth.aimo.plus/realms/aimo-plus-test',
      'user-sub-1',
    );
    expect(email).toMatch(/^oidc\.[0-9a-f]{64}@users\.folio\.invalid$/);
    expect(isSyntheticEmail(email)).toBe(true);
    expect(isSyntheticEmail('ada@example.com')).toBe(false);

    expect(
      redactOidcUrl('/api/auth/oidc/callback?code=secret-code&state=secret-state&foo=bar'),
    ).toBe('/api/auth/oidc/callback?code=[redacted]&state=[redacted]&foo=bar');
    expect(redactOidcUrl('/api/books?q=test&code=keep')).toBe('/api/books?q=test&code=keep');
  });

  it('sanitizes returnTo, validates discovery endpoints, and validates ID token claims', () => {
    expect(sanitizeReturnTo('/books/123?tab=info', 'http://localhost:5196')).toBe(
      '/books/123?tab=info',
    );
    expect(sanitizeReturnTo('https://evil.example/steal', 'http://localhost:5196')).toBe('/');
    expect(sanitizeReturnTo('//evil.example/steal', 'http://localhost:5196')).toBe('/');
    expect(sanitizeReturnTo('/api/auth/oidc/start', 'http://localhost:5196')).toBe('/');

    expect(
      endpointAllowed(
        'https://super-agent-auth.aimo.plus/realms/aimo-plus-test/protocol/openid-connect/auth',
        'https://super-agent-auth.aimo.plus/realms/aimo-plus-test',
      ),
    ).toBe(true);
    expect(
      endpointAllowed(
        'https://evil.example/realms/aimo-plus-test/auth',
        'https://super-agent-auth.aimo.plus/realms/aimo-plus-test',
      ),
    ).toBe(false);

    expect(
      idTokenAccepts({
        aud: 'folio',
        clientId: 'folio',
        nonce: 'n-123',
        expectedNonce: 'n-123',
        sub: 'sub-1',
        accessSub: 'sub-1',
      }),
    ).toBeNull();
    expect(
      idTokenAccepts({
        aud: 'other',
        clientId: 'folio',
        nonce: 'n-123',
        expectedNonce: 'n-123',
        sub: 'sub-1',
        accessSub: 'sub-1',
      }),
    ).toBe('OIDC_AUDIENCE');

    expect(decideEmail('  Ada@Example.com ', false)).toEqual({
      kind: 'use',
      email: 'ada@example.com',
    });
    expect(decideEmail('not-an-email', false)).toEqual({ kind: 'invalid' });
    expect(decideEmail(undefined, false)).toEqual({ kind: 'synthetic' });
  });
});
