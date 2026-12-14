import {
  tagsArraySchema,
  type CreateSyncBatchInput,
  type CreateSyncJobInput,
  type RetrySyncJobInput,
  type SourceSearchResult,
  type SyncBatch,
  type SyncBatchDetail,
  type SyncBatchListResponse,
  type SyncBatchUnresolvedItem,
  type SyncDuplicatePolicy,
  type SyncJob,
  type SyncJobChapterFailure,
  type SyncJobChapterFailureListResponse,
  type SyncJobErrorCode,
  type SyncJobListQuery,
  type SyncJobListResponse,
  type SyncJobStatus,
} from '@folio/dto';
import {
  matchSourceByUrl,
  normalizeBookAuthor,
  normalizeBookTitle,
  type searchSources,
} from '@folio/source-engine';
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { config } from '../config.js';
import { getDb, type Database } from '../db/index.js';
import {
  books,
  syncBatches,
  syncJobChapterFailures,
  syncJobs,
  type SyncBatchRow,
  type SyncJobChapterFailureRow,
  type SyncJobRow,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import { clearSyncCache } from '../storage/sync-cache.js';
import { resolveSourceForJob, searchAcrossSources } from './sources.service.js';

const SYNC_BATCH_LIST_LIMIT = 50;

const VALID_SYNC_JOB_STATUSES = new Set<SyncJobStatus>([
  'pending',
  'running',
  'completed',
  'partial_completed',
  'failed',
  'cancelled',
  'skipped',
]);

const VALID_DUPLICATE_POLICIES = new Set<SyncDuplicatePolicy>([
  'upgrade_if_better',
  'skip_existing',
  'keep_both',
]);

const VALID_ERROR_CODES = new Set<SyncJobErrorCode>([
  'toc_empty',
  'rate_limited',
  'http_5xx',
  'http_4xx',
  'timeout',
  'empty_content',
  'parse_error',
  'source_unavailable',
  'cancelled',
  'unknown',
]);

const RETRYABLE_JOB_STATUSES = new Set<SyncJobStatus>([
  'failed',
  'partial_completed',
  'cancelled',
  'skipped',
]);

export function toSyncJobDto(row: SyncJobRow): SyncJob {
  const status: SyncJobStatus = VALID_SYNC_JOB_STATUSES.has(row.status as SyncJobStatus)
    ? (row.status as SyncJobStatus)
    : 'failed';
  const duplicatePolicy: SyncDuplicatePolicy = VALID_DUPLICATE_POLICIES.has(
    row.duplicatePolicy as SyncDuplicatePolicy,
  )
    ? (row.duplicatePolicy as SyncDuplicatePolicy)
    : 'upgrade_if_better';
  const errorCode: SyncJobErrorCode | null =
    row.errorCode && VALID_ERROR_CODES.has(row.errorCode as SyncJobErrorCode)
      ? (row.errorCode as SyncJobErrorCode)
      : null;

  return {
    id: row.id,
    userId: row.userId,
    bookId: row.bookId ?? null,
    autoRefresh: row.autoRefresh,
    repairMissing: row.repairMissing,
    batchId: row.batchId ?? null,
    sourceId: row.sourceId ?? null,
    sourceName: row.sourceName ?? null,
    sourceUrl: row.sourceUrl,
    title: row.title ?? null,
    author: row.author ?? null,
    tags: Array.isArray(row.tagsJson) ? row.tagsJson : [],
    status,
    duplicatePolicy,
    maxChapters: row.maxChapters ?? null,
    totalChapters: row.totalChapters,
    fetchedChapters: row.fetchedChapters,
    failedChapters: row.failedChapters,
    attemptCount: row.attemptCount,
    maxRetries: row.maxRetries,
    nextRetryAt: row.nextRetryAt ? row.nextRetryAt.toISOString() : null,
    errorCode,
    errorMessage: row.errorMessage ?? null,
    errorSnippet: row.errorSnippet ?? null,
    skippedReason: row.skippedReason ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export function toSyncJobChapterFailureDto(row: SyncJobChapterFailureRow): SyncJobChapterFailure {
  return {
    id: Number(row.id),
    jobId: row.jobId,
    bookId: row.bookId ?? null,
    chapterIndex: row.chapterIndex,
    chapterTitle: row.chapterTitle,
    chapterUrl: row.chapterUrl,
    errorMessage: row.errorMessage,
    attempts: row.attempts,
    isPermanent: row.isPermanent,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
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

async function getOwnedSyncBatchRow(userId: string, batchId: string): Promise<SyncBatchRow> {
  const [row] = await getDb()
    .select()
    .from(syncBatches)
    .where(and(eq(syncBatches.id, batchId), eq(syncBatches.userId, userId)))
    .limit(1);
  if (!row) {
    throw AppError.of(404, 'SYNC_BATCH_NOT_FOUND');
  }
  return row;
}

export async function listSyncJobs(
  userId: string,
  query?: Partial<SyncJobListQuery>,
): Promise<SyncJobListResponse> {
  const db = getDb();
  const page = Math.max(1, query?.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query?.pageSize ?? 50));
  const offset = (page - 1) * pageSize;

  const conditions: SQL[] = [eq(syncJobs.userId, userId)];
  if (query?.status) {
    conditions.push(eq(syncJobs.status, query.status));
  }
  if (query?.sourceId) {
    conditions.push(eq(syncJobs.sourceId, query.sourceId));
  }
  if (query?.batchId) {
    conditions.push(eq(syncJobs.batchId, query.batchId));
  }

  const whereClause = and(...conditions);

  const [[countRow], rows] = await Promise.all([
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(syncJobs)
      .where(whereClause),
    db
      .select()
      .from(syncJobs)
      .where(whereClause)
      .orderBy(desc(syncJobs.createdAt))
      .limit(pageSize)
      .offset(offset),
  ]);

  return {
    items: rows.map(toSyncJobDto),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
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
  if (input.repairMissing) {
    const { bookId, url } = input;
    if (!bookId || input.maxChapters || !matchSourceByUrl([source], url)) {
      throw AppError.of(400, 'VALIDATION_ERROR');
    }
    return db.transaction(async (tx) => {
      const [book] = await tx.select({
        title: books.title, author: books.author, missing: books.missingChapterCount,
        sourceId: books.sourceId, sourceUrl: books.sourceUrl,
      }).from(books).where(and(eq(books.id, bookId), eq(books.userId, userId)))
        .for('no key update');
      if (!book) throw AppError.of(404, 'BOOK_NOT_FOUND');
      if (book.missing <= 0 || book.sourceUrl !== url || book.sourceId !== source.id) {
        throw new AppError(409, 'BOOK_CHANGED', '仅支持通过原书源修复当前缺章');
      }
      const result = await enqueueSyncJob(tx, userId, {
        bookId, url, sourceId: source.id, title: book.title, author: book.author,
        repairMissing: true, maxRetries: input.maxRetries,
      }, source, false);
      if (!result.job.repairMissing || result.job.bookId !== bookId) {
        throw new AppError(409, 'SYNC_JOB_CONFLICT', '该书已有同步任务');
      }
      if (result.inserted) {
        await tx.update(books).set({ lastRepairQueuedAt: new Date() }).where(eq(books.id, bookId));
      }
      return result.job;
    });
  }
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

  if (input.batchId) {
    await getOwnedSyncBatchRow(userId, input.batchId);
  }

  const result = await db.transaction((tx) => enqueueSyncJob(tx, userId, input, source, false));
  return result.job;
}

async function lockUserQueue(db: Pick<Database, 'execute'>, userId: string) {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('folio:enqueue'), hashtext(${userId}))`);
}

// Run inside the caller's transaction, including the refresh scheduler's claim.
export async function enqueueSyncJob(
  db: Pick<Database, 'execute' | 'select' | 'insert'>,
  userId: string,
  input: CreateSyncJobInput,
  source: { id: string; name: string },
  autoRefresh: boolean,
) {
  await lockUserQueue(db, userId);
  const duplicatePolicy: SyncDuplicatePolicy = input.duplicatePolicy ?? 'upgrade_if_better';

  // Job-level dedup: avoid spawning duplicate pending/running jobs for the same URL
  // or same normalized (title, author) unless duplicatePolicy === 'keep_both'.
  const activeJobs = await db
    .select()
    .from(syncJobs)
    .where(and(eq(syncJobs.userId, userId), inArray(syncJobs.status, ['pending', 'running'])))
    .orderBy(desc(syncJobs.createdAt));

  const activeTarget = activeJobs.find(
    (j) => j.sourceUrl === input.url || (input.bookId && j.bookId === input.bookId),
  );
  if (activeTarget) {
    return { job: toSyncJobDto(activeTarget), inserted: false };
  }

  if (!input.repairMissing && duplicatePolicy !== 'keep_both' && input.title?.trim() && input.author?.trim()) {
    const targetNormTitle = normalizeBookTitle(input.title);
    const targetNormAuthor = normalizeBookAuthor(input.author);
    if (targetNormTitle && targetNormAuthor) {
      const sameBookActive = activeJobs.find(
        (j) =>
          j.title &&
          j.author &&
          normalizeBookTitle(j.title) === targetNormTitle &&
          normalizeBookAuthor(j.author) === targetNormAuthor,
      );
      if (sameBookActive) {
        return { job: toSyncJobDto(sameBookActive), inserted: false };
      }
    }
  }

  const now = new Date();
  const [inserted] = await db
    .insert(syncJobs)
    .values({
      userId,
      bookId: input.bookId ?? null,
      targeted: Boolean(input.bookId),
      autoRefresh,
      repairMissing: input.repairMissing ?? false,
      batchId: input.batchId ?? null,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: input.url,
      title: input.title?.trim() ? input.title.trim() : null,
      author: input.author?.trim() ? input.author.trim() : null,
      category: input.category ?? null,
      tagsJson: input.tags ?? [],
      duplicatePolicy,
      maxChapters: input.maxChapters ?? null,
      status: 'pending',
      totalChapters: 0,
      fetchedChapters: 0,
      failedChapters: 0,
      attemptCount: 0,
      maxRetries: input.maxRetries ?? config.SYNC_DEFAULT_MAX_RETRIES,
      nextRetryAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!inserted) {
    throw AppError.of(500, 'INTERNAL_ERROR');
  }

  return { job: toSyncJobDto(inserted), inserted: true };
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
      nextRetryAt: null,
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

export async function listSyncJobFailures(
  userId: string,
  jobId: string,
): Promise<SyncJobChapterFailureListResponse> {
  await getOwnedSyncJobRow(userId, jobId);
  const rows = await getDb()
    .select()
    .from(syncJobChapterFailures)
    .where(
      and(
        eq(syncJobChapterFailures.jobId, jobId),
        eq(syncJobChapterFailures.userId, userId),
      ),
    )
    .orderBy(asc(syncJobChapterFailures.chapterIndex));

  return {
    items: rows.map(toSyncJobChapterFailureDto),
  };
}

export async function retrySyncJob(
  userId: string,
  jobId: string,
  input: RetrySyncJobInput,
  opts?: { customSourcesDir?: string },
): Promise<SyncJob> {
  const existing = await getOwnedSyncJobRow(userId, jobId);
  if ((existing.targeted && !existing.bookId) ||
      !RETRYABLE_JOB_STATUSES.has(existing.status as SyncJobStatus)) {
    throw AppError.of(409, 'SYNC_JOB_NOT_RETRYABLE');
  }

  const db = getDb();
  const now = new Date();
  const incomingUrl = input.url?.trim();
  const incomingSourceId = input.sourceId?.trim();
  const urlChanged = Boolean(incomingUrl && incomingUrl !== existing.sourceUrl);
  const sourceChanged = Boolean(incomingSourceId && incomingSourceId !== existing.sourceId);

  if (existing.repairMissing && (urlChanged || sourceChanged)) {
    throw new AppError(409, 'SYNC_JOB_NOT_RETRYABLE', '补章任务只能使用原书源');
  }
  const patch: Partial<typeof syncJobs.$inferInsert> = {
    targeted: existing.targeted || Boolean(existing.bookId),
    autoRefresh: false, // An explicit user retry may change the source.
    status: 'pending',
    nextRetryAt: null,
    errorMessage: null,
    errorCode: null,
    errorSnippet: null,
    skippedReason: null,
    finishedAt: null,
    attemptCount: 0,
    updatedAt: now,
  };

  const reset = urlChanged || sourceChanged || input.mode === 'full';
  if (urlChanged || sourceChanged) {
    const targetUrl = incomingUrl || existing.sourceUrl;
    const targetSourceId = incomingSourceId || (urlChanged ? undefined : existing.sourceId);
    const resolved = resolveSourceForJob(targetSourceId, targetUrl, {
      customSourcesDir: opts?.customSourcesDir,
    });
    patch.sourceId = resolved.id;
    patch.sourceName = resolved.name;
    patch.sourceUrl = targetUrl;
  }

  return db.transaction(async (tx) => {
    // Match the scheduler's lock order: book, user queue, then job.
    if (existing.bookId) {
      const [book] = await tx.select({
        sourceId: books.sourceId, sourceUrl: books.sourceUrl, missing: books.missingChapterCount,
      }).from(books).where(and(eq(books.userId, userId), eq(books.id, existing.bookId)))
        .for('no key update');
      if (!book || (existing.repairMissing && (
        book.missing <= 0 || existing.sourceId !== book.sourceId || existing.sourceUrl !== book.sourceUrl
      ))) throw AppError.of(409, 'SYNC_JOB_NOT_RETRYABLE');
    }
    await lockUserQueue(tx, userId);
    const [active] = await tx.select({ id: syncJobs.id }).from(syncJobs).where(and(
      eq(syncJobs.userId, userId), inArray(syncJobs.status, ['pending', 'running']),
      or(
        eq(syncJobs.sourceUrl, patch.sourceUrl ?? existing.sourceUrl),
        existing.bookId ? eq(syncJobs.bookId, existing.bookId) : undefined,
      ),
    )).limit(1);
    if (active) throw AppError.of(409, 'SYNC_JOB_NOT_RETRYABLE');

    if (reset) {
      // A published book still needs the absolute gap positions until a replacement commits.
      const holes = syncJobChapterFailures;
      await tx.delete(holes).where(and(eq(holes.jobId, existing.id), isNull(holes.bookId)));
      await tx.update(holes).set({ isPermanent: false }).where(and(
        eq(holes.jobId, existing.id), isNull(holes.resolvedAt),
      ));
      patch.totalChapters = 0;
      patch.fetchedChapters = 0;
      patch.failedChapters = 0;
    }
    const [updated] = await tx.update(syncJobs).set(patch).where(and(
      eq(syncJobs.id, jobId), eq(syncJobs.userId, userId), eq(syncJobs.status, existing.status),
      existing.bookId ? eq(syncJobs.bookId, existing.bookId) : isNull(syncJobs.bookId),
    )).returning();
    if (!updated) throw AppError.of(409, 'SYNC_JOB_NOT_RETRYABLE');
    if (existing.repairMissing && existing.bookId) {
      await tx.update(books).set({ lastRepairQueuedAt: now }).where(eq(books.id, existing.bookId));
    }
    if (reset) await clearSyncCache(existing.id);
    return toSyncJobDto(updated);
  });
}

interface BatchStatusCounts {
  queuedCount: number;
  pendingCount: number;
  runningCount: number;
  completedCount: number;
  partialCount: number;
  failedCount: number;
  skippedCount: number;
}

function emptyBatchCounts(): BatchStatusCounts {
  return {
    queuedCount: 0,
    pendingCount: 0,
    runningCount: 0,
    completedCount: 0,
    partialCount: 0,
    failedCount: 0,
    skippedCount: 0,
  };
}

function accumulateStatus(counts: BatchStatusCounts, status: string, delta: number): void {
  counts.queuedCount += delta;
  switch (status) {
    case 'pending':
      counts.pendingCount += delta;
      break;
    case 'running':
      counts.runningCount += delta;
      break;
    case 'completed':
      counts.completedCount += delta;
      break;
    case 'partial_completed':
      counts.partialCount += delta;
      break;
    case 'failed':
      counts.failedCount += delta;
      break;
    case 'skipped':
      counts.skippedCount += delta;
      break;
    default:
      break;
  }
}

function toSyncBatchDto(row: SyncBatchRow, counts: BatchStatusCounts): SyncBatch {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name ?? null,
    totalItems: row.totalItems,
    queuedCount: counts.queuedCount,
    pendingCount: counts.pendingCount,
    runningCount: counts.runningCount,
    completedCount: counts.completedCount,
    partialCount: counts.partialCount,
    failedCount: counts.failedCount,
    skippedCount: counts.skippedCount,
    unresolvedItems: Array.isArray(row.unresolvedItemsJson) ? row.unresolvedItemsJson : [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function pickBestSearchCandidate(
  results: SourceSearchResult[],
  title: string,
  author?: string,
  preferredSourceIds?: string[],
): SourceSearchResult | null {
  if (results.length === 0) return null;

  const targetTitle = normalizeBookTitle(title);
  const targetAuthor = normalizeBookAuthor(author ?? '');
  if (!targetTitle) return null;

  const prefOrder = new Map<string, number>();
  preferredSourceIds?.forEach((id, idx) => prefOrder.set(id, idx));

  let best: SourceSearchResult | null = null;
  let bestScore = -1;

  for (let i = 0; i < results.length; i++) {
    const candidate = results[i]!;
    const candTitle = normalizeBookTitle(candidate.title);
    const candAuthor = normalizeBookAuthor(candidate.author);
    if (!candTitle) continue;

    let titleScore = 0;
    if (candTitle === targetTitle) {
      titleScore = 100;
    } else if (candTitle.includes(targetTitle) || targetTitle.includes(candTitle)) {
      titleScore = 50;
    } else {
      continue;
    }

    let authorScore = 0;
    if (targetAuthor) {
      if (candAuthor && candAuthor === targetAuthor) {
        authorScore = 40;
      } else if (
        candAuthor &&
        (candAuthor.includes(targetAuthor) || targetAuthor.includes(candAuthor))
      ) {
        authorScore = 20;
      } else if (!candAuthor) {
        // Result source doesn't expose author on search page; still allow exact title match
        authorScore = titleScore === 100 ? 10 : 0;
      } else {
        // Explicit author mismatch: reject candidate
        continue;
      }
    }

    const prefBonus = prefOrder.has(candidate.sourceId)
      ? Math.max(0, 10 - (prefOrder.get(candidate.sourceId) ?? 10))
      : 0;
    const totalScore = titleScore + authorScore + prefBonus;

    if (totalScore > bestScore) {
      bestScore = totalScore;
      best = candidate;
    }
  }

  return best;
}

export async function createSyncBatch(
  userId: string,
  input: CreateSyncBatchInput,
  opts?: {
    customSourcesDir?: string;
    searchSourcesFn?: typeof searchSources;
  },
): Promise<SyncBatchDetail> {
  const db = getDb();
  const now = new Date();
  const [batchRow] = await db
    .insert(syncBatches)
    .values({
      userId,
      name: input.name?.trim() ? input.name.trim() : null,
      totalItems: input.items.length,
      unresolvedItemsJson: [],
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!batchRow) {
    throw AppError.of(500, 'INTERNAL_ERROR');
  }

  const unresolvedItems: SyncBatchUnresolvedItem[] = [];
  const batchTags = input.tags ?? [];

  for (const item of input.items) {
    const mergedTagsRaw = [...batchTags, ...(item.tags ?? [])];
    const mergedTags = mergedTagsRaw.length > 0 ? tagsArraySchema.parse(mergedTagsRaw) : [];
    const duplicatePolicy = item.duplicatePolicy ?? input.duplicatePolicy ?? 'upgrade_if_better';

    if (item.url) {
      try {
        await createSyncJob(
          userId,
          {
            sourceId: item.sourceId,
            url: item.url,
            title: item.title,
            author: item.author,
            tags: mergedTags,
            category: item.category,
            maxChapters: item.maxChapters,
            duplicatePolicy,
            batchId: batchRow.id,
          },
          { customSourcesDir: opts?.customSourcesDir },
        );
      } catch (err: unknown) {
        unresolvedItems.push({
          title: item.title || item.url,
          ...(item.author ? { author: item.author } : {}),
          reason: err instanceof AppError ? err.message : '无法为该网址创建同步任务',
        });
      }
      continue;
    }

    const searchTitle = item.title?.trim() ?? '';
    if (!searchTitle) {
      continue;
    }

    try {
      const searchRes = await searchAcrossSources(
        {
          keyword: searchTitle,
          sources: input.preferredSourceIds,
        },
        {
          customSourcesDir: opts?.customSourcesDir,
          searchSourcesFn: opts?.searchSourcesFn,
        },
      );

      const best = pickBestSearchCandidate(
        searchRes.results,
        searchTitle,
        item.author,
        input.preferredSourceIds,
      );

      if (!best) {
        unresolvedItems.push({
          title: searchTitle,
          ...(item.author ? { author: item.author } : {}),
          reason: '未在可用书源中检索到匹配书目',
        });
        continue;
      }

      await createSyncJob(
        userId,
        {
          sourceId: best.sourceId,
          url: best.url,
          title: searchTitle || best.title,
          author: item.author?.trim() || best.author || undefined,
          tags: mergedTags,
          category: item.category,
          maxChapters: item.maxChapters,
          duplicatePolicy,
          batchId: batchRow.id,
        },
        { customSourcesDir: opts?.customSourcesDir },
      );
    } catch (err: unknown) {
      unresolvedItems.push({
        title: searchTitle,
        ...(item.author ? { author: item.author } : {}),
        reason:
          err instanceof Error && err.message
            ? `搜索失败：${err.message}`
            : '未在可用书源中检索到匹配书目',
      });
    }
  }

  await db
    .update(syncBatches)
    .set({
      unresolvedItemsJson: unresolvedItems,
      updatedAt: new Date(),
    })
    .where(eq(syncBatches.id, batchRow.id));

  return getSyncBatch(userId, batchRow.id);
}

export async function listSyncBatches(userId: string): Promise<SyncBatchListResponse> {
  const db = getDb();
  const rows = await db
    .select()
    .from(syncBatches)
    .where(eq(syncBatches.userId, userId))
    .orderBy(desc(syncBatches.createdAt))
    .limit(SYNC_BATCH_LIST_LIMIT);

  if (rows.length === 0) {
    return { items: [] };
  }

  const batchIds = rows.map((r) => r.id);
  const grouped = await db
    .select({
      batchId: syncJobs.batchId,
      status: syncJobs.status,
      count: sql<number>`count(*)::int`,
    })
    .from(syncJobs)
    .where(and(eq(syncJobs.userId, userId), inArray(syncJobs.batchId, batchIds)))
    .groupBy(syncJobs.batchId, syncJobs.status);

  const countsMap = new Map<string, BatchStatusCounts>();
  for (const row of grouped) {
    if (!row.batchId) continue;
    let counts = countsMap.get(row.batchId);
    if (!counts) {
      counts = emptyBatchCounts();
      countsMap.set(row.batchId, counts);
    }
    accumulateStatus(counts, row.status, Number(row.count));
  }

  return {
    items: rows.map((row) => toSyncBatchDto(row, countsMap.get(row.id) ?? emptyBatchCounts())),
  };
}

export async function getSyncBatch(userId: string, batchId: string): Promise<SyncBatchDetail> {
  const batchRow = await getOwnedSyncBatchRow(userId, batchId);
  const jobRows = await getDb()
    .select()
    .from(syncJobs)
    .where(and(eq(syncJobs.userId, userId), eq(syncJobs.batchId, batchId)))
    .orderBy(asc(syncJobs.createdAt));

  const counts = emptyBatchCounts();
  for (const job of jobRows) {
    accumulateStatus(counts, job.status, 1);
  }

  return {
    ...toSyncBatchDto(batchRow, counts),
    jobs: jobRows.map(toSyncJobDto),
  };
}
