import { eq, ne } from 'drizzle-orm';
import { parseArgs } from 'node:util';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { bookChapters, books } from '../db/schema.js';
import { forBooks, isMain, loadLocal, revisionMatches, runScript } from './book-maintenance.js';

// Offline rollback only. Stop server and worker before restoring the pre-archive reader.
export async function restorePgChapters(args: string[]) {
  const { values } = parseArgs({ args, options: { 'dry-run': { type: 'boolean' } } });
  const db = getDb();
  const nonlocal = await db.select({ id: books.id }).from(books)
    .where(ne(books.storageDriver, 'local')).limit(1);
  if (config.BOOK_STORAGE_DRIVER !== 'local' || nonlocal.length) {
    throw new Error('Legacy reader rollback requires a fully local library');
  }
  const processed = await forBooks(eq(books.storageDriver, 'local'), { concurrency: 1 }, async (book) => {
    const { chapters } = await loadLocal(book);
    if (values['dry-run']) return;
    await db.transaction(async (tx) => {
      const [current] = await tx.select({ id: books.id }).from(books)
        .where(revisionMatches(book)).for('update');
      if (!current) throw new Error('Book changed during restore');
      await tx.delete(bookChapters).where(eq(bookChapters.bookId, book.id));
      for (let i = 0; i < chapters.length; i += 1000) {
        await tx.insert(bookChapters).values(chapters.slice(i, i + 1000).map((ch) => ({
          bookId: book.id, chapterIndex: ch.chapterIndex, title: ch.title, wordCount: ch.wordCount,
          byteOffset: ch.byteOffset, byteLength: ch.byteLength,
        })));
      }
    });
  });
  console.log({ [values['dry-run'] ? 'wouldRestore' : 'restored']: processed });
  return processed;
}

if (isMain(import.meta.url)) runScript(() => restorePgChapters(process.argv.slice(2)));
