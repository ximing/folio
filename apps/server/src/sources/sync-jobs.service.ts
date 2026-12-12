import type {
  CreateSyncJobInput,
  SyncJob,
  SyncJobListResponse,
  SyncJobStatus,
} from '@folio/dto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { books, syncJobs, type SyncJobRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import { resolveSourceForJob } from './sources.service.js';

const SYNC_JOB_LIST_LIMIT = 50;

const VALID_SYNC_JOB_STATUSES = new Set<SyncJobStatus>([
  'pending',
  'running',
  'completed',
  'failed',
  'cancelled',
]);

export function toSyncJobDto(row: SyncJobRow): SyncJob {
  const status: SyncJobStatus = VALID_SYNC_JOB_STATUSES.has(row.status as SyncJobStatus)
    ? (row.status as SyncJobStatus)
    : 'failed';

  return {
    id: row.id,
    userId: row.userId,
    bookId: row.bookId ?? null,
    sourceId: row.sourceId ?? null,
    sourceName: row.sourceName ?? null,
    sourceUrl: row.sourceUrl,
    title: row.title ?? null,
    author: row.author ?? null,
    tags: Array.isArray(row.tagsJson) ? row.tagsJson : [],
    status,
    totalChapters: row.totalChapters,
    fetchedChapters: row.fetchedChapters,
    failedChapters: row.failedChapters,
    errorMessage: row.errorMessage ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

async function getOwnedSyncJobRow(userId: string, jobId: string): Promise<SyncJobRow> {
  const [row] = await getDb()
    .select()
    .from(syncJobs)
    .where(and(eq(syncJobs.id, jobId), eq(syncJobs.userId, userId)))
    .limit(1);
  if (!row) {
    throw AppError.of(404, 'SYNC_JOB_NOT_FOUND');
  }
  return row;
}

export async function listSyncJobs(userId: string): Promise<SyncJobListResponse> {
  const rows = await getDb()
    .select()
    .from(syncJobs)
    .where(eq(syncJobs.userId, userId))
    .orderBy(desc(syncJobs.createdAt))
    .limit(SYNC_JOB_LIST_LIMIT);

  return {
    items: rows.map(toSyncJobDto),
  };
}

export async function createSyncJob(
  userId: string,
  input: CreateSyncJobInput,
  opts?: { customSourcesDir?: string },
): Promise<SyncJob> {
  const source = resolveSourceForJob(input.sourceId, input.url, {
    customSourcesDir: opts?.customSourcesDir,
  });

  const db = getDb();
  if (input.bookId) {
    const [existingBook] = await db
      .select({ id: books.id })
      .from(books)
      .where(and(eq(books.id, input.bookId), eq(books.userId, userId)))
      .limit(1);
    if (!existingBook) {
      throw AppError.of(404, 'BOOK_NOT_FOUND');
    }
  }

  const now = new Date();
  const [inserted] = await db
    .insert(syncJobs)
    .values({
      userId,
      bookId: input.bookId ?? null,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: input.url,
      title: input.title?.trim() ? input.title.trim() : null,
      author: input.author?.trim() ? input.author.trim() : null,
      tagsJson: input.tags ?? [],
      maxChapters: input.maxChapters ?? null,
      status: 'pending',
      totalChapters: 0,
      fetchedChapters: 0,
      failedChapters: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!inserted) {
    throw AppError.of(500, 'INTERNAL_ERROR');
  }

  return toSyncJobDto(inserted);
}

export async function getSyncJob(userId: string, jobId: string): Promise<SyncJob> {
  const row = await getOwnedSyncJobRow(userId, jobId);
  return toSyncJobDto(row);
}

export async function cancelSyncJob(userId: string, jobId: string): Promise<SyncJob> {
  const existing = await getOwnedSyncJobRow(userId, jobId);
  if (existing.status !== 'pending' && existing.status !== 'running') {
    return toSyncJobDto(existing);
  }

  const now = new Date();
  const [updated] = await getDb()
    .update(syncJobs)
    .set({
      status: 'cancelled',
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(syncJobs.id, jobId),
        eq(syncJobs.userId, userId),
        inArray(syncJobs.status, ['pending', 'running']),
      ),
    )
    .returning();

  if (updated) {
    return toSyncJobDto(updated);
  }

  const latest = await getOwnedSyncJobRow(userId, jobId);
  return toSyncJobDto(latest);
}
