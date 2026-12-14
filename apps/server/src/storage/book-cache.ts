import { readdir, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { resolveSafeBookPath } from './local-books.js';

const busy = new Map<string, number>();

export async function withCachePin<T>(dir: string, work: () => Promise<T>): Promise<T> {
  busy.set(dir, (busy.get(dir) ?? 0) + 1);
  try {
    return await work();
  } finally {
    const remaining = busy.get(dir)! - 1;
    if (remaining) busy.set(dir, remaining);
    else busy.delete(dir);
  }
}

export function touchCache(file: string): void {
  const now = new Date();
  // Writing an existing file's timestamps doesn't update its directory's mtime.
  for (const target of [file, path.dirname(file)]) {
    void utimes(target, now, now).catch(() => undefined);
  }
}

async function directories(parent: string): Promise<string[]> {
  const entries = await readdir(parent, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(parent, entry.name));
}

// Only the cache contains these three levels: user / book / immutable revision.
export async function evictBookCache(limit = config.BOOK_CACHE_MAX_GB * 1024 ** 3): Promise<void> {
  const entries: { dir: string; bytes: number; mtimeMs: number }[] = [];
  let total = 0;
  for (const user of await directories(resolveSafeBookPath('book-cache'))) {
    for (const book of await directories(user)) {
      for (const dir of await directories(book)) {
        const [revision, body, index] = await Promise.all(
          [dir, path.join(dir, 'book.txt'), path.join(dir, 'chapters.json')].map((target) =>
            stat(target).catch((err: NodeJS.ErrnoException) => {
              if (err.code !== 'ENOENT') throw err;
              return undefined;
            }),
          ),
        );
        if (!revision) continue;
        const bytes = (body?.size ?? 0) + (index?.size ?? 0);
        entries.push({ dir, bytes, mtimeMs: revision.mtimeMs });
        total += bytes;
      }
    }
  }
  if (total <= limit) return;
  for (const entry of entries.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= limit * 0.85) break;
    const current = await stat(entry.dir).catch(() => undefined);
    if (!current || current.mtimeMs !== entry.mtimeMs || busy.has(entry.dir)) continue;
    await rm(entry.dir, { force: true, recursive: true });
    total -= entry.bytes;
  }
}

// Coalesce bursts of chapter/body misses. A write during a scan requests another pass.
let scheduled = false;
let dirty = false;
export function scheduleEviction(): void {
  dirty = true;
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    dirty = false;
    void evictBookCache()
      .catch(() => console.warn('Book cache eviction failed'))
      .finally(() => {
        scheduled = false;
        if (dirty) scheduleEviction();
      });
  }, 5000).unref();
}
