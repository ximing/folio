import type {
  BookCategory,
  BookSerialStatus,
  SyncJob,
  SyncJobErrorCode,
  SyncJobStatus,
} from '@folio/dto';
import {
  ChapterMissingError,
  downloadBook,
  fetchBookToc,
  getOpenCircuitSourceKeys,
  getSourceRateLimitKey,
  isAbortError,
  normalizeBookAuthor,
  normalizeBookTitle,
  SourceCircuitOpenError,
  SourceRateLimitedError,
  SourceUnavailableError,
  type BookTocResult,
  type DownloadProgress,
  type SourceRule,
} from '@folio/source-engine';
import { and, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import {
  findBookByIdentity,
  findBookBySourceUrl,
  ingestNormalizedBook,
  upsertBookSourceLink,
} from '../books/books.service.js';
import type { ParsedChapter } from '../books/txt-parser.js';
import { revisionMatches } from '../storage/book-revision.js';
import { readChaptersForSync } from '../storage/book-store.js';
import { appendNewChapters, assertNoLostChapters, matchesCheckpoint, planRefresh } from './incremental-sync.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import {
  books,
  syncJobChapterFailures,
  syncJobs,
  type BookRow,
  type SyncJobRow,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import {
  clearSyncCache,
  loadSyncChapters,
  loadSyncManifest,
  saveSyncChapter,
  saveSyncManifest,
} from '../storage/sync-cache.js';
import {
  reconcileCatalogEntryForJob,
  categoryWeights,
  resolveConsensusCategory,
} from './catalog.service.js';
import { repairBook } from './repair-book.js';
import type { fetchRepairs } from './repair-fetch.js';
import { loadAvailableSources, resolveSourceForJob } from './sources.service.js';
import { toSyncJobDto } from './sync-jobs.service.js';

export const STUCK_JOB_TIMEOUT_MS = 10 * 60 * 1000;
export const STUCK_JOB_ERROR_MESSAGE = '同步任务超时中断，请重新发起';

const DEFAULT_PROGRESS_THROTTLE_MS = 1500;
const DEFAULT_PROGRESS_THROTTLE_CHAPTERS = 5;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_ERROR_MESSAGE_LENGTH = 1000;
const MAX_ERROR_SNIPPET_LENGTH = 500;
const BASE_RETRY_BACKOFF_MS = 2 * 60 * 1000;
const MAX_RETRY_BACKOFF_MS = 30 * 60 * 1000;
const AUTO_PATCH_MAX_FAILED_CHAPTERS = 30;
const AUTO_PATCH_COOLDOWN_MS = 5 * 60 * 1000;

let claimMutex: Promise<void> = Promise.resolve();
const activeRateLimitGroupCounts = new Map<string, number>();

function acquireRateLimitGroup(groupKey: string): void {
  activeRateLimitGroupCounts.set(groupKey, (activeRateLimitGroupCounts.get(groupKey) ?? 0) + 1);
}

function releaseRateLimitGroup(groupKey: string): void {
  const next = (activeRateLimitGroupCounts.get(groupKey) ?? 0) - 1;
  if (next <= 0) {
    activeRateLimitGroupCounts.delete(groupKey);
  } else {
    activeRateLimitGroupCounts.set(groupKey, next);
  }
}

function buildRateLimitGroupInfo(sources: SourceRule[]): {
  byGroup: Map<string, string[]>;
  sourceToGroup: Map<string, string>;
  groupMaxConcurrentJobs: Map<string, number>;
} {
  const byGroup = new Map<string, string[]>();
  const sourceToGroup = new Map<string, string>();
  const groupMaxConcurrentJobs = new Map<string, number>();

  for (const source of sources) {
    const group = getSourceRateLimitKey(source);
    sourceToGroup.set(source.id, group);
    const members = byGroup.get(group);
    if (members) {
      members.push(source.id);
    } else {
      byGroup.set(group, [source.id]);
    }
    const sourceLimit = Math.max(1, source.maxConcurrentJobs ?? 1);
    const prevLimit = groupMaxConcurrentJobs.get(group);
    groupMaxConcurrentJobs.set(
      group,
      prevLimit === undefined ? sourceLimit : Math.min(prevLimit, sourceLimit),
    );
  }

  return { byGroup, sourceToGroup, groupMaxConcurrentJobs };
}

function expandSourceIdsByRateLimitGroup(
  keysOrSourceIds: Iterable<string>,
  sources: SourceRule[],
): string[] {
  const { byGroup, sourceToGroup } = buildRateLimitGroupInfo(sources);

  const expanded = new Set<string>();
  for (const key of keysOrSourceIds) {
    if (!key) continue;
    expanded.add(key);
    const groupMembers = byGroup.get(key);
    if (groupMembers) {
      for (const memberId of groupMembers) {
        expanded.add(memberId);
      }
    }
    const groupForSource = sourceToGroup.get(key);
    if (groupForSource) {
      const siblings = byGroup.get(groupForSource);
      if (siblings) {
        for (const memberId of siblings) {
          expanded.add(memberId);
        }
      }
    }
  }
  return Array.from(expanded);
}

function withClaimLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = claimMutex;
  let release!: () => void;
  claimMutex = new Promise<void>((resolve) => {
    release = resolve;
  });
  return prev.then(async () => {
    try {
      return await fn();
    } finally {
      release();
    }
  });
}

export interface SyncWorkerLogger {
  info?: (msg: string, meta?: Record<string, unknown>) => void;
  warn?: (msg: string, meta?: Record<string, unknown>) => void;
  error?: (msg: string, meta?: Record<string, unknown>) => void;
}

export interface ProcessOneSyncJobOptions {
  downloadBookFn?: typeof downloadBook;
  fetchBookTocFn?: typeof fetchBookToc;
  fetchRepairsFn?: typeof fetchRepairs;
  customSourcesDir?: string;
  signal?: AbortSignal;
  progressThrottleMs?: number;
  progressThrottleChapters?: number;
  heartbeatIntervalMs?: number;
  autoPatchPartial?: boolean;
  autoPatchCooldownMs?: number;
  logger?: SyncWorkerLogger;
}

