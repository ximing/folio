import { createHash, randomBytes } from 'node:crypto';

export const ACCESS_TOKEN_PREFIX = 'flo_';
export const ACCESS_TOKEN_BYTES = 32;
export const ACCESS_TOKEN_MAX_PER_USER = 20;

export function generateAccessToken(entropy: Buffer = randomBytes(ACCESS_TOKEN_BYTES)): string {
  if (entropy.length !== ACCESS_TOKEN_BYTES) {
    throw new Error('access token entropy must be 32 bytes');
  }
  return `${ACCESS_TOKEN_PREFIX}${entropy.toString('base64url')}`;
}

export function hashAccessToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function accessTokenPrefix(token: string): string {
  return token.slice(0, 12);
}

/** Distinguish Folio personal access tokens (flo_...) from session JWTs. */
export function isPersonalAccessToken(token: string): boolean {
  if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return false;
  const body = token.slice(ACCESS_TOKEN_PREFIX.length);
  return body.length >= 40 && /^[A-Za-z0-9_-]+$/.test(body);
}

export function readBearerToken(authorization: string | undefined): string | undefined {
  if (!authorization) return undefined;
  const trimmed = authorization.trim();
  if (!/^Bearer\s+/i.test(trimmed)) return undefined;
  const token = trimmed.replace(/^Bearer\s+/i, '').trim();
  return token.length > 0 ? token : undefined;
}
