import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, lte } from 'drizzle-orm';
import { getDb, type Database } from '../db/index.js';
import { bookBlobCleanup as queue, bookTranslationPreferences as preferences, books, type BookRow } from '../db/schema.js';
import { removeTranslationArchive, translationIndex } from './translation-archive.js';
import { deleteBookBlobs } from './book-store.js';

type Version = Pick<BookRow, 'id' | 'userId' | 'fileRelPath' | 'storageDriver'>;

// Schedule inside the pointer-switch transaction. A pending upload can also
// reserve its key here before writing so a crash only leaves a temporary orphan.
export async function enqueueBlobCleanup(
  tx: Pick<Database, 'insert'>, book: Version, delayMs = 3600_000,
): Promise<string> {
  const [job] = await tx.insert(queue).values({
    userId: book.userId, bookId: book.id, storageDriver: book.storageDriver,
    fileRelPath: book.fileRelPath, runAfter: new Date(Date.now() + delayMs),
  }).returning({ id: queue.id });
  return job!.id;
}

// Take the book lock before reading a preference so first-time creation cannot
// race the cascading DELETE. The queue survives the deleted preference row.
export async function enqueueTranslationCleanup(
  tx: Pick<Database, 'insert' | 'select'>, userId: string, bookId: string,
): Promise<string | undefined> {
  await tx.select({ id: books.id }).from(books)
    .where(and(eq(books.id, bookId), eq(books.userId, userId))).for('update');
  const [row] = await tx.select().from(preferences)
    .where(and(eq(preferences.userId, userId), eq(preferences.bookId, bookId))).for('update');
  if (!row) return;
  const driver = row.storageDriver;
  if (driver !== 'local' && driver !== 's3') throw new Error('Unexpected translation storage driver');
  return enqueueBlobCleanup(tx, {
    userId, id: bookId, storageDriver: driver,
    fileRelPath: translationIndex({ ...row, storageDriver: driver }),
  }, 0);
}

export async function scheduleRetainedCleanup(tx: Pick<Database, 'update'>, bookId: string) {
  await tx.update(queue).set({ runAfter: new Date() }).where(and(
    eq(queue.bookId, bookId), eq(queue.storageDriver, 'local'),
    gt(queue.runAfter, new Date('9900-01-01T00:00:00Z')),
  ));
}

export async function runBlobCleanup(id?: string): Promise<void> {
  const db = getDb();
  const now = new Date();
  const jobs = await db.select({ id: queue.id }).from(queue)
    .where(and(lte(queue.runAfter, now), id ? eq(queue.id, id) : undefined))
    .orderBy(asc(queue.runAfter)).limit(100);
  for (const job of jobs) {
    // Publication consumes the same row with DELETE RETURNING. Hold its
    // lock through cleanup so an expired upload cannot be published.
    await db.transaction(async (tx) => {
      const [leased] = await tx.select().from(queue)
        .where(and(eq(queue.id, job.id), lte(queue.runAfter, now)))
        .for('update', { skipLocked: true });
      if (!leased) return;
      const [current] = await tx.select({ path: books.fileRelPath }).from(books)
        .where(eq(books.id, leased.bookId));
      if (current?.path !== leased.fileRelPath) {
        try {
          if (leased.fileRelPath.includes('/translations/')) {
            const archive = { ...leased, cacheVersion: leased.fileRelPath.split('/')[4]! };
            if (translationIndex(archive) !== leased.fileRelPath) throw new Error('Invalid archive path');
            const [active] = await tx.select({ id: preferences.bookId }).from(preferences)
              .where(and(eq(preferences.bookId, leased.bookId), eq(preferences.cacheVersion, archive.cacheVersion)));
            if (!active && !(await removeTranslationArchive(archive))) return;
          } else {
            await deleteBookBlobs({ ...leased, id: leased.bookId });
          }
        } catch {
          await tx.update(queue).set({ id: randomUUID(), runAfter: new Date(Date.now() + 300_000) })
            .where(eq(queue.id, job.id));
          console.warn('Book blob cleanup deferred', job.id);
          return;
        }
      }
      await tx.delete(queue).where(eq(queue.id, job.id));
    });
  }
}
