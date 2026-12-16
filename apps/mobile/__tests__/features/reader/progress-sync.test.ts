import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock('../../../src/lib/api', () => ({
  client: {
    updateReadingProgress: vi.fn(),
  },
}));

import type { ReadingProgress } from '@folio/dto';
import {
  createProgressSync,
  LOCAL_PROGRESS_KEY_PREFIX,
  resolveInitialProgress,
  type LocalProgressRecord,
  type ProgressStorageAdapter,
} from '../../../src/features/reader/progress-sync';

function createMemoryStorage(): ProgressStorageAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(key: string) {
      return data.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      data.set(key, value);
    },
    async removeItem(key: string) {
      data.delete(key);
    },
  };
}

describe('progress-sync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('resolveInitialProgress', () => {
    it('falls back to chapter 0 when neither remote nor local exists', () => {
      expect(resolveInitialProgress(null, null)).toEqual({
        chapterIndex: 0,
        scrollRatio: 0,
        source: 'default',
        shouldSyncToRemote: false,
      });
    });

    it('picks remote when only remote exists or remote is newer/equal', () => {
      const remote: ReadingProgress = {
        chapterIndex: 12,
        scrollRatio: 0.65,
        updatedAt: '2026-06-01T12:00:00.000Z',
      };
      const olderLocal: LocalProgressRecord = {
        chapterIndex: 10,
        scrollRatio: 0.2,
        updatedAt: '2026-06-01T11:00:00.000Z',
        dirty: true,
      };

      expect(resolveInitialProgress(remote, null)).toEqual({
        chapterIndex: 12,
        scrollRatio: 0.65,
        source: 'remote',
        shouldSyncToRemote: false,
      });

      expect(resolveInitialProgress(remote, olderLocal)).toEqual({
        chapterIndex: 12,
        scrollRatio: 0.65,
        source: 'remote',
        shouldSyncToRemote: false,
      });
    });

    it('picks local when local is newer and flags shouldSyncToRemote when dirty', () => {
      const remote: ReadingProgress = {
        chapterIndex: 5,
        scrollRatio: 0.1,
        updatedAt: '2026-06-01T10:00:00.000Z',
      };
      const newerDirtyLocal: LocalProgressRecord = {
        chapterIndex: 8,
        scrollRatio: 0.75,
        updatedAt: '2026-06-01T10:05:00.000Z',
        dirty: true,
      };
      const newerCleanLocal: LocalProgressRecord = {
        ...newerDirtyLocal,
        dirty: false,
      };

      expect(resolveInitialProgress(remote, newerDirtyLocal)).toEqual({
        chapterIndex: 8,
        scrollRatio: 0.75,
        source: 'local',
        shouldSyncToRemote: true,
      });

      expect(resolveInitialProgress(remote, newerCleanLocal)).toEqual({
        chapterIndex: 8,
        scrollRatio: 0.75,
        source: 'local',
        shouldSyncToRemote: false,
      });

      expect(resolveInitialProgress(null, newerDirtyLocal)).toEqual({
        chapterIndex: 8,
        scrollRatio: 0.75,
        source: 'local',
        shouldSyncToRemote: true,
      });
    });
  });

  describe('dual-write, debounce, immediate flush, and dirty recovery', () => {
    it('writes local immediately as dirty, debounces remote sync by 900ms, and clears dirty on success', async () => {
      const storage = createMemoryStorage();
      let nowMs = Date.parse('2026-06-01T12:00:00.000Z');
      const pushRemote = vi.fn(async (_bookId: string, input: { chapterIndex: number; scrollRatio: number }) => ({
        ...input,
        updatedAt: new Date(nowMs).toISOString(),
      }));

      const sync = createProgressSync({
        storage,
        pushRemote,
        debounceMs: 900,
        now: () => nowMs,
      });

      await sync.recordProgress('book-1', { chapterIndex: 2, scrollRatio: 0.25 });
      nowMs += 200;
      await sync.recordProgress('book-1', { chapterIndex: 2, scrollRatio: 0.55 });

      // Local storage is already updated and marked dirty before debounce fires
      const storedBefore = JSON.parse(
        storage.data.get(`${LOCAL_PROGRESS_KEY_PREFIX}book-1`) ?? 'null',
      ) as LocalProgressRecord;
      expect(storedBefore.chapterIndex).toBe(2);
      expect(storedBefore.scrollRatio).toBe(0.55);
      expect(storedBefore.dirty).toBe(true);
      expect(pushRemote).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(899);
      expect(pushRemote).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(pushRemote).toHaveBeenCalledTimes(1);
      expect(pushRemote).toHaveBeenCalledWith('book-1', {
        chapterIndex: 2,
        scrollRatio: 0.55,
      });

      const storedAfter = await sync.loadLocalProgress('book-1');
      expect(storedAfter?.dirty).toBe(false);
    });

    it('flushes immediately on chapter change and cancels pending debounce', async () => {
      const storage = createMemoryStorage();
      const pushRemote = vi.fn(async (_bookId: string, input: { chapterIndex: number; scrollRatio: number }) => ({
        ...input,
        updatedAt: '2026-06-01T12:00:00.000Z',
      }));

      const sync = createProgressSync({ storage, pushRemote, debounceMs: 900 });

      await sync.recordProgress('book-2', { chapterIndex: 1, scrollRatio: 0.8 });
      await sync.recordProgress('book-2', { chapterIndex: 2, scrollRatio: 0 }, { immediate: true });

      expect(pushRemote).toHaveBeenCalledTimes(1);
      expect(pushRemote).toHaveBeenCalledWith('book-2', { chapterIndex: 2, scrollRatio: 0 });

      // Advancing past original debounce timer must not trigger duplicate push
      await vi.advanceTimersByTimeAsync(1500);
      expect(pushRemote).toHaveBeenCalledTimes(1);
    });

    it('keeps dirty=true when offline and successfully flushes once network recovers', async () => {
      const storage = createMemoryStorage();
      const pushRemote = vi
        .fn()
        .mockRejectedValueOnce(new Error('Network offline'))
        .mockResolvedValueOnce({
          chapterIndex: 4,
          scrollRatio: 0.4,
          updatedAt: '2026-06-01T12:05:00.000Z',
        });

      const sync = createProgressSync({ storage, pushRemote, debounceMs: 900 });

      await sync.recordProgress('book-3', { chapterIndex: 4, scrollRatio: 0.4 }, { immediate: true });
      const failedState = await sync.loadLocalProgress('book-3');
      expect(failedState?.dirty).toBe(true);

      const flushed = await sync.flushPendingProgress('book-3');
      expect(flushed).toBe(true);
      expect(pushRemote).toHaveBeenCalledTimes(2);

      const recovered = await sync.loadLocalProgress('book-3');
      expect(recovered?.dirty).toBe(false);
    });

    it('does not clear dirty flag if a newer local write arrives while remote push is in flight', async () => {
      const storage = createMemoryStorage();
      let resolveFirst!: (val: ReadingProgress) => void;
      let markFirstStarted!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        markFirstStarted = resolve;
      });
      const firstCall = new Promise<ReadingProgress>((resolve) => {
        resolveFirst = resolve;
      });
      const pushRemote = vi
        .fn()
        .mockImplementationOnce(() => {
          markFirstStarted();
          return firstCall;
        })
        .mockResolvedValueOnce({
          chapterIndex: 3,
          scrollRatio: 0.9,
          updatedAt: '2026-06-01T12:01:00.000Z',
        });

      const sync = createProgressSync({ storage, pushRemote, debounceMs: 900 });

      const firstFlushPromise = sync.recordProgress(
        'book-4',
        { chapterIndex: 3, scrollRatio: 0.2 },
        { immediate: true },
      );

      // Wait until first immediate push has actually started in-flight
      await firstStarted;
      expect(pushRemote).toHaveBeenCalledTimes(1);

      // User scrolls further while first network request is still in flight
      await sync.recordProgress('book-4', { chapterIndex: 3, scrollRatio: 0.9 });

      resolveFirst({
        chapterIndex: 3,
        scrollRatio: 0.2,
        updatedAt: '2026-06-01T12:00:00.000Z',
      });
      await firstFlushPromise;

      const current = await sync.loadLocalProgress('book-4');
      expect(current?.scrollRatio).toBe(0.9);
      expect(current?.dirty).toBe(true);

      await sync.flushPendingProgress('book-4');
      expect((await sync.loadLocalProgress('book-4'))?.dirty).toBe(false);
    });
  });
});

it('persists the same source passage through offline restart and server sync', async () => {
  const storage = createMemoryStorage();
  const position = { chapterIndex: 3, scrollRatio: 0.63, paragraphIndex: 29, paragraphOffset: 12 };
  const remote = { ...position, updatedAt: '2026-06-01T12:00:00.000Z' };
  const pushRemote = vi.fn(async () => remote);
  const first = createProgressSync({ storage, pushRemote });
  await first.recordProgress('book', position, { immediate: true });
  expect(pushRemote).toHaveBeenCalledWith('book', position);
  const local = await createProgressSync({ storage }).loadLocalProgress('book');
  expect(resolveInitialProgress(null, local)).toMatchObject(position);
  expect(resolveInitialProgress(remote, null)).toMatchObject(position);
  const invalid = resolveInitialProgress({ ...remote, paragraphOffset: -1 }, null);
  expect(invalid.paragraphIndex).toBeUndefined();
  expect(invalid.scrollRatio).toBe(0.63);
});