function truncateText(value: string, maxLen: number): string {
  return [...value.trim()].slice(0, maxLen).join('');
}

function toSafeErrorMessage(err: unknown): string {
  let raw = '';
  if (err instanceof AppError) {
    raw = err.message;
  } else if (err instanceof Error) {
    raw = err.message || err.name;
  } else if (typeof err === 'string') {
    raw = err;
  }
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return '同步失败';
  }
  return truncateText(normalized, MAX_ERROR_MESSAGE_LENGTH);
}

interface ClassifiedError {
  code: SyncJobErrorCode;
  message: string;
  snippet: string | null;
  retryable: boolean;
  retryAfterMs?: number;
}

function classifySyncError(err: unknown): ClassifiedError {
  const message = toSafeErrorMessage(err);

  if (err instanceof ChapterMissingError) {
    return {
      code: 'empty_content',
      message,
      snippet: null,
      retryable: false,
    };
  }

  if (err instanceof SourceCircuitOpenError) {
    return {
      code: 'rate_limited',
      message,
      snippet: err.responseSnippet ? truncateText(err.responseSnippet, MAX_ERROR_SNIPPET_LENGTH) : null,
      retryable: true,
      retryAfterMs: err.retryAfterMs,
    };
  }

  if (err instanceof SourceRateLimitedError) {
    return {
      code: 'rate_limited',
      message,
      snippet: err.responseSnippet ? truncateText(err.responseSnippet, MAX_ERROR_SNIPPET_LENGTH) : null,
      retryable: true,
    };
  }

  if (err instanceof SourceUnavailableError) {
    const snippet = err.responseSnippet
      ? truncateText(err.responseSnippet, MAX_ERROR_SNIPPET_LENGTH)
      : null;
    if (err.statusCode === 429) {
      return { code: 'rate_limited', message, snippet, retryable: true };
    }
    if (err.statusCode === 408 || /timeout|timed out/i.test(message)) {
      return { code: 'timeout', message, snippet, retryable: true };
    }
    if (err.statusCode && err.statusCode >= 500) {
      return { code: 'http_5xx', message, snippet, retryable: true };
    }
    if (err.statusCode && err.statusCode >= 400) {
      return { code: 'http_4xx', message, snippet, retryable: false };
    }
    return { code: 'source_unavailable', message, snippet, retryable: true };
  }

  if (err instanceof AppError) {
    if (err.code === 'BOOK_CHANGED') {
      return { code: 'unknown', message, snippet: null, retryable: true };
    }
    if (err.code === 'BOOK_EMPTY') {
      return { code: 'empty_content', message, snippet: null, retryable: false };
    }
    return { code: 'unknown', message, snippet: null, retryable: false };
  }

  if (/failed to parse toc|toc.*empty/i.test(message)) {
    return { code: 'toc_empty', message, snippet: null, retryable: false };
  }
  if (/empty chapter content/i.test(message)) {
    return { code: 'empty_content', message, snippet: null, retryable: false };
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) {
    return { code: 'timeout', message, snippet: null, retryable: true };
  }
  if (/\b429\b|rate.?limit/i.test(message)) {
    return { code: 'rate_limited', message, snippet: null, retryable: true };
  }
  if (/\b50[0234]\b|\b5\d\d\b|service unavailable|bad gateway/i.test(message)) {
    return { code: 'http_5xx', message, snippet: null, retryable: true };
  }
  if (/\b40[0134]\b/i.test(message)) {
    return { code: 'http_4xx', message, snippet: null, retryable: false };
  }
  if (/parse|selector|syntax/i.test(message)) {
    return { code: 'parse_error', message, snippet: null, retryable: false };
  }

  return { code: 'unknown', message, snippet: null, retryable: false };
}

async function safeReconcileCatalogEntry(
  row: SyncJobRow | undefined | null,
  logger?: SyncWorkerLogger,
): Promise<void> {
  if (!row || row.repairMissing) return;
  if (
    row.status !== 'completed' &&
    row.status !== 'partial_completed' &&
    row.status !== 'skipped' &&
    row.status !== 'failed'
  ) {
    return;
  }
  try {
    await reconcileCatalogEntryForJob({
      id: row.id,
      userId: row.userId,
      bookId: row.bookId,
      sourceId: row.sourceId,
      sourceUrl: row.sourceUrl,
      status: row.status,
      title: row.title,
      author: row.author,
    });
  } catch (err: unknown) {
    logger?.warn?.('failed to reconcile catalog entry for sync job', {
      jobId: row.id,
      status: row.status,
      error: toSafeErrorMessage(err),
    });
  }
}

async function fetchSyncJobById(jobId: string): Promise<SyncJobRow | null> {
  const [row] = await getDb()
    .select()
    .from(syncJobs)
    .where(eq(syncJobs.id, jobId))
    .limit(1);
  return row ?? null;
}

/**
 * Recovers any `running` job whose `updated_at` is older than `staleAfterMs`
 * (default 10 minutes). Jobs with remaining retries are reset to `pending` so
 * they resume automatically from disk checkpoints; exhausted jobs are marked `failed`.
 */
export async function recoverStuckSyncJobs(opts?: {
  staleAfterMs?: number;
  now?: Date;
}): Promise<number> {
  const db = getDb();
  const now = opts?.now ?? new Date();
  const staleAfterMs = opts?.staleAfterMs ?? STUCK_JOB_TIMEOUT_MS;
  const cutoff = new Date(now.getTime() - staleAfterMs);

  const requeued = await db
    .update(syncJobs)
    .set({
      status: 'pending',
      attemptCount: sql`${syncJobs.attemptCount} + 1`,
      nextRetryAt: null,
      errorCode: 'timeout',
      errorMessage: STUCK_JOB_ERROR_MESSAGE,
      updatedAt: now,
    })
    .where(
      and(
        eq(syncJobs.status, 'running'),
        lt(syncJobs.updatedAt, cutoff),
        sql`${syncJobs.attemptCount} < ${syncJobs.maxRetries}`,
      ),
    )
    .returning({ id: syncJobs.id });

  const failed = await db
    .update(syncJobs)
    .set({
      status: 'failed',
      attemptCount: sql`${syncJobs.attemptCount} + 1`,
      errorCode: 'timeout',
      errorMessage: STUCK_JOB_ERROR_MESSAGE,
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(syncJobs.status, 'running'),
        lt(syncJobs.updatedAt, cutoff),
        sql`${syncJobs.attemptCount} >= ${syncJobs.maxRetries}`,
      ),
    )
    .returning();

  for (const failedRow of failed) {
    await safeReconcileCatalogEntry(failedRow);
  }

  return requeued.length + failed.length;
}

