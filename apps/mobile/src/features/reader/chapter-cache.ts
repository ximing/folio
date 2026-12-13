import type { ChapterDetail, InBookSearchMatch, InBookSearchResponse } from '@folio/dto';
import { client } from '../../lib/api';
import {
  decodeChapterSlice,
  readOfflineBookBytes,
  readOfflineChapterDetail,
  readOfflineChapters,
  sanitizeBookId,
} from '../../lib/offline-storage';

export const DEFAULT_CHAPTER_MEMORY_LIMIT = 24;
const CHAPTER_CACHE_DIR = 'folio-chapter-cache';

export interface ChapterDiskCacheAdapter {
  read(bookId: string, chapterIndex: number): Promise<ChapterDetail | null>;
  write(bookId: string, chapter: ChapterDetail): Promise<void>;
  removeBook(bookId: string): Promise<void>;
}

export interface ChapterCacheDeps {
  maxEntries?: number;
  readOfflineChapter?: (bookId: string, chapterIndex: number) => Promise<ChapterDetail | null>;
  fetchOnlineChapter?: (bookId: string, chapterIndex: number) => Promise<ChapterDetail>;
  diskCache?: ChapterDiskCacheAdapter;
}

export interface ChapterCache {
  peek(bookId: string, chapterIndex: number): ChapterDetail | null;
  getChapter(bookId: string, chapterIndex: number): Promise<ChapterDetail>;
  prefetchNeighbors(bookId: string, currentIndex: number, totalChapters: number): void;
  clearMemory(): void;
  invalidateBook(bookId: string): Promise<void>;
  getMemorySize(): number;
}

function cacheKey(bookId: string, chapterIndex: number): string {
  return `${bookId}:${chapterIndex}`;
}

function joinUri(base: string, ...parts: string[]): string {
  let out = base.replace(/\/+$/, '');
  for (const part of parts) {
    const cleaned = part.replace(/^\/+|\/+$/g, '');
    if (cleaned) out = `${out}/${cleaned}`;
  }
  return out;
}

function isChapterDetail(value: unknown): value is ChapterDetail {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.bookId === 'string' &&
    typeof r.index === 'number' &&
    typeof r.title === 'string' &&
    typeof r.content === 'string'
  );
}

