import { describe, expect, it } from 'vitest';
import {
  OIDC_ERROR_MESSAGES,
  buildOidcStartUrl,
  getOidcErrorMessage,
  sanitizeReturnPath,
  type OidcErrorCode,
} from '../oidc';

describe('OIDC helpers', () => {
  it('maps every documented OIDC error code to a Chinese message', () => {
    const codes: OidcErrorCode[] = [
      'OIDC_STATE',
      'OIDC_DENIED',
      'OIDC_ACCESS_DENIED',
      'OIDC_UNAVAILABLE',
      'OIDC_SUBJECT',
      'OIDC_AUDIENCE',
      'OIDC_EMAIL_CONFLICT',
      'OIDC_EMAIL_INVALID',
      'OIDC_IDENTITY_TAKEN',
      'OIDC_IDENTITY_EXISTS',
      'OIDC_BIND_SESSION',
      'RATE_LIMITED',
    ];

    expect(getOidcErrorMessage('OIDC_ACCESS_DENIED')).toContain('无权限');
    for (const code of codes) {
      expect(getOidcErrorMessage(code)).toBe(OIDC_ERROR_MESSAGES[code]);
      expect(getOidcErrorMessage(code)).toBeTruthy();
    }
  });

  it('returns null for empty code and fallback message for unknown code', () => {
    expect(getOidcErrorMessage(null)).toBeNull();
    expect(getOidcErrorMessage('')).toBeNull();
    expect(getOidcErrorMessage('   ')).toBeNull();
    expect(getOidcErrorMessage('UNKNOWN_CODE')).toContain('统一账号');
  });

  it('sanitizes return paths safely', () => {
    expect(sanitizeReturnPath('/books/123?q=test')).toBe('/books/123?q=test');
    expect(sanitizeReturnPath('/settings')).toBe('/settings');
    expect(sanitizeReturnPath(null)).toBe('/');
    expect(sanitizeReturnPath('https://evil.example/foo')).toBe('/');
    expect(sanitizeReturnPath('//evil.example/foo')).toBe('/');
    expect(sanitizeReturnPath('/\\evil')).toBe('/');
    expect(sanitizeReturnPath('/api/auth/oidc/callback')).toBe('/');
  });

  it('builds OIDC login and bind navigation URLs', () => {
    expect(buildOidcStartUrl('login', '/books/1')).toBe(
      '/api/auth/oidc/start?return=%2Fbooks%2F1',
    );
    expect(buildOidcStartUrl('bind', '/settings')).toBe(
      '/api/auth/oidc/bind/start?return=%2Fsettings',
    );
    expect(buildOidcStartUrl('login', 'https://evil.com')).toBe(
      '/api/auth/oidc/start?return=%2F',
    );
  });
});