export interface ClaimNextPendingSyncJobOptions {
  sources?: SourceRule[];
  excludedSourceIds?: string[];
  customSourcesDir?: string;
}

/**
 * Atomically claims an eligible `pending` sync job using PostgreSQL
 * `FOR UPDATE SKIP LOCKED` while enforcing capacity-aware per-rate-limit-group
 * concurrency limits (`maxConcurrentJobs`) and skipping sources whose circuit
 * breaker is currently open.
 */
export async function claimNextPendingSyncJob(
  opts?: ClaimNextPendingSyncJobOptions,
): Promise<SyncJobRow | null> {
  return withClaimLock(async () => {
    const db = getDb();
    const sources = opts?.sources ?? loadAvailableSources(opts?.customSourcesDir);
    // A missing private volume must not consume pending jobs during upgrades.
    const enabledIds = sources.filter((source) => source.enabled).map((source) => source.id);
    if (enabledIds.length === 0) return null;
    const { sourceToGroup, groupMaxConcurrentJobs } = buildRateLimitGroupInfo(sources);

    return db.transaction(async (tx) => {
      const runningSources = await tx.execute<{ source_id: string; running_count: number }>(sql`
        SELECT source_id, count(*)::int AS running_count
        FROM sync_jobs
        WHERE status = 'running' AND source_id IS NOT NULL
        GROUP BY source_id
      `);

      const dbCountByGroup = new Map<string, number>();
      for (const row of runningSources.rows) {
        if (!row.source_id) continue;
        const group = sourceToGroup.get(row.source_id) ?? row.source_id;
        dbCountByGroup.set(
          group,
          (dbCountByGroup.get(group) ?? 0) + Number(row.running_count ?? 0),
        );
      }

      const candidateGroups = new Set<string>([
        ...dbCountByGroup.keys(),
        ...activeRateLimitGroupCounts.keys(),
      ]);

      const exclusionSeeds = new Set<string>([
        ...(opts?.excludedSourceIds ?? []),
        ...getOpenCircuitSourceKeys(),
      ]);

      for (const group of candidateGroups) {
        const activeCount = Math.max(
          dbCountByGroup.get(group) ?? 0,
          activeRateLimitGroupCounts.get(group) ?? 0,
        );
        const maxJobs = groupMaxConcurrentJobs.get(group) ?? 1;
        if (activeCount >= maxJobs) {
          exclusionSeeds.add(group);
        }
      }

      const excludedSourceIds = expandSourceIdsByRateLimitGroup(exclusionSeeds, sources);
      const excludedClause =
        excludedSourceIds.length > 0
          ? sql`AND (j.source_id IS NULL OR j.source_id NOT IN (${sql.join(
              excludedSourceIds.map((id) => sql`${id}`),
              sql`, `,
            )}))`
          : sql``;

      const claimed = await tx.execute<{ id: string }>(sql`
        SELECT j.id
        FROM sync_jobs j
        WHERE j.status = 'pending'
          AND (j.source_id IS NULL OR j.source_id IN (${sql.join(enabledIds.map((id) => sql`${id}`), sql`, `)}))
          AND (j.next_retry_at IS NULL OR j.next_retry_at <= NOW())
          ${excludedClause}
        -- A first TOC check should not wait behind the entire catalog backlog.
        -- Each group has at most one scheduled check. Retries stay in FIFO order.
        ORDER BY (j.targeted AND j.attempt_count = 0) DESC, j.created_at ASC, j.id
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      `);

      const jobId = claimed.rows[0]?.id;
      if (!jobId) {
        return null;
      }

      const now = new Date();
      const [updated] = await tx
        .update(syncJobs)
        .set({
          status: 'running',
          startedAt: sql`COALESCE(${syncJobs.startedAt}, ${now})`,
          updatedAt: now,
          nextRetryAt: null,
          errorCode: null,
          errorMessage: null,
          errorSnippet: null,
        })
        .where(and(eq(syncJobs.id, jobId), eq(syncJobs.status, 'pending')))
        .returning();

      return updated ?? null;
    });
  });
}

async function resolveDuplicateDecision(params: {
  job: SyncJobRow;
  sourceId: string;
  sourceName: string;
  title: string;
  author: string;
  targetChapterCount: number;
}): Promise<
  | { action: 'skip'; book: BookRow; reason: string }
  | { action: 'upgrade'; book: BookRow }
  | { action: 'create' }
> {
  const { job, sourceId, sourceName, title, author, targetChapterCount } = params;
  if (job.bookId || job.duplicatePolicy === 'keep_both') {
    return { action: 'create' };
  }

  const existingBook =
    (await findBookBySourceUrl(job.userId, job.sourceUrl)) ??
    (await findBookByIdentity(job.userId, title, author));

  if (!existingBook) {
    return { action: 'create' };
  }

  // Record this alternate source URL against the existing book even if skipped.
  await upsertBookSourceLink({
    userId: job.userId,
    bookId: existingBook.id,
    sourceId,
    sourceName,
    sourceUrl: job.sourceUrl,
    isPrimary: false,
    lastChapterCount: targetChapterCount,
    lastSyncedAt: new Date(),
  });

  if (job.duplicatePolicy === 'skip_existing' && existingBook.missingChapterCount === 0) {
    return {
      action: 'skip',
      book: existingBook,
      reason: '书库已存在完整版本（跨源去重跳过）',
    };
  }

  if (
    job.duplicatePolicy === 'upgrade_if_better' &&
    existingBook.missingChapterCount === 0 &&
    existingBook.chapterCount >= targetChapterCount
  ) {
    return {
      action: 'skip',
      book: existingBook,
      reason: `现有版本已更完整（已有 ${existingBook.chapterCount} 章 >= 当前源 ${targetChapterCount} 章）`,
    };
  }

  return { action: 'upgrade', book: existingBook };
}

