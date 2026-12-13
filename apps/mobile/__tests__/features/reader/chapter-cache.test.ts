import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/lib/api', () => ({
  client: {
    getChapter: vi.fn(),
  },
  getClient: () => ({
    getChapter: vi.fn(),
  }),
}));

import type { ChapterDetail } from '@folio/dto';
import {
  createChapterCache,
  searchOfflineBook,
  type ChapterDiskCacheAdapter,
} from '../../../src/features/reader/chapter-cache';
import {
  setOfflineFsAdapter,
  type OfflineFsAdapter,
} from '../../../src/lib/offline-storage';

function makeChapter(bookId: string, index: number, totalChapters = 10): ChapterDetail {
  return {
    bookId,
    index,
    title: `第${index + 1}章`,
    content: `正文内容 ${bookId}-${index}`,
    wordCount: 20,
    prevIndex: index > 0 ? index - 1 : null,
    nextIndex: index + 1 < totalChapters ? index + 1 : null,
    totalChapters,
  };
}

function createMemoryDiskCache(): ChapterDiskCacheAdapter & {
  store: Map<string, ChapterDetail>;
  readSpy: ReturnType<typeof vi.fn>;
  writeSpy: ReturnType<typeof vi.fn>;
  removeBookSpy: ReturnType<typeof vi.fn>;
} {
  const store = new Map<string, ChapterDetail>();
  const readSpy = vi.fn(async (bookId: string, idx: number) => store.get(`${bookId}:${idx}`) ?? null);
  const writeSpy = vi.fn(async (bookId: string, chapter: ChapterDetail) => {
    store.set(`${bookId}:${chapter.index}`, chapter);
  });
  const removeBookSpy = vi.fn(async (bookId: string) => {
    const prefix = `${bookId}:`;
    for (const key of [...store.keys()]) {
      if (key.startsWith(prefix)) store.delete(key);
    }
  });
  return {
    store,
    readSpy,
    writeSpy,
    removeBookSpy,
    read: readSpy,
    write: writeSpy,
    removeBook: removeBookSpy,
  };
}

