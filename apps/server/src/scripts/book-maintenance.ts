import { and, asc, gt, type SQL } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { getDb, pool } from '../db/index.js';
import { books, type BookRow } from '../db/schema.js';
import { ensureLocalBookFile, readBookChapters } from '../storage/book-store.js';

export function isMain(url: string): boolean {
  return Boolean(process.argv[1] && pathToFileURL(process.argv[1]).href === url);
}

export function runScript(task: () => Promise<unknown>): void {
  void task().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : 'Book maintenance failed');
    process.exitCode = 1;
  }).finally(() => pool.end());
}

export function positiveInt(value: string, max = Number.MAX_SAFE_INTEGER): number {
  if (!/^[1-9]\d*$/.test(value) || Number(value) > max) throw new Error('Invalid positive integer option');
  return Number(value);
}

export { revisionMatches } from '../storage/book-revision.js';

export async function loadLocal(book: BookRow) {
  if (book.storageDriver !== 'local') throw new Error('Expected local book');
  const utf8Buffer = await readFile(await ensureLocalBookFile(book));
  if (utf8Buffer.length !== book.fileSizeBytes ||
      createHash('sha256').update(utf8Buffer).digest('hex') !== book.contentSha256) {
    throw new Error('Local size or SHA-256 mismatch');
  }
  const chapters = await readBookChapters(book);
  if (!chapters.length || chapters.length !== book.chapterCount ||
      chapters.some((ch, i) => ch.chapterIndex !== i || ch.byteOffset < 0 || ch.byteLength < 0 ||
        ch.byteOffset + ch.byteLength > utf8Buffer.length)) {
    throw new Error('Invalid chapter index');
  }
  return { utf8Buffer, chapters };
}

// Use keyset pages. OFFSET would skip books as successful migrations leave the result set.
export async function forBooks(
  filter: SQL,
  options: { concurrency: number; limit?: number },
  processBook: (book: BookRow) => Promise<void>,
  onPage?: (page: BookRow[]) => void,
) {
  let cursor: string | undefined;
  let processed = 0;
  let failed = 0;
  const max = options.limit ?? Infinity;
  while (processed < max) {
    const page: BookRow[] = await getDb().select().from(books)
      .where(and(filter, cursor ? gt(books.id, cursor) : undefined))
      .orderBy(asc(books.id)).limit(Math.min(max - processed, 100));
    if (!page.length) break;
    cursor = page[page.length - 1]!.id;
    onPage?.(page);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(page.length, options.concurrency) }, async () => {
      while (next < page.length) {
        const book = page[next++]!;
        try {
          await processBook(book);
        } catch (err) {
          failed++;
          // SDK/DB messages can include object URLs or connection details.
          console.error('Failed book', book.id, err instanceof Error ? err.name : 'Unknown error');
        }
      }
    }));
    processed += page.length;
    console.log({ processed, failed });
  }
  if (failed) throw new Error(`${failed} of ${processed} books failed, rerun after resolving errors`);
  return processed;
}
