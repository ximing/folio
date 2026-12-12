import type {
  AuthResponse,
  ChangePasswordInput,
  UpdateProfileInput,
  User,
} from '@folio/dto';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { authModeFromOrigin } from '../auth/auth-logic.js';
import { getUserById, issueAuthResponse, toPublicUser } from '../auth/auth.service.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { isUniqueViolation } from '../db/pg.js';
import { accessTokens, users } from '../db/schema.js';
import { AppError } from '../errors.js';

export async function updateProfile(userId: string, input: UpdateProfileInput): Promise<User> {
  if (input.displayName === undefined && input.email === undefined) {
    return toPublicUser(await getUserById(userId));
  }

  const patch: { displayName?: string | null; email?: string; updatedAt: Date } = {
    updatedAt: new Date(),
  };
  if (input.displayName !== undefined) {
    patch.displayName = input.displayName === '' ? null : input.displayName;
  }
  if (input.email !== undefined) {
    const email = input.email.trim().toLowerCase();
    const [taken] = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email), ne(users.id, userId)))
      .limit(1);
    if (taken) throw AppError.of(409, 'EMAIL_TAKEN');
    patch.email = email;
  }

  try {
    const [row] = await getDb()
      .update(users)
      .set(patch)
      .where(eq(users.id, userId))
      .returning();
    if (!row) throw AppError.of(401, 'INVALID_TOKEN');
    return toPublicUser(row);
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (isUniqueViolation(err)) throw AppError.of(409, 'EMAIL_TAKEN');
    throw err;
  }
}

export async function changePassword(
  userId: string,
  input: ChangePasswordInput,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<AuthResponse> {
  const current = await getUserById(userId);
  if (!current.passwordHash) throw AppError.of(400, 'PASSWORD_NOT_SET');
  if (!(await verifyPassword(input.currentPassword, current.passwordHash))) {
    throw AppError.of(401, 'WRONG_PASSWORD');
  }
  const passwordHash = await hashPassword(input.newPassword);
  const now = new Date();
  const row = await getDb().transaction(async (tx) => {
    const [updated] = await tx
      .update(users)
      .set({
        passwordHash,
        sessionVersion: sql`${users.sessionVersion} + 1`,
        updatedAt: now,
      })
      .where(eq(users.id, userId))
      .returning();
    if (!updated) throw AppError.of(401, 'INVALID_TOKEN');
    await tx
      .update(accessTokens)
      .set({ revokedAt: now })
      .where(and(eq(accessTokens.userId, userId), isNull(accessTokens.revokedAt)));
    return updated;
  });
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  return issueAuthResponse(reply, row, authModeFromOrigin(origin, config.WEB_ORIGIN));
}
