import type {
  AccessTokenItem,
  CreateAccessTokenInput,
  CreateAccessTokenResponse,
} from '@folio/dto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { accessTokens, type AccessTokenRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import {
  ACCESS_TOKEN_MAX_PER_USER,
  accessTokenPrefix,
  generateAccessToken,
  hashAccessToken,
} from './access-token-logic.js';

function toPublic(row: AccessTokenRow): AccessTokenItem {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function findAccessTokenByHash(
  hash: string,
): Promise<{ userId: string; tokenId: string } | undefined> {
  const [row] = await getDb()
    .select({
      userId: accessTokens.userId,
      tokenId: accessTokens.id,
      expiresAt: accessTokens.expiresAt,
      revokedAt: accessTokens.revokedAt,
    })
    .from(accessTokens)
    .where(and(eq(accessTokens.tokenHash, hash), isNull(accessTokens.revokedAt)))
    .limit(1);
  if (!row) return undefined;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    return undefined;
  }
  return { userId: row.userId, tokenId: row.tokenId };
}

export async function touchAccessTokenLastUsed(tokenId: string): Promise<void> {
  await getDb()
    .update(accessTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(accessTokens.id, tokenId));
}

export async function listAccessTokens(userId: string): Promise<AccessTokenItem[]> {
  const rows = await getDb()
    .select()
    .from(accessTokens)
    .where(and(eq(accessTokens.userId, userId), isNull(accessTokens.revokedAt)))
    .orderBy(desc(accessTokens.createdAt));
  return rows.map(toPublic);
}

export async function createAccessToken(
  userId: string,
  input: CreateAccessTokenInput,
): Promise<CreateAccessTokenResponse> {
  const existing = await getDb()
    .select({ id: accessTokens.id })
    .from(accessTokens)
    .where(and(eq(accessTokens.userId, userId), isNull(accessTokens.revokedAt)));
  if (existing.length >= ACCESS_TOKEN_MAX_PER_USER) {
    throw AppError.of(400, 'ACCESS_TOKEN_LIMIT');
  }

  const token = generateAccessToken();
  const expiresAt =
    typeof input.expiresInDays === 'number'
      ? new Date(Date.now() + input.expiresInDays * 86_400_000)
      : null;

  const [row] = await getDb()
    .insert(accessTokens)
    .values({
      userId,
      name: input.name,
      tokenPrefix: accessTokenPrefix(token),
      tokenHash: hashAccessToken(token),
      expiresAt,
    })
    .returning();
  if (!row) throw AppError.of(500, 'INTERNAL_ERROR');
  return {
    token,
    item: toPublic(row),
  };
}

export async function deleteAccessToken(userId: string, id: string): Promise<void> {
  const updated = await getDb()
    .update(accessTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(accessTokens.id, id),
        eq(accessTokens.userId, userId),
        isNull(accessTokens.revokedAt),
      ),
    )
    .returning({ id: accessTokens.id });
  if (updated.length === 0) throw AppError.of(404, 'ACCESS_TOKEN_NOT_FOUND');
}