describe('chapter-cache', () => {
  it('follows memory LRU -> offline slice -> disk cache -> online API order and backfills caches', async () => {
    const disk = createMemoryDiskCache();
    const readOfflineChapter = vi.fn(async (_bookId: string, index: number) =>
      index === 1 ? makeChapter('b1', 1) : null,
    );
    const fetchOnlineChapter = vi.fn(async (bookId: string, index: number) =>
      makeChapter(bookId, index),
    );

    // Pre-seed disk cache for chapter 2
    disk.store.set('b1:2', makeChapter('b1', 2));

    const cache = createChapterCache({
      maxEntries: 24,
      readOfflineChapter,
      fetchOnlineChapter,
      diskCache: disk,
    });

    // Chapter 1 hits offline full-book slice
    const ch1 = await cache.getChapter('b1', 1);
    expect(ch1.title).toBe('第2章');
    expect(readOfflineChapter).toHaveBeenCalledTimes(1);
    expect(disk.readSpy).not.toHaveBeenCalled();
    expect(fetchOnlineChapter).not.toHaveBeenCalled();

    // Second read of chapter 1 hits memory LRU directly
    const ch1Again = await cache.getChapter('b1', 1);
    expect(ch1Again).toEqual(ch1);
    expect(readOfflineChapter).toHaveBeenCalledTimes(1);

    // Chapter 2 misses offline, hits single-chapter disk cache
    const ch2 = await cache.getChapter('b1', 2);
    expect(ch2.title).toBe('第3章');
    expect(disk.readSpy).toHaveBeenCalledWith('b1', 2);
    expect(fetchOnlineChapter).not.toHaveBeenCalled();

    // Chapter 3 misses offline & disk, hits online API and backfills disk + memory
    const ch3 = await cache.getChapter('b1', 3);
    expect(ch3.title).toBe('第4章');
    expect(fetchOnlineChapter).toHaveBeenCalledTimes(1);
    expect(disk.writeSpy).toHaveBeenCalledWith('b1', ch3);
    expect(cache.peek('b1', 3)).toEqual(ch3);
  });

  it('evicts least-recently-used chapters beyond maxEntries', async () => {
    const disk = createMemoryDiskCache();
    const fetchOnlineChapter = vi.fn(async (bookId: string, index: number) =>
      makeChapter(bookId, index),
    );
    const cache = createChapterCache({
      maxEntries: 3,
      readOfflineChapter: async () => null,
      fetchOnlineChapter,
      diskCache: disk,
    });

    await cache.getChapter('b1', 0);
    await cache.getChapter('b1', 1);
    await cache.getChapter('b1', 2);
    // Touch chapter 0 so chapter 1 becomes LRU
    expect(cache.peek('b1', 0)?.index).toBe(0);

    await cache.getChapter('b1', 3);
    expect(cache.getMemorySize()).toBe(3);
    expect(cache.peek('b1', 1)).toBeNull();
    expect(cache.peek('b1', 0)?.index).toBe(0);
    expect(cache.peek('b1', 2)?.index).toBe(2);
    expect(cache.peek('b1', 3)?.index).toBe(3);
  });

  it('deduplicates concurrent in-flight fetches for the same chapter', async () => {
    const disk = createMemoryDiskCache();
    let resolveFetch!: (ch: ChapterDetail) => void;
    const pendingFetch = new Promise<ChapterDetail>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchOnlineChapter = vi.fn(() => pendingFetch);

    const cache = createChapterCache({
      readOfflineChapter: async () => null,
      fetchOnlineChapter,
      diskCache: disk,
    });

    const p1 = cache.getChapter('b1', 5);
    const p2 = cache.getChapter('b1', 5);
    const p3 = cache.getChapter('b1', 5);

    resolveFetch(makeChapter('b1', 5));
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toEqual(r2);
    expect(r2).toEqual(r3);
    expect(fetchOnlineChapter).toHaveBeenCalledTimes(1);
  });

  it('silently prefetches N+1, N+2, N-1 within bounds and ignores failures', async () => {
    const disk = createMemoryDiskCache();
    const fetched: number[] = [];
    const fetchOnlineChapter = vi.fn(async (bookId: string, index: number) => {
      fetched.push(index);
      if (index === 3) {
        throw new Error('temporary network blip');
      }
      return makeChapter(bookId, index, 5);
    });

    const cache = createChapterCache({
      readOfflineChapter: async () => null,
      fetchOnlineChapter,
      diskCache: disk,
    });

    // Current chapter 2 of 5 -> expects 3, 4, 1 (3 fails silently, 4 and 1 succeed)
    cache.prefetchNeighbors('b1', 2, 5);
    await new Promise((r) => setTimeout(r, 20));

    expect(fetched).toEqual([3, 4, 1]);
    expect(cache.peek('b1', 4)?.index).toBe(4);
    expect(cache.peek('b1', 1)?.index).toBe(1);
    expect(cache.peek('b1', 3)).toBeNull();

    // At chapter 0 -> skips negative indices and already-cached chapter 1
    fetched.length = 0;
    cache.prefetchNeighbors('b1', 0, 5);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetched).toEqual([2]);

    await cache.invalidateBook('b1');
    expect(cache.getMemorySize()).toBe(0);
    expect(disk.removeBookSpy).toHaveBeenCalledWith('b1');
  });

  describe('searchOfflineBook', () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8');

    beforeEach(() => {
      const files = new Map<string, Uint8Array>();
      const ch0 = '第一章 山雨\n剑气纵横三万里，一剑光寒十九州。';
      const ch1 = '第二章 逢敌\n风平浪静无事发生。';
      const ch2 = '第三章 决战\n青萍剑出鞘，剑影重重，剑意凌霄。';
      const b0 = encoder.encode(ch0);
      const b1 = encoder.encode(ch1);
      const b2 = encoder.encode(ch2);
      const fullTxt = encoder.encode(`${ch0}\n${ch1}\n${ch2}`);

      const base = 'file:///docs/folio-offline/book-off';
      files.set(`${base}/book.txt`, fullTxt);
      files.set(
        `${base}/chapters.json`,
        encoder.encode(
          JSON.stringify({
            bookId: 'book-off',
            total: 3,
            chapters: [
              { index: 0, title: '第一章 山雨', wordCount: 20, byteOffset: 0, byteLength: b0.byteLength },
              {
                index: 1,
                title: '第二章 逢敌',
                wordCount: 15,
                byteOffset: b0.byteLength + 1,
                byteLength: b1.byteLength,
              },
              {
                index: 2,
                title: '第三章 决战',
                wordCount: 25,
                byteOffset: b0.byteLength + 1 + b1.byteLength + 1,
                byteLength: b2.byteLength,
              },
            ],
          }),
        ),
      );
      files.set(
        `${base}/meta.json`,
        encoder.encode(
          JSON.stringify({
            bookId: 'book-off',
            title: '剑影录',
            downloadedAt: '2026-06-01T00:00:00.000Z',
            fileSizeBytes: fullTxt.byteLength,
            chapterCount: 3,
            chaptersPath: `${base}/chapters.json`,
            txtPath: `${base}/book.txt`,
          }),
        ),
      );

      const fs: OfflineFsAdapter = {
        getBaseDir: () => 'file:///docs',
        ensureDir: async () => undefined,
        listDir: async () => [],
        exists: async (uri) => files.has(uri.replace(/\/+$/, '')),
        readText: async (uri) => decoder.decode(files.get(uri.replace(/\/+$/, ''))!),
        readBytes: async (uri) => files.get(uri.replace(/\/+$/, ''))!,
        writeText: async () => undefined,
        downloadFile: async () => ({ sizeBytes: 0 }),
        getFileSize: async () => 0,
        deletePath: async () => undefined,
      };
      setOfflineFsAdapter(fs);
    });

    afterEach(() => {
      setOfflineFsAdapter(null);
    });

    it('searches cached offline chapters locally, counts hits, and enforces limit/truncated', async () => {
      const res = await searchOfflineBook('book-off', '剑', 50);
      expect(res).not.toBeNull();
      expect(res?.matches).toHaveLength(2);
      expect(res?.totalMatches).toBe(5);
      expect(res?.truncated).toBe(false);
      expect(res?.matches[0]?.chapterIndex).toBe(0);
      expect(res?.matches[0]?.matchCount).toBe(2);
      expect(res?.matches[1]?.chapterIndex).toBe(2);
      expect(res?.matches[1]?.matchCount).toBe(3);

      const limited = await searchOfflineBook('book-off', '剑', 1);
      expect(limited?.matches).toHaveLength(1);
      expect(limited?.truncated).toBe(true);

      expect(await searchOfflineBook('uncached-book', '剑', 50)).toBeNull();
    });
  });
});
