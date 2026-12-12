import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import type { AuthPrincipal } from '../types.js';
import {
  hashAccessToken,
  isPersonalAccessToken,
  readBearerToken,
} from './access-token-logic.js';
import { findAccessTokenByHash, touchAccessTokenLastUsed } from './access-tokens.js';
import { getUserById, issueAuthCookies } from './auth.service.js';
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME, readSignedCookie } from './cookies.js';
import { verifyToken } from './token.js';

async function userFromToken(
  token: string,
  type: 'access' | 'refresh',
): Promise<UserRow | undefined> {
  try {
    const { userId, sessionVersion } = verifyToken(token, type);
    const user = await getUserById(userId);
    if (user.sessionVersion !== sessionVersion) return undefined;
    return user;
  } catch {
    return undefined;
  }
}

async function principalFromBearer(
  token: string,
  req: FastifyRequest,
): Promise<AuthPrincipal | undefined> {
  if (isPersonalAccessToken(token)) {
    const found = await findAccessTokenByHash(hashAccessToken(token));
    if (!found) return undefined;
    void touchAccessTokenLastUsed(found.tokenId).catch((err: unknown) => {
      req.log.warn({ err }, 'access_token_last_used_update_failed');
    });
    return { id: found.userId, accessTokenId: found.tokenId };
  }
  const user = await userFromToken(token, 'access');
  return user ? { id: user.id } : undefined;
}

/** Fastify decorator: Bearer PAT / JWT, else access cookie (refresh cookie silently rotates it). */
export async function authenticate(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const bearer = readBearerToken(req.headers.authorization);
  if (bearer) {
    const principal = await principalFromBearer(bearer, req);
    if (principal) {
      req.user = principal;
      req.userId = principal.id;
      return;
    }
    throw AppError.of(401, 'INVALID_TOKEN');
  }

  const access = readSignedCookie(req, ACCESS_COOKIE_NAME);
  if (access) {
    const user = await userFromToken(access, 'access');
    if (user) {
      req.user = { id: user.id };
      req.userId = user.id;
      return;
    }
  }

  const refresh = readSignedCookie(req, REFRESH_COOKIE_NAME);
  if (refresh) {
    const user = await userFromToken(refresh, 'refresh');
    if (user) {
      issueAuthCookies(reply, user.id, user.sessionVersion);
      req.user = { id: user.id };
      req.userId = user.id;
      return;
    }
  }

  throw AppError.of(401, 'INVALID_TOKEN');
}

/** Cookie session used by browser OIDC bind. Does not throw. */
export async function readSessionUser(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<UserRow | undefined> {
  const access = readSignedCookie(req, ACCESS_COOKIE_NAME);
  if (access) {
    const user = await userFromToken(access, 'access');
    if (user) return user;
  }
  const refresh = readSignedCookie(req, REFRESH_COOKIE_NAME);
  if (refresh) {
    const user = await userFromToken(refresh, 'refresh');
    if (user) {
      issueAuthCookies(reply, user.id, user.sessionVersion);
      return user;
    }
  }
  return undefined;
}

export function requireUser(req: FastifyRequest): AuthPrincipal {
  const user = req.user;
  if (!user) throw AppError.of(401, 'INVALID_TOKEN');
  return user;
}
