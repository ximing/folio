import {
  acknowledgeReadingQueue,
  mergeReadingQueue,
  readingSessionInputSchema,
  splitReadingSpan,
  type ReadingSessionBatch,
  type ReadingSessionBatchResult,
  type ReadingSessionInput,
} from '@folio/dto';
import { humanError, isOfflineError } from '../../lib/errors.js';

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface FlushResult {
  pending: number;
  accepted: number;
  rejected: number;
  retryable: number;
  offline: boolean;
  error: string | null;
}

export function readingQueueKey(userId: string): string {
  return `folio.reading.queue.v1.${userId}`;
}

export function createEventId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID();
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') cryptoObj.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((item) => item.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function parseReadingQueue(raw: string | null): ReadingSessionInput[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const result = readingSessionInputSchema.safeParse(item);
      return result.success ? [result.data] : [];
    });
  } catch {
    return [];
  }
}

/** Seconds the server would actually store. Invalid spans contribute nothing. */
export function unsyncedSeconds(queue: readonly ReadingSessionInput[]): number {
  return queue.reduce((sum, session) => (
    sum + splitReadingSpan(session).reduce((inner, piece) => inner + piece.activeSeconds, 0)
  ), 0);
}

export function createReadingQueue(
  store: KeyValueStore,
  submit: (batch: ReadingSessionBatch) => Promise<ReadingSessionBatchResult>,
) {
  const chains = new Map<string, Promise<unknown>>();

  const exclusive = <T>(userId: string, task: () => Promise<T>): Promise<T> => {
    const previous = chains.get(userId) ?? Promise.resolve();
    const run = previous.then(task, task);
    chains.set(userId, run.then(() => undefined, () => undefined));
    return run;
  };

  const read = async (userId: string) => parseReadingQueue(await store.getItem(readingQueueKey(userId)));

  const write = (userId: string, queue: ReadingSessionInput[]) => (
    store.setItem(readingQueueKey(userId), JSON.stringify(queue))
  );

  return {
    enqueue(userId: string, sessions: readonly ReadingSessionInput[]): Promise<void> {
      if (sessions.length === 0) return Promise.resolve();
      return exclusive(userId, async () => {
        const current = await read(userId);
        await write(userId, mergeReadingQueue(current, sessions));
      });
    },
    pending(userId: string): Promise<ReadingSessionInput[]> {
      return exclusive(userId, () => read(userId));
    },
    flush(userId: string): Promise<FlushResult> {
      return exclusive(userId, async () => {
        let queue = await read(userId);
        let accepted = 0;
        let rejected = 0;
        let retryable = 0;
        let batches = 0;
        while (queue.length > 0 && batches < 10) {
          const batch = queue.slice(0, 50);
          const tail = queue.slice(50);
          batches += 1;
          try {
            const result = await submit({ sessions: batch });
            accepted += result.acceptedIds.length;
            rejected += result.rejectedIds.length;
            retryable += result.retryableIds.length;
            const kept = acknowledgeReadingQueue(batch, result);
            queue = mergeReadingQueue(kept, tail);
            await write(userId, queue);
            if (kept.length > 0) break;
          } catch (error) {
            await write(userId, queue);
            return {
              pending: queue.length,
              accepted,
              rejected,
              retryable,
              offline: isOfflineError(error),
              error: humanError(error, '阅读记录还没有同步'),
            };
          }
        }
        return { pending: queue.length, accepted, rejected, retryable, offline: false, error: null };
      });
    },
  };
}