async function backfillSkippedBookMetadata(
  existingBook: BookRow,
  meta: {
    category: BookCategory | null;
    rawCategory: string | null;
    serialStatus: BookSerialStatus;
  },
): Promise<void> {
  const patch: Partial<typeof books.$inferInsert> = {};
  if (existingBook.category === null && !existingBook.categoryLocked && meta.category) {
    patch.category = meta.category;
    if (meta.rawCategory) {
      patch.rawCategory = meta.rawCategory;
    }
  }
  if (existingBook.serialStatus === 'unknown' && meta.serialStatus !== 'unknown') {
    patch.serialStatus = meta.serialStatus;
  }
  if (Object.keys(patch).length === 0) {
    return;
  }
  patch.updatedAt = new Date();
  await getDb().update(books).set(patch).where(eq(books.id, existingBook.id));
}

/**
 * Claims and executes at most one pending sync job.
 * Returns the final `SyncJob` DTO if a job was processed, or `null` if no eligible job exists.
 */
export async function processOneSyncJob(
  opts: ProcessOneSyncJobOptions = {},
): Promise<SyncJob | null> {
  const availableSources = loadAvailableSources(opts.customSourcesDir);
  const job = await claimNextPendingSyncJob({ sources: availableSources });
  if (!job) {
    return null;
  }

  let acquiredRateLimitKey: string | null = null;

  const db = getDb();
  const downloadFn = opts.downloadBookFn ?? downloadBook;
  const fetchTocFn = opts.fetchBookTocFn ?? fetchBookToc;
  const shouldFetchTocSeparately = !opts.downloadBookFn || Boolean(opts.fetchBookTocFn);
  const throttleMs = opts.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
  const throttleChapters = opts.progressThrottleChapters ?? DEFAULT_PROGRESS_THROTTLE_CHAPTERS;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;

  const jobController = new AbortController();
  const onExternalAbort = (): void => {
    const reason = opts.signal?.reason;
    if (isAbortError(reason)) {
      jobController.abort(reason);
    } else {
      const abortErr = new Error(
        reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Worker shutting down',
      );
      abortErr.name = 'AbortError';
      jobController.abort(abortErr);
    }
  };
  if (opts.signal) {
    if (opts.signal.aborted) {
      onExternalAbort();
    } else {
      opts.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let cancelledInDb = false;
  let lastFlushAt = 0;
  let lastFlushedCompleted = -1;
  let lastFlushedTotal = -1;
  let progressChain: Promise<void> = Promise.resolve();

  const touchHeartbeat = (): void => {
    if (cancelledInDb) return;
    void db
      .update(syncJobs)
      .set({ updatedAt: new Date() })
      .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
      .returning({ id: syncJobs.id })
      .then((rows) => {
        if (rows.length === 0) {
          cancelledInDb = true;
          if (!jobController.signal.aborted) {
            jobController.abort(new Error('Sync job cancelled'));
          }
        }
      })
      .catch(() => undefined);
  };

  const heartbeatTimer =
    heartbeatIntervalMs > 0
      ? setInterval(touchHeartbeat, heartbeatIntervalMs)
      : null;

  const flushProgress = (progress: DownloadProgress): Promise<void> => {
    progressChain = progressChain
      .then(async () => {
        if (cancelledInDb) return;
        const updatedRows = await db
          .update(syncJobs)
          .set({
            totalChapters: progress.totalChapters,
            fetchedChapters: progress.fetchedChapters,
            failedChapters: progress.failedChapters,
            updatedAt: new Date(),
          })
          .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
          .returning({ id: syncJobs.id });

        if (updatedRows.length === 0) {
          cancelledInDb = true;
          if (!jobController.signal.aborted) {
            jobController.abort(new Error('Sync job cancelled'));
          }
        }
      })
      .catch((err: unknown) => {
        opts.logger?.warn?.('failed to persist sync job progress', {
          jobId: job.id,
          error: toSafeErrorMessage(err),
        });
      });
    return progressChain;
  };

  const onProgress = async (progress: DownloadProgress): Promise<void> => {
    if (cancelledInDb) {
      if (!jobController.signal.aborted) {
        jobController.abort(new Error('Sync job cancelled'));
      }
      return;
    }

    const nowMs = Date.now();
    const isInitial = lastFlushAt === 0;
    const totalChanged = progress.totalChapters > 0 && progress.totalChapters !== lastFlushedTotal;
    const reachedChapterStep =
      lastFlushedCompleted < 0 ||
      progress.completedChapters - lastFlushedCompleted >= throttleChapters;
    const reachedTimeStep = nowMs - lastFlushAt >= throttleMs;
    const isTerminal = progress.status === 'completed' || progress.status === 'cancelled';

    if (isInitial || totalChanged || reachedChapterStep || reachedTimeStep || isTerminal) {
      lastFlushAt = nowMs;
      lastFlushedCompleted = progress.completedChapters;
      lastFlushedTotal = progress.totalChapters;
      await flushProgress(progress);
    }
  };

  const skipRefresh = async (reason: string, total?: number) => {
    const now = new Date();
    const [row] = await db.update(syncJobs).set({
      status: 'skipped', skippedReason: reason, totalChapters: total,
      fetchedChapters: 0, failedChapters: 0,
      errorCode: null, errorMessage: null, errorSnippet: null, nextRetryAt: null,
      finishedAt: now, updatedAt: now,
    }).where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running'))).returning();
    await clearSyncCache(job.id);
    await safeReconcileCatalogEntry(row, opts.logger);
    return toSyncJobDto(row ?? (await fetchSyncJobById(job.id)) ?? job);
  };

  try {
    // ON DELETE SET NULL must never turn a refresh back into a new import.
    if ((job.targeted || job.repairMissing) && !job.bookId) return await skipRefresh('目标书籍已删除');
    let targetBook: BookRow | undefined;
    if (job.bookId) {
      [targetBook] = await db.select().from(books).where(and(
        eq(books.userId, job.userId), eq(books.id, job.bookId),
      ));
      if (!targetBook) return await skipRefresh('目标书籍已删除');
      if ((job.autoRefresh || job.repairMissing) && (job.sourceUrl !== targetBook.sourceUrl || job.sourceId !== targetBook.sourceId)) {
        return await skipRefresh('目标书源已变更');
      }
    }
    let previous: ParsedChapter[] = [];
    let startIndex = 0;
    let targetCount = 0;
    const source = resolveSourceForJob(job.sourceId, job.sourceUrl, {
      customSourcesDir: opts.customSourcesDir,
      sources: availableSources,
    });
    const rateLimitKey = getSourceRateLimitKey(source);
    acquiredRateLimitKey = rateLimitKey;
    acquireRateLimitGroup(rateLimitKey);
    const proxy = source.proxyRequired ? config.SOURCE_PROXY_URL : undefined;

    if (job.repairMissing) {
      if (!targetBook?.missingChapterCount) return await skipRefresh('书籍已无缺章');
      const count = targetBook.missingChapterCount;
      const report = (fetched: number, attempted: number) => onProgress({
        status: 'downloading', totalChapters: count, completedChapters: attempted,
        fetchedChapters: fetched, failedChapters: attempted - fetched,
        currentChapterIndex: attempted, currentChapterTitle: '',
      });
      await report(0, 0);
      const repaired = await repairBook(job, targetBook, jobController.signal, report, opts.fetchRepairsFn);
      return toSyncJobDto(repaired);
    }

    const existingChapters = await loadSyncChapters(job.id);
    let prefetchedToc: BookTocResult | undefined;

    if (shouldFetchTocSeparately) {
      const cachedManifest = job.bookId ? null : await loadSyncManifest(job.id);
      if (cachedManifest && cachedManifest.chapters.length > 0) {
        prefetchedToc = {
          title: cachedManifest.title,
          author: cachedManifest.author,
          description: cachedManifest.description,
          category: cachedManifest.category ?? null,
          rawCategory: cachedManifest.rawCategory ?? null,
          serialStatus: cachedManifest.serialStatus ?? 'unknown',
          coverUrl: cachedManifest.coverUrl ?? null,
          tocUrl: cachedManifest.tocUrl,
          chapters: cachedManifest.chapters,
        };
      } else {
        await onProgress({
          totalChapters: 0,
          completedChapters: 0,
          fetchedChapters: 0,
          failedChapters: 0,
          currentChapterIndex: 0,
          currentChapterTitle: '',
          status: 'fetching-toc',
        });

        const toc = await fetchTocFn(source, job.sourceUrl, {
          proxy,
          signal: jobController.signal,
          sourceKey: rateLimitKey,
        });
        if (toc.chapters.length === 0) {
          throw new Error(`${source.name}: failed to parse TOC from ${job.sourceUrl}`);
        }
        prefetchedToc = toc;
        await saveSyncManifest(job.id, {
          title: toc.title,
          author: toc.author,
          description: toc.description,
          category: toc.category,
          rawCategory: toc.rawCategory,
          serialStatus: toc.serialStatus,
          coverUrl: toc.coverUrl,
          tocUrl: toc.tocUrl,
          chapters: toc.chapters,
        });
      }

      const tocTitle = (job.title?.trim() || prefetchedToc.title.trim()).trim();
      const tocAuthor = (job.author !== null && job.author.trim()
        ? job.author.trim()
        : prefetchedToc.author.trim());
      const targetChapterCount =
        job.maxChapters && job.maxChapters > 0
          ? Math.min(prefetchedToc.chapters.length, job.maxChapters)
          : prefetchedToc.chapters.length;

      const dedup = await resolveDuplicateDecision({
        job,
        sourceId: source.id,
        sourceName: source.name,
        title: tocTitle,
        author: tocAuthor,
        targetChapterCount,
      });

      if (dedup.action === 'skip') {
        await backfillSkippedBookMetadata(dedup.book, {
          category: prefetchedToc.category,
          rawCategory: prefetchedToc.rawCategory,
          serialStatus: prefetchedToc.serialStatus,
        });
        const finishedAt = new Date();
        const [skippedRow] = await db
          .update(syncJobs)
          .set({
            status: 'skipped',
            bookId: dedup.book.id,
            title: dedup.book.title,
            author: dedup.book.author,
            totalChapters: targetChapterCount,
            skippedReason: dedup.reason,
            errorCode: null,
            errorMessage: null,
            errorSnippet: null,
            nextRetryAt: null,
            finishedAt,
            updatedAt: finishedAt,
          })
          .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
          .returning();
        await clearSyncCache(job.id);
        const finalSkippedRow = skippedRow ?? (await fetchSyncJobById(job.id)) ?? job;
        await safeReconcileCatalogEntry(finalSkippedRow, opts.logger);
        return toSyncJobDto(finalSkippedRow);
      }

      if (dedup.action === 'upgrade') targetBook = dedup.book;

      if (targetBook) {
        previous = await readChaptersForSync(targetBook);
        const plan = planRefresh(targetBook, previous, source, job.sourceUrl, prefetchedToc, targetChapterCount);
        if (plan.skip) {
          // Do not advance the last content update timestamp on a TOC-only poll.
          if (plan.unchanged && prefetchedToc.serialStatus !== 'unknown' &&
              (targetBook.serialStatus === 'unknown' || prefetchedToc.serialStatus === 'completed')) {
            await db.update(books).set({ serialStatus: prefetchedToc.serialStatus }).where(and(
              revisionMatches(targetBook), eq(books.serialStatus, targetBook.serialStatus),
            ));
          }
          return await skipRefresh(plan.skip, targetChapterCount);
        }
        startIndex = plan.startIndex ?? 0;
        targetCount = targetChapterCount;
      }
      for (const [index, chapter] of existingChapters) {
        if (index < startIndex || !matchesCheckpoint(chapter, prefetchedToc, index, source)) {
          existingChapters.delete(index);
        }
      }
    }

    const confirmedPermanentIndices = new Set<number>();
    if (job.attemptCount > 0 || job.failedChapters > 0) {
      const confirmedPermanentRows = await db
        .select({
          chapterIndex: syncJobChapterFailures.chapterIndex,
          chapterTitle: syncJobChapterFailures.chapterTitle,
          chapterUrl: syncJobChapterFailures.chapterUrl,
          errorMessage: syncJobChapterFailures.errorMessage,
        })
        .from(syncJobChapterFailures)
        .where(
          and(
            eq(syncJobChapterFailures.jobId, job.id),
            eq(syncJobChapterFailures.isPermanent, true),
            gte(syncJobChapterFailures.attempts, 2),
            isNull(syncJobChapterFailures.resolvedAt),
          ),
        );
      for (const row of confirmedPermanentRows) {
        if (prefetchedToc && (row.chapterIndex < startIndex || !matchesCheckpoint(
          { title: row.chapterTitle, url: row.chapterUrl }, prefetchedToc, row.chapterIndex, source,
        ))) continue;
        confirmedPermanentIndices.add(row.chapterIndex);
        if (!existingChapters.has(row.chapterIndex)) {
          existingChapters.set(row.chapterIndex, {
            index: row.chapterIndex,
            title: row.chapterTitle,
            url: row.chapterUrl,
            content: '',
            status: 'failed',
            error: row.errorMessage,
            permanent: true,
          });
        }
      }
    }

    let downloaded = await downloadFn(source, job.sourceUrl, {
      prefetchedToc,
      existingChapters: existingChapters.size > 0 ? existingChapters : undefined,
      skipFailedIndices:
        confirmedPermanentIndices.size > 0 ? confirmedPermanentIndices : undefined,
      startIndex,
      maxChapters: job.maxChapters ? job.maxChapters - startIndex : undefined,
      titleHint: job.title ?? undefined,
      authorHint: job.author ?? undefined,
      proxy,
      sourceKey: rateLimitKey,
      signal: jobController.signal,
      onChapterResult: async (chapter) => {
        await saveSyncChapter(job.id, chapter);
      },
      onProgress: startIndex ? (progress) => onProgress({
        ...progress,
        totalChapters: progress.totalChapters + startIndex,
        completedChapters: progress.completedChapters + startIndex,
        fetchedChapters: progress.fetchedChapters + startIndex,
        currentChapterIndex: progress.currentChapterIndex + startIndex,
      }) : onProgress,
    });

    await progressChain;

    const currentBeforeIngest = await fetchSyncJobById(job.id);
    if (cancelledInDb || !currentBeforeIngest || currentBeforeIngest.status === 'cancelled') {
      return toSyncJobDto(currentBeforeIngest ?? job);
    }

    if (job.bookId && targetBook) {
      const [unchanged] = await db.select({ id: books.id }).from(books).where(revisionMatches(targetBook));
      if (!unchanged) return await skipRefresh('目标书籍已删除或版本已变更');
    }
    if (startIndex && targetBook && prefetchedToc) {
      downloaded = await appendNewChapters(targetBook, previous, downloaded, targetCount, prefetchedToc, source);
    }

    if (downloaded.fetchedChapters === 0) {
      const allPermanentMissing =
        downloaded.chapters.length > 0 &&
        downloaded.chapters.every((ch) => ch.status === 'failed' && Boolean(ch.permanent));
      if (allPermanentMissing) {
        throw new ChapterMissingError('所有章节内容缺失（0 章有效正文）');
      }
      throw new SourceUnavailableError('所有章节抓取失败（0 章成功）');
    }

    const finalTitle = (job.title?.trim() || downloaded.title.trim() || '未命名书籍').trim();
    const finalAuthor = job.author !== null ? job.author : downloaded.author;

    // If separate TOC pre-check was skipped (e.g. direct mocked downloadBookFn in tests),
    // still enforce cross-source dedup before ingestion.
    if (!shouldFetchTocSeparately && !targetBook) {
      const dedup = await resolveDuplicateDecision({
        job,
        sourceId: source.id,
        sourceName: source.name,
        title: finalTitle,
        author: finalAuthor,
        targetChapterCount: downloaded.totalChapters,
      });

      if (dedup.action === 'skip') {
        await backfillSkippedBookMetadata(dedup.book, {
          category: downloaded.category,
          rawCategory: downloaded.rawCategory,
          serialStatus: downloaded.serialStatus,
        });
        const finishedAt = new Date();
        const [skippedRow] = await db
          .update(syncJobs)
          .set({
            status: 'skipped',
            bookId: dedup.book.id,
            title: dedup.book.title,
            author: dedup.book.author,
            totalChapters: downloaded.totalChapters,
            skippedReason: dedup.reason,
            errorCode: null,
            errorMessage: null,
            errorSnippet: null,
            nextRetryAt: null,
            finishedAt,
            updatedAt: finishedAt,
          })
          .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
          .returning();
        await clearSyncCache(job.id);
        const finalSkippedRow = skippedRow ?? (await fetchSyncJobById(job.id)) ?? job;
        await safeReconcileCatalogEntry(finalSkippedRow, opts.logger);
        return toSyncJobDto(finalSkippedRow);
      }

      if (dedup.action === 'upgrade') {
        targetBook = dedup.book;
      }
    }

    const failedList = downloaded.chapters.filter((ch) => ch.status === 'failed');
    const succeededIndices = downloaded.chapters
      .filter((ch) => ch.status === 'fetched')
      .map((ch) => ch.index);
    const failedCount = Math.max(downloaded.failedChapters, failedList.length);

    if (targetBook && !startIndex) {
      if (failedCount > targetBook.missingChapterCount ||
          downloaded.fetchedChapters < targetBook.chapterCount ||
          downloaded.totalChapters < targetBook.chapterCount + targetBook.missingChapterCount ||
          (downloaded.assembledChapters && downloaded.assembledChapters.length !== downloaded.fetchedChapters)) {
        throw new SourceUnavailableError('更新后章节减少或缺章增多，保留已有版本');
      }
      assertNoLostChapters(previous.length ? previous : await readChaptersForSync(targetBook), source, downloaded);
    }

    const targetBookId = targetBook?.id;
    const tagsToApply =
      targetBookId && job.tagsJson.length === 0 ? undefined : job.tagsJson;
    const descriptionToApply =
      downloaded.description && downloaded.description.trim().length > 0
        ? downloaded.description
        : targetBookId
          ? undefined
          : null;

    let existingCategoryLocked = false;
    if (targetBookId) {
      const [existingMeta] = await db
        .select({ categoryLocked: books.categoryLocked })
        .from(books)
        .where(and(eq(books.id, targetBookId), eq(books.userId, job.userId)))
        .limit(1);
      existingCategoryLocked = Boolean(existingMeta?.categoryLocked);
    }

    const jobCategory = (job.category as BookCategory | null) ?? null;
    const normTitle = truncateText(normalizeBookTitle(finalTitle), 200);
    const normAuthor = truncateText(normalizeBookAuthor(finalAuthor), 120);
    const categoryToApply: BookCategory | undefined = existingCategoryLocked
      ? undefined
      : await resolveConsensusCategory(
          job.userId,
          normTitle,
          normAuthor,
          downloaded.category,
          jobCategory,
          source.id,
          categoryWeights(availableSources),
        );

    const ingestedBook = await ingestNormalizedBook({
      userId: job.userId,
      title: finalTitle,
      author: finalAuthor,
      description: descriptionToApply,
      tags: tagsToApply,
      category: categoryToApply,
      rawCategory: downloaded.rawCategory ?? undefined,
      forceCategory: false,
      serialStatus: prefetchedToc && job.maxChapters && job.maxChapters < prefetchedToc.chapters.length
        ? 'unknown' : downloaded.serialStatus,
      missingChapterCount: failedCount,
      utf8Content: downloaded.txtContent,
      explicitChapters: downloaded.assembledChapters,
      originalFilename: `${finalTitle}.txt`,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: job.sourceUrl,
      existingBookId: targetBookId,
      expectedFileRelPath: targetBook?.fileRelPath,
      onDuplicate: job.duplicatePolicy === 'keep_both' && !targetBookId ? 'keep' : 'replace',
    });

    const now = new Date();

    // Persist chapter failures & mark recovered chapters as resolved
    for (const ch of failedList) {
      if (confirmedPermanentIndices.has(ch.index)) {
        await db
          .update(syncJobChapterFailures)
          .set({
            bookId: ingestedBook.id,
            updatedAt: now,
          })
          .where(
            and(
              eq(syncJobChapterFailures.jobId, job.id),
              eq(syncJobChapterFailures.chapterIndex, ch.index),
            ),
          );
        continue;
      }

      const isPermanent = Boolean(ch.permanent);
      await db
        .insert(syncJobChapterFailures)
        .values({
          jobId: job.id,
          bookId: ingestedBook.id,
          userId: job.userId,
          chapterIndex: ch.index,
          chapterTitle: truncateText(ch.title || `第 ${ch.index + 1} 章`, 255),
          chapterUrl: ch.url,
          errorMessage: truncateText(ch.error || '章节抓取失败', MAX_ERROR_MESSAGE_LENGTH),
          attempts: 1,
          isPermanent,
          resolvedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [syncJobChapterFailures.jobId, syncJobChapterFailures.chapterIndex],
          set: {
            bookId: ingestedBook.id,
            chapterTitle: truncateText(ch.title || `第 ${ch.index + 1} 章`, 255),
            chapterUrl: ch.url,
            errorMessage: truncateText(ch.error || '章节抓取失败', MAX_ERROR_MESSAGE_LENGTH),
            attempts: sql`${syncJobChapterFailures.attempts} + 1`,
            isPermanent,
            resolvedAt: null,
            updatedAt: now,
          },
        });
    }

    if (failedCount === 0) {
      await db
        .update(syncJobChapterFailures)
        .set({ resolvedAt: now, updatedAt: now })
        .where(
          and(
            eq(syncJobChapterFailures.userId, job.userId),
            isNull(syncJobChapterFailures.resolvedAt),
            or(
              eq(syncJobChapterFailures.jobId, job.id),
              eq(syncJobChapterFailures.bookId, ingestedBook.id),
            ),
          ),
        );
    } else if (succeededIndices.length > 0) {
      await db
        .update(syncJobChapterFailures)
        .set({ resolvedAt: now, updatedAt: now })
        .where(
          and(
            eq(syncJobChapterFailures.userId, job.userId),
            isNull(syncJobChapterFailures.resolvedAt),
            inArray(syncJobChapterFailures.chapterIndex, succeededIndices),
            or(
              eq(syncJobChapterFailures.jobId, job.id),
              eq(syncJobChapterFailures.bookId, ingestedBook.id),
            ),
          ),
        );
    }

    const transientFailedCount =
      failedList.length > 0
        ? failedList.filter((ch) => !ch.permanent).length
        : failedCount;

    const shouldAutoPatch =
      Boolean(opts.autoPatchPartial) &&
      transientFailedCount > 0 &&
      transientFailedCount <= AUTO_PATCH_MAX_FAILED_CHAPTERS &&
      job.attemptCount < job.maxRetries;

    const finalStatus: SyncJobStatus =
      failedCount === 0 ? 'completed' : shouldAutoPatch ? 'pending' : 'partial_completed';
    const finishedAt = new Date();
    const nextRetryAt = shouldAutoPatch
      ? new Date(finishedAt.getTime() + Math.max(0, opts.autoPatchCooldownMs ?? AUTO_PATCH_COOLDOWN_MS))
      : null;

    const [completedRow] = await db
      .update(syncJobs)
      .set({
        status: finalStatus,
        targeted: true,
        bookId: ingestedBook.id,
        title: ingestedBook.title,
        author: ingestedBook.author,
        totalChapters: downloaded.totalChapters,
        fetchedChapters: downloaded.fetchedChapters,
        failedChapters: failedCount,
        attemptCount: shouldAutoPatch ? job.attemptCount + 1 : job.attemptCount,
        errorCode: null,
        errorMessage: null,
        errorSnippet: null,
        nextRetryAt,
        finishedAt: shouldAutoPatch ? null : finishedAt,
        updatedAt: finishedAt,
      })
      .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
      .returning();

    if (shouldAutoPatch) {
      opts.logger?.info?.('partial sync ingested; scheduled automatic missing-chapter patch', {
        jobId: job.id,
        bookId: ingestedBook.id,
        failedChapters: failedCount,
        attempt: job.attemptCount + 1,
        maxRetries: job.maxRetries,
        nextRetryAt: nextRetryAt?.toISOString(),
      });
    }

    if (failedCount === 0) {
      await clearSyncCache(job.id);
    }

    if (completedRow) {
      await safeReconcileCatalogEntry(completedRow, opts.logger);
      return toSyncJobDto(completedRow);
    }

    const latest = await fetchSyncJobById(job.id);
    await safeReconcileCatalogEntry(latest, opts.logger);
    return toSyncJobDto(latest ?? job);
  } catch (err: unknown) {
    await progressChain;

    const latest = await fetchSyncJobById(job.id);
    if (cancelledInDb || latest?.status === 'cancelled') {
      return toSyncJobDto(latest ?? job);
    }

    // Graceful worker shutdown / interrupt: reset to pending & preserve disk checkpoint
    const isShutdownAbort =
      Boolean(opts.signal?.aborted) &&
      (isAbortError(err) || err === opts.signal?.reason || err === jobController.signal.reason);
    if (isShutdownAbort) {
      const now = new Date();
      const [requeuedRow] = await db
        .update(syncJobs)
        .set({
          status: 'pending',
          nextRetryAt: null,
          updatedAt: now,
        })
        .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
        .returning();

      opts.logger?.info?.('sync job interrupted by shutdown; requeued with checkpoint', {
        jobId: job.id,
      });

      return toSyncJobDto(requeuedRow ?? latest ?? job);
    }

    if (err instanceof SourceCircuitOpenError) {
      const now = new Date();
      const deferMs = Math.max(30_000, err.retryAfterMs);
      const nextRetryAt = new Date(now.getTime() + deferMs);
      const errorMessage = toSafeErrorMessage(err);
      const errorSnippet = err.responseSnippet
        ? truncateText(err.responseSnippet, MAX_ERROR_SNIPPET_LENGTH)
        : null;

      const [deferredRow] = await db
        .update(syncJobs)
        .set({
          status: 'pending',
          attemptCount: job.attemptCount,
          nextRetryAt,
          errorCode: 'rate_limited',
          errorMessage,
          errorSnippet,
          finishedAt: null,
          updatedAt: now,
        })
        .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
        .returning();

      opts.logger?.warn?.('sync job deferred due to open source circuit', {
        jobId: job.id,
        sourceKey: err.sourceKey,
        attempt: job.attemptCount,
        maxRetries: job.maxRetries,
        nextRetryAt: nextRetryAt.toISOString(),
        error: errorMessage,
      });

      return toSyncJobDto(deferredRow ?? latest ?? job);
    }

    if (job.repairMissing && err instanceof AppError && err.code === 'REPAIR_UNSAFE') {
      return await skipRefresh(err.message);
    }
    if (err instanceof AppError && job.bookId &&
        (err.code === 'BOOK_NOT_FOUND' || (err.code === 'BOOK_CHANGED' && job.autoRefresh))) {
      return await skipRefresh('目标书籍已删除或版本已变更');
    }
    const classified = classifySyncError(err);
    const nextAttempt = job.attemptCount + 1;
    const now = new Date();

    if (classified.retryable && nextAttempt <= job.maxRetries) {
      const backoffMs =
        classified.retryAfterMs !== undefined
          ? Math.max(1000, classified.retryAfterMs)
          : Math.min(MAX_RETRY_BACKOFF_MS, BASE_RETRY_BACKOFF_MS * Math.pow(2, job.attemptCount));
      const nextRetryAt = new Date(now.getTime() + backoffMs);

      const [scheduledRow] = await db
        .update(syncJobs)
        .set({
          status: 'pending',
          attemptCount: nextAttempt,
          nextRetryAt,
          errorCode: classified.code,
          errorMessage: classified.message,
          errorSnippet: classified.snippet,
          finishedAt: null,
          updatedAt: now,
        })
        .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
        .returning();

      opts.logger?.warn?.('sync job failed with retryable error; scheduled retry', {
        jobId: job.id,
        attempt: nextAttempt,
        maxRetries: job.maxRetries,
        errorCode: classified.code,
        nextRetryAt: nextRetryAt.toISOString(),
        error: classified.message,
      });

      return toSyncJobDto(scheduledRow ?? latest ?? job);
    }

    const [failedRow] = await db
      .update(syncJobs)
      .set({
        status: 'failed',
        attemptCount: nextAttempt,
        nextRetryAt: null,
        errorCode: classified.code,
        errorMessage: classified.message,
        errorSnippet: classified.snippet,
        finishedAt: now,
        updatedAt: now,
      })
      .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
      .returning();

    opts.logger?.error?.('sync job failed', {
      jobId: job.id,
      attempt: nextAttempt,
      errorCode: classified.code,
      error: classified.message,
    });

    const finalFailedRow = failedRow ?? latest ?? job;
    await safeReconcileCatalogEntry(finalFailedRow, opts.logger);
    return toSyncJobDto(finalFailedRow);
  } finally {
    if (acquiredRateLimitKey) {
      releaseRateLimitGroup(acquiredRateLimitKey);
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
    }
    if (opts.signal) {
      opts.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
