import { config } from './config.js';
import { pool } from './db/index.js';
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
        logger.warn?.(`worker received second ${sig}, aborting active job`);
        activeJobController.abort(new Error(`Worker aborted by ${sig}`));
        return;
      }
      shuttingDown = true;
      logger.info?.(`worker received ${sig}, shutting down gracefully`);
      idleController.abort();
    });
  }

  logger.info?.('folio sync worker started', { pollMs: config.WORKER_POLL_MS });

  let lastRecoveryAt = 0;
  const runRecoveryIfDue = async (): Promise<void> => {
    const nowMs = Date.now();
    if (nowMs - lastRecoveryAt < RECOVERY_INTERVAL_MS) {
      return;
    }
    lastRecoveryAt = nowMs;
    try {
      const recoveredCount = await recoverStuckSyncJobs();
      if (recoveredCount > 0) {
        logger.warn?.('recovered stuck sync jobs', { count: recoveredCount });
      }
    } catch (err: unknown) {
      logger.error?.('failed to recover stuck sync jobs', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  try {
    await runRecoveryIfDue();

    while (!shuttingDown) {
      await runRecoveryIfDue();

      let processed: Awaited<ReturnType<typeof processOneSyncJob>> = null;
      try {
        processed = await processOneSyncJob({
          signal: activeJobController.signal,
          logger,
        });
      } catch (err: unknown) {
        logger.error?.('unexpected error while polling sync jobs', {
          error: err instanceof Error ? err.message : String(err),
        });
      }

      if (shuttingDown) {
        break;
      }

      if (processed) {
        logger.info?.('processed sync job', {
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
  } finally {
    await pool.end();
    logger.info?.('folio sync worker stopped');
  }
}

void runWorker().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
