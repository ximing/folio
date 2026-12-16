import type { AuthResponse, LoginInput, RegisterInput, User } from '@folio/dto';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { isUniqueViolation } from '../db/pg.js';
import { users, type UserRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import { signCoverUrl } from '../storage/s3.js';
import { isPersonalAccessToken, readBearerToken } from './access-token-logic.js';
import type { AuthMode } from './auth-logic.js';
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  readSignedCookie,
  setAccessCookie,
  setRefreshCookie,
} from './cookies.js';
import { assertOidcEmailAvailable, provisionOidcRegistration } from './oidc.service.js';
import { hashPassword, verifyPassword } from './password.js';
import { signAccessToken, signRefreshToken, verifyToken } from './token.js';

export async function toPublicUser(row: UserRow): Promise<User> {
  const avatarUrl = await signCoverUrl(row.avatarKey ?? null);
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName ?? null,
    avatarUrl,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function getUserById(userId: string): Promise<UserRow> {
  const [row] = await getDb().select().from(users).where(eq(users.id, userId)).limit(1);
  if (!row) throw AppError.of(401, 'INVALID_TOKEN');
  return row;
}

function signPair(
  userId: string,
  sessionVersion: number,
): { accessToken: string; refreshToken: string } {
  return {
    accessToken: signAccessToken(userId, sessionVersion),
    refreshToken: signRefreshToken(userId, sessionVersion),
  };
}

export function issueAuthCookies(
  reply: FastifyReply,
  userId: string,
  sessionVersion: number,
): void {
  const issued = signPair(userId, sessionVersion);
  setAccessCookie(reply, issued.accessToken);
  setRefreshCookie(reply, issued.refreshToken);
}

export function issueAuthForMode(
  reply: FastifyReply,
  userId: string,
  sessionVersion: number,
  mode: AuthMode,
): { accessToken: string; refreshToken: string } {
  const issued = signPair(userId, sessionVersion);
  if (mode === 'cookie') {
    setAccessCookie(reply, issued.accessToken);
    setRefreshCookie(reply, issued.refreshToken);
  }
  return issued;
}

export async function issueAuthResponse(
  reply: FastifyReply,
  row: UserRow,
  mode: AuthMode,
): Promise<AuthResponse> {
  const issued = issueAuthForMode(reply, row.id, row.sessionVersion, mode);
  const user = await toPublicUser(row);
  if (mode === 'cookie') {
    return { user };
  }
  return {
    user,
    accessToken: issued.accessToken,
    refreshToken: issued.refreshToken,
  };
}

export function assertRegistrationEnabled(): void {
  if (config.REGISTRATION_ENABLED === false) throw AppError.of(403, 'REGISTRATION_DISABLED');
}

export async function registerUser(
  input: RegisterInput,
  reply: FastifyReply,
  mode: AuthMode,
): Promise<AuthResponse> {
  assertRegistrationEnabled();
  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName?.trim() || null;
  const passwordHash = await hashPassword(input.password);
  const [existing] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existing) throw AppError.of(409, 'EMAIL_ALREADY_REGISTERED');
  await assertOidcEmailAvailable(email);
  let row: UserRow | undefined;
  try {
    const inserted = await getDb()
      .insert(users)
      .values({ email, passwordHash, displayName })
      .returning();
    row = inserted[0];
    if (!row) throw AppError.of(500, 'INTERNAL_ERROR');
    await provisionOidcRegistration(row, passwordHash);
  } catch (err) {
    if (row) await getDb().delete(users).where(eq(users.id, row.id));
    if (err instanceof AppError) throw err;
    if (isUniqueViolation(err)) throw AppError.of(409, 'EMAIL_ALREADY_REGISTERED');
    throw err;
  }
  if (!row) throw AppError.of(500, 'INTERNAL_ERROR');
  // Session issuance stays outside rollback per aimo-oidc/references/account.md.
  return issueAuthResponse(reply, row, mode);
}

export async function loginUser(
  input: LoginInput,
  reply: FastifyReply,
  mode: AuthMode,
): Promise<AuthResponse> {
  const email = input.email.trim().toLowerCase();
  const [row] = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
  if (!row?.passwordHash || !(await verifyPassword(input.password, row.passwordHash))) {
    if (config.REGISTRATION_ENABLED === false) throw AppError.of(403, 'ACCESS_DENIED');
    throw AppError.of(401, 'INVALID_CREDENTIALS');
  }
  return issueAuthResponse(reply, row, mode);
}

export async function refreshSession(
  req: FastifyRequest,
  reply: FastifyReply,
  bodyRefreshToken: string | undefined,
  mode: AuthMode,
): Promise<AuthResponse> {
  const rawToken = bodyRefreshToken ?? readSignedCookie(req, REFRESH_COOKIE_NAME);
  if (!rawToken) throw AppError.of(401, 'INVALID_TOKEN');
  const { userId, sessionVersion } = verifyToken(rawToken, 'refresh');
  const row = await getUserById(userId);
  if (row.sessionVersion !== sessionVersion) throw AppError.of(401, 'INVALID_TOKEN');
  const effectiveMode: AuthMode = bodyRefreshToken ? mode : 'cookie';
  return issueAuthResponse(reply, row, effectiveMode);
}

/** Bump sessionVersion when the presented cookie or bearer JWT still matches. Never throws. */
export async function logoutSession(req: FastifyRequest): Promise<void> {
  try {
    let token: string | undefined;
    let kind: 'access' | 'refresh' = 'refresh';
    const refresh = readSignedCookie(req, REFRESH_COOKIE_NAME);
    if (refresh) {
      token = refresh;
      kind = 'refresh';
    } else {
      const access = readSignedCookie(req, ACCESS_COOKIE_NAME);
      if (access) {
        token = access;
        kind = 'access';
      } else {
        const bearer = readBearerToken(req.headers.authorization);
        if (bearer && !isPersonalAccessToken(bearer)) {
          token = bearer;
          kind = 'access';
        }
      }
    }
    if (!token) return;
    const { userId, sessionVersion } = verifyToken(token, kind);
    await getDb()
      .update(users)
      .set({
        sessionVersion: sql`${users.sessionVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(users.id, userId), eq(users.sessionVersion, sessionVersion)));
  } catch {
    // Unreadable or already-stale credentials still count as logged out.
  }
}

export async function getMe(userId: string): Promise<User> {
  return toPublicUser(await getUserById(userId));
}
