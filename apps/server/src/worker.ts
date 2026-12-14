import { runBlobCleanup } from './storage/blob-cleanup.js';
import { config } from './config.js';
import { pool } from './db/index.js';
import { runAutoRefreshTick } from './sources/auto-refresh.js';
import { runCatalogTick } from './sources/catalog-crawler.js';
import {
  processOneSyncJob,
  recoverStuckSyncJobs,
  type SyncWorkerLogger,
} from './sources/sync-worker.js';

const RECOVERY_INTERVAL_MS = 5 * 60 * 1000;

const logger: SyncWorkerLogger = {
  info(msg, meta) {
    console.info(JSON.stringify({ level: 'info', service: 'folio-worker', msg, ...meta }));
  },
  warn(msg, meta) {
    console.warn(JSON.stringify({ level: 'warn', service: 'folio-worker', msg, ...meta }));
  },
  error(msg, meta) {
    console.error(JSON.stringify({ level: 'error', service: 'folio-worker', msg, ...meta }));
  },
};

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function runWorker(): Promise<void> {
  let shuttingDown = false;
  const idleController = new AbortController();
  const activeJobController = new AbortController();

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      if (shuttingDown) {
        logger.warn?.(`worker received second ${sig}, forcing exit`);
        process.exit(1);
      }
      shuttingDown = true;
      logger.info?.(`worker received ${sig}, checkpointing active jobs and shutting down`);
      idleController.abort();
      const abortErr = new Error(`Worker shutting down (${sig})`);
      abortErr.name = 'AbortError';
      activeJobController.abort(abortErr);
    });
  }

  const concurrency = config.WORKER_CONCURRENCY;
  logger.info?.('folio sync worker started', {
    pollMs: config.WORKER_POLL_MS,
    concurrency,
    autoRefresh: config.SYNC_AUTO_REFRESH_ENABLED,
    autoRepair: config.SYNC_AUTO_REPAIR_ENABLED,
    catalogIntervalMs: config.CATALOG_CRAWL_INTERVAL_MS,
  });

  let lastRecoveryAt = 0;
  let recoveryInFlight: Promise<void> | null = null;

  const runRecoveryIfDue = async (): Promise<void> => {
    const nowMs = Date.now();
    if (nowMs - lastRecoveryAt < RECOVERY_INTERVAL_MS) {
      return;
    }
    if (recoveryInFlight) {
      return recoveryInFlight;
    }
    lastRecoveryAt = nowMs;
    recoveryInFlight = (async () => {
      try {
        const recoveredCount = await recoverStuckSyncJobs();
        if (recoveredCount > 0) {
          logger.warn?.('recovered stuck sync jobs', { count: recoveredCount });
        }
      } catch (err: unknown) {
        logger.error?.('failed to recover stuck sync jobs', {
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        recoveryInFlight = null;
      }
    })();
    return recoveryInFlight;
  };

  const runSlot = async (slotIndex: number): Promise<void> => {
    while (!shuttingDown) {
      if (slotIndex === 0) {
        await runRecoveryIfDue();
      }

      let processed: Awaited<ReturnType<typeof processOneSyncJob>> = null;
      try {
        processed = await processOneSyncJob({
          signal: activeJobController.signal,
          autoPatchPartial: true,
          logger,
        });
      } catch (err: unknown) {
        logger.error?.('unexpected error while polling sync jobs', {
          slot: slotIndex,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      if (shuttingDown) {
        break;
      }

      if (processed) {
        logger.info?.('processed sync job', {
          slot: slotIndex,
          jobId: processed.id,
          status: processed.status,
          bookId: processed.bookId,
          fetchedChapters: processed.fetchedChapters,
          failedChapters: processed.failedChapters,
        });
        continue;
      }

      await sleepAbortable(config.WORKER_POLL_MS, idleController.signal);
    }
  };

  const runCleanupLoop = async (): Promise<void> => {
    while (!shuttingDown) {
      try {
        await runBlobCleanup();
      } catch {
        logger.warn?.('book cleanup queue unavailable');
      }
      await sleepAbortable(30000, idleController.signal);
    }
  };

  const runAutoRefreshLoop = async (): Promise<void> => {
    while ((config.SYNC_AUTO_REFRESH_ENABLED || config.SYNC_AUTO_REPAIR_ENABLED) && !shuttingDown) {
      try {
        const queued = await runAutoRefreshTick({ signal: idleController.signal });
        if (queued) logger.info?.('scheduled book updates', { queued });
      } catch (err) {
        if (!shuttingDown) {
          logger.error?.('book update scheduling failed', {
            error: err instanceof Error ? err.name : 'Unknown error',
          });
        }
      }
      await sleepAbortable(config.SYNC_AUTO_REFRESH_INTERVAL_MS, idleController.signal);
    }
  };

  const runCatalogLoop = async (): Promise<void> => {
    while (!shuttingDown) {
      try {
        const tick = await runCatalogTick({
          signal: idleController.signal,
          logger,
        });
        if (
          tick.pagesCrawled > 0 ||
          tick.entriesInserted > 0 ||
          tick.jobsEnqueued > 0 ||
          tick.entriesSkippedAsDuplicate > 0
        ) {
          logger.info?.('catalog crawl tick completed', { ...tick });
        }
      } catch (err: unknown) {
        if (!shuttingDown) {
          logger.error?.('unexpected error in catalog crawl loop', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (shuttingDown) {
        break;
      }

      await sleepAbortable(config.CATALOG_CRAWL_INTERVAL_MS, idleController.signal);
    }
  };

  try {
    await runRecoveryIfDue();
    await Promise.all([
      ...Array.from({ length: concurrency }, (_, idx) => runSlot(idx)),
      runCatalogLoop(),
      runAutoRefreshLoop(),
      runCleanupLoop(),
    ]);
  } finally {
    await pool.end();
    logger.info?.('folio sync worker stopped');
  }
}

void runWorker().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