function createExpoChapterDiskCache(): ChapterDiskCacheAdapter {
  let fsPromise: Promise<typeof import('expo-file-system')> | null = null;
  const getFs = () => {
    if (!fsPromise) {
      fsPromise = import('expo-file-system');
    }
    return fsPromise;
  };

  return {
    async read(bookId: string, chapterIndex: number): Promise<ChapterDetail | null> {
      try {
        const { File, Paths } = await getFs();
        const uri = joinUri(
          Paths.cache.uri,
          CHAPTER_CACHE_DIR,
          sanitizeBookId(bookId),
          `${chapterIndex}.json`,
        );
        const file = new File(uri);
        if (!file.exists) return null;
        const parsed: unknown = JSON.parse(await file.text());
        return isChapterDetail(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },

    async write(bookId: string, chapter: ChapterDetail): Promise<void> {
      try {
        const { Directory, File, Paths } = await getFs();
        const dirUri = joinUri(Paths.cache.uri, CHAPTER_CACHE_DIR, sanitizeBookId(bookId));
        const dir = new Directory(dirUri);
        if (!dir.exists) {
          dir.create({ intermediates: true, idempotent: true });
        }
        const file = new File(joinUri(dirUri, `${chapter.index}.json`));
        file.write(JSON.stringify(chapter));
      } catch {
        // Single-chapter disk cache is best-effort.
      }
    },

    async removeBook(bookId: string): Promise<void> {
      try {
        const { Directory, Paths } = await getFs();
        const dirUri = joinUri(Paths.cache.uri, CHAPTER_CACHE_DIR, sanitizeBookId(bookId));
        const dir = new Directory(dirUri);
        if (dir.exists) {
          dir.delete();
        }
      } catch {
        // Ignore cleanup failures.
      }
    },
  };
}

export function createChapterCache(deps: ChapterCacheDeps = {}): ChapterCache {
  const maxEntries = Math.max(1, deps.maxEntries ?? DEFAULT_CHAPTER_MEMORY_LIMIT);
  const readOffline = deps.readOfflineChapter ?? readOfflineChapterDetail;
  const fetchOnline =
    deps.fetchOnlineChapter ?? ((bookId, index) => client.getChapter(bookId, index));
  const diskCache = deps.diskCache ?? createExpoChapterDiskCache();

  const memory = new Map<string, ChapterDetail>();
  const inFlight = new Map<string, Promise<ChapterDetail>>();

  const touchMemory = (key: string, detail: ChapterDetail) => {
    if (memory.has(key)) {
      memory.delete(key);
    }
    memory.set(key, detail);
    while (memory.size > maxEntries) {
      const oldestKey = memory.keys().next().value;
      if (oldestKey === undefined) break;
      memory.delete(oldestKey);
    }
  };

  const peek = (bookId: string, chapterIndex: number): ChapterDetail | null => {
    const key = cacheKey(bookId, chapterIndex);
    const hit = memory.get(key);
    if (!hit) return null;
    touchMemory(key, hit);
    return hit;
  };

  const getChapter = (bookId: string, chapterIndex: number): Promise<ChapterDetail> => {
    const memHit = peek(bookId, chapterIndex);
    if (memHit) {
      return Promise.resolve(memHit);
    }

    const key = cacheKey(bookId, chapterIndex);
    const pending = inFlight.get(key);
    if (pending) {
      return pending;
    }

    const task = (async () => {
      // Tier 2: full-book offline TXT slice
      try {
        const offline = await readOffline(bookId, chapterIndex);
        if (offline) {
          touchMemory(key, offline);
          return offline;
        }
      } catch {
        // Fall through to single-chapter disk cache.
      }

      // Tier 3: single-chapter disk cache
      try {
        const cached = await diskCache.read(bookId, chapterIndex);
        if (cached) {
          touchMemory(key, cached);
          return cached;
        }
      } catch {
        // Fall through to online fetch.
      }

      // Tier 4: online API
      const remote = await fetchOnline(bookId, chapterIndex);
      touchMemory(key, remote);
      void diskCache.write(bookId, remote).catch(() => undefined);
      return remote;
    })();

    inFlight.set(key, task);
    void task
      .finally(() => {
        if (inFlight.get(key) === task) {
          inFlight.delete(key);
        }
      })
      .catch(() => undefined);

    return task;
  };

  const prefetchNeighbors = (
    bookId: string,
    currentIndex: number,
    totalChapters: number,
  ): void => {
    const candidates = [currentIndex + 1, currentIndex + 2, currentIndex - 1];
    for (const idx of candidates) {
      if (idx < 0) continue;
      if (totalChapters > 0 && idx >= totalChapters) continue;
      const key = cacheKey(bookId, idx);
      if (memory.has(key) || inFlight.has(key)) continue;
      void getChapter(bookId, idx).catch(() => undefined);
    }
  };

  const clearMemory = (): void => {
    memory.clear();
  };

  const invalidateBook = async (bookId: string): Promise<void> => {
    const prefix = `${bookId}:`;
    for (const key of [...memory.keys()]) {
      if (key.startsWith(prefix)) {
        memory.delete(key);
      }
    }
    await diskCache.removeBook(bookId);
  };

  return {
    peek,
    getChapter,
    prefetchNeighbors,
    clearMemory,
    invalidateBook,
    getMemorySize: () => memory.size,
  };
}

export const chapterCache = createChapterCache();

function buildSnippet(content: string, matchIndex: number, queryLength: number): string {
  const cleaned = content.replace(/\r?\n+/g, ' ');
  const radius = 36;
  const start = Math.max(0, matchIndex - radius);
  const end = Math.min(cleaned.length, matchIndex + queryLength + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < cleaned.length ? '…' : '';
  return `${prefix}${cleaned.slice(start, end).trim()}${suffix}`;
}

export async function searchOfflineBook(
  bookId: string,
  query: string,
  limit = 50,
): Promise<InBookSearchResponse | null> {
  const trimmed = query.trim();
  if (!trimmed) {
    return {
      bookId,
      query: '',
      totalMatches: 0,
      truncated: false,
      matches: [],
    };
  }

  const [toc, bytes] = await Promise.all([
    readOfflineChapters(bookId),
    readOfflineBookBytes(bookId),
  ]);
  if (!toc || !bytes) return null;

  const lowerQuery = trimmed.toLowerCase();
  const qLen = lowerQuery.length;
  const maxItems = Math.max(1, Math.min(200, limit));
  const matches: InBookSearchMatch[] = [];
  let totalMatches = 0;
  let truncated = false;

  for (const chapter of toc.chapters) {
    const content = decodeChapterSlice(bytes, chapter);
    const normalized = content.replace(/\r?\n+/g, ' ');
    const lowerContent = normalized.toLowerCase();

    const firstPos = lowerContent.indexOf(lowerQuery);
    if (firstPos === -1) continue;

    let count = 0;
    let cursor = firstPos;
    while (cursor !== -1) {
      count += 1;
      cursor = lowerContent.indexOf(lowerQuery, cursor + qLen);
    }
    totalMatches += count;

    if (matches.length < maxItems) {
      matches.push({
        chapterIndex: chapter.index,
        chapterTitle: chapter.title,
        snippet: buildSnippet(normalized, firstPos, qLen),
        matchCount: count,
      });
    } else {
      truncated = true;
    }
  }

  return {
    bookId,
    query: trimmed,
    totalMatches,
    truncated,
    matches,
  };
}
