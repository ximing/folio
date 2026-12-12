import type { SyncJob } from '@folio/dto';
import {
  downloadBook,
  isAbortError,
  type DownloadProgress,
} from '@folio/source-engine';
import { and, eq, lt, sql } from 'drizzle-orm';
import { ingestNormalizedBook } from '../books/books.service.js';
import { getDb } from '../db/index.js';
import { syncJobs, type SyncJobRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import { resolveSourceForJob } from './sources.service.js';
import { toSyncJobDto } from './sync-jobs.service.js';

export const STUCK_JOB_TIMEOUT_MS = 30 * 60 * 1000;
export const STUCK_JOB_ERROR_MESSAGE = '同步任务超时中断，请重新发起';

const DEFAULT_PROGRESS_THROTTLE_MS = 1500;
const DEFAULT_PROGRESS_THROTTLE_CHAPTERS = 5;
const MAX_ERROR_MESSAGE_LENGTH = 1000;

export interface SyncWorkerLogger {
  info?: (msg: string, meta?: Record<string, unknown>) => void;
  warn?: (msg: string, meta?: Record<string, unknown>) => void;
  error?: (msg: string, meta?: Record<string, unknown>) => void;
}

export interface ProcessOneSyncJobOptions {
  downloadBookFn?: typeof downloadBook;
  customSourcesDir?: string;
  signal?: AbortSignal;
  progressThrottleMs?: number;
  progressThrottleChapters?: number;
  logger?: SyncWorkerLogger;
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
  return [...normalized].slice(0, MAX_ERROR_MESSAGE_LENGTH).join('');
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
 * Resets any `running` job whose `updated_at` is older than `staleAfterMs`
 * (default 30 minutes) to `failed` so crashed workers never leave jobs stuck.
 */
export async function recoverStuckSyncJobs(opts?: {
  staleAfterMs?: number;
  now?: Date;
}): Promise<number> {
  const now = opts?.now ?? new Date();
  const staleAfterMs = opts?.staleAfterMs ?? STUCK_JOB_TIMEOUT_MS;
  const cutoff = new Date(now.getTime() - staleAfterMs);

  const recovered = await getDb()
    .update(syncJobs)
    .set({
      status: 'failed',
      errorMessage: STUCK_JOB_ERROR_MESSAGE,
      finishedAt: now,
      updatedAt: now,
    })
    .where(and(eq(syncJobs.status, 'running'), lt(syncJobs.updatedAt, cutoff)))
    .returning({ id: syncJobs.id });

  return recovered.length;
}

/**
 * Atomically claims the oldest `pending` sync job using PostgreSQL
 * `FOR UPDATE SKIP LOCKED` and transitions it to `running`.
 */
export async function claimNextPendingSyncJob(): Promise<SyncJobRow | null> {
  const db = getDb();
  return db.transaction(async (tx) => {
    const claimed = await tx.execute<{ id: string }>(sql`
      SELECT id
      FROM sync_jobs
      WHERE status = 'pending'
      ORDER BY created_at ASC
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
        startedAt: now,
        updatedAt: now,
        errorMessage: null,
      })
      .where(and(eq(syncJobs.id, jobId), eq(syncJobs.status, 'pending')))
      .returning();

    return updated ?? null;
  });
}

/**
 * Claims and executes at most one pending sync job.
 * Returns the final `SyncJob` DTO if a job was processed, or `null` if the queue was empty.
 */
export async function processOneSyncJob(
  opts: ProcessOneSyncJobOptions = {},
): Promise<SyncJob | null> {
  const job = await claimNextPendingSyncJob();
  if (!job) {
    return null;
  }

  const db = getDb();
  const downloadFn = opts.downloadBookFn ?? downloadBook;
  const throttleMs = opts.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
  const throttleChapters = opts.progressThrottleChapters ?? DEFAULT_PROGRESS_THROTTLE_CHAPTERS;

  const jobController = new AbortController();
  const onExternalAbort = (): void => {
    jobController.abort(opts.signal?.reason ?? new Error('Worker shutting down'));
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

  try {
    const source = resolveSourceForJob(job.sourceId, job.sourceUrl, {
      customSourcesDir: opts.customSourcesDir,
    });

    const downloaded = await downloadFn(source, job.sourceUrl, {
      maxChapters: job.maxChapters ?? undefined,
      titleHint: job.title ?? undefined,
      authorHint: job.author ?? undefined,
      signal: jobController.signal,
      onProgress,
    });

    await progressChain;

    const currentBeforeIngest = await fetchSyncJobById(job.id);
    if (cancelledInDb || !currentBeforeIngest || currentBeforeIngest.status === 'cancelled') {
      return toSyncJobDto(currentBeforeIngest ?? job);
    }

    const finalTitle = (job.title?.trim() || downloaded.title.trim() || '未命名书籍').trim();
    const finalAuthor = job.author !== null ? job.author : downloaded.author;
    const tagsToApply =
      job.bookId && job.tagsJson.length === 0 ? undefined : job.tagsJson;
    const descriptionToApply =
      downloaded.description && downloaded.description.trim().length > 0
        ? downloaded.description
        : job.bookId
          ? undefined
          : null;

    const ingestedBook = await ingestNormalizedBook({
      userId: job.userId,
      title: finalTitle,
      author: finalAuthor,
      description: descriptionToApply,
      tags: tagsToApply,
      utf8Content: downloaded.txtContent,
      originalFilename: `${finalTitle}.txt`,
      sourceId: source.id,
      sourceUrl: job.sourceUrl,
      existingBookId: job.bookId ?? undefined,
      onDuplicate: 'replace',
    });

    const finishedAt = new Date();
    const [completedRow] = await db
      .update(syncJobs)
      .set({
        status: 'completed',
        bookId: ingestedBook.id,
        title: ingestedBook.title,
        author: ingestedBook.author,
        totalChapters: downloaded.totalChapters,
        fetchedChapters: downloaded.fetchedChapters,
        failedChapters: downloaded.failedChapters,
        errorMessage: null,
        finishedAt,
        updatedAt: finishedAt,
      })
      .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
      .returning();

    if (completedRow) {
      return toSyncJobDto(completedRow);
    }

    const latest = await fetchSyncJobById(job.id);
    return toSyncJobDto(latest ?? job);
  } catch (err: unknown) {
    await progressChain;

    const latest = await fetchSyncJobById(job.id);
    if (cancelledInDb || latest?.status === 'cancelled') {
      return toSyncJobDto(latest ?? job);
    }

    const errorMessage =
      opts.signal?.aborted && isAbortError(err)
        ? '同步任务因服务停止而中断，请重新发起'
        : toSafeErrorMessage(err);

    const finishedAt = new Date();
    const [failedRow] = await db
      .update(syncJobs)
      .set({
        status: 'failed',
        errorMessage,
        finishedAt,
        updatedAt: finishedAt,
      })
      .where(and(eq(syncJobs.id, job.id), eq(syncJobs.status, 'running')))
      .returning();

    opts.logger?.error?.('sync job failed', {
      jobId: job.id,
      error: errorMessage,
    });

    return toSyncJobDto(failedRow ?? latest ?? job);
  } finally {
    if (opts.signal) {
      opts.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
