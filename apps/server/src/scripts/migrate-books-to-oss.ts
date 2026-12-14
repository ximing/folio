import { and, eq, exists, gt, sql } from 'drizzle-orm';
import { createHash, type Hash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { bookBlobCleanup, bookChapters, books, type BookRow } from '../db/schema.js';
import { enqueueBlobCleanup } from '../storage/blob-cleanup.js';
import {
  deleteBookBlobs,
  planBookBlobs,
  verifyBookBlobs,
  writeBookBlobs,
} from '../storage/book-store.js';
import { forBooks, isMain, loadLocal, positiveInt, revisionMatches, runScript } from './book-maintenance.js';

// Retain local originals until an explicit, verified cleanup. Durable even across process restarts.
const retainedUntil = new Date('9999-01-01T00:00:00.000Z');

export function migrationOptions(args: string[]) {
  const { values } = parseArgs({ args, options: {
    'dry-run': { type: 'boolean' },
    'delete-local': { type: 'boolean' },
    'cleanup-local': { type: 'boolean' },
    'truncate-pg-chapters': { type: 'boolean' },
    verify: { type: 'boolean' },
    limit: { type: 'string' },
    concurrency: { type: 'string' },
  } });
  const {
    'dry-run': dryRun, 'delete-local': deleteLocal, 'cleanup-local': cleanupLocal,
    'truncate-pg-chapters': truncate, verify,
  } = values;
  if ([dryRun, verify, cleanupLocal].filter(Boolean).length > 1 ||
      ((dryRun || verify || cleanupLocal) && (deleteLocal || truncate)) ||
      (truncate && values.limit !== undefined)) {
    throw new Error('Incompatible migration options');
  }
  return {
    dryRun, verify, deleteLocal, cleanupLocal, truncate,
    limit: values.limit === undefined ? undefined : positiveInt(values.limit),
    concurrency: positiveInt(values.concurrency ?? '4', 32),
  };
}

const retainedLocal = and(
  eq(bookBlobCleanup.storageDriver, 'local'),
  eq(bookBlobCleanup.runAfter, retainedUntil),
);

async function removeOriginal(book: BookRow) {
  const db = getDb();
  const retained = await db.select().from(bookBlobCleanup).where(and(
    retainedLocal, eq(bookBlobCleanup.bookId, book.id), eq(bookBlobCleanup.userId, book.userId),
  ));
  for (const row of retained) {
    const [current] = await db.select({ id: books.id }).from(books).where(revisionMatches(book));
    if (!current) throw new Error('Book changed during cleanup');
    await deleteBookBlobs({
      id: row.bookId, userId: row.userId, storageDriver: row.storageDriver, fileRelPath: row.fileRelPath,
    });
    await db.delete(bookBlobCleanup).where(eq(bookBlobCleanup.id, row.id));
  }
}

async function migrateOne(book: BookRow, options: ReturnType<typeof migrationOptions>) {
  const { utf8Buffer, chapters } = await loadLocal(book);
  if (options.dryRun) return;
  const db = getDb();
  const plan = planBookBlobs(book.userId, book.id, 's3');
  const pendingId = await enqueueBlobCleanup(db, { id: book.id, userId: book.userId, ...plan });
  const blobs = await writeBookBlobs({
    userId: book.userId, bookId: book.id, driver: 's3', revision: plan.revision, utf8Buffer, chapters,
  });
  const archived = { ...book, ...blobs };
  await verifyBookBlobs(archived, true, chapters);
  await db.transaction(async (tx) => {
    const [pending] = await tx.delete(bookBlobCleanup).where(eq(bookBlobCleanup.id, pendingId))
      .returning({ id: bookBlobCleanup.id });
    if (!pending) throw new Error('Staged upload expired');
    const [updated] = await tx.update(books).set(blobs).where(revisionMatches(book))
      .returning({ id: books.id });
    if (!updated) throw new Error('Book changed during migration');
    await tx.delete(bookChapters).where(eq(bookChapters.bookId, book.id));
    await tx.insert(bookBlobCleanup).values({
      userId: book.userId, bookId: book.id, storageDriver: 'local',
      fileRelPath: book.fileRelPath, runAfter: retainedUntil,
    });
  });
  if (options.deleteLocal) await removeOriginal(archived);
}

// Verify outside the lock. Reject a changed snapshot rather than blocking writers on OSS reads.
function hashPage(hash: Hash, page: BookRow[]) {
  for (const b of page) hash.update(JSON.stringify([
    b.id, b.userId, b.fileRelPath, b.contentSha256, b.storageDriver, b.storageEncoding,
    b.storedSizeBytes, b.fileSizeBytes, b.chapterCount,
  ]));
}

async function verifyAll(options: ReturnType<typeof migrationOptions>) {
  const snapshot = createHash('sha256');
  const verified = await forBooks(eq(books.storageDriver, 's3'), options,
    (book) => verifyBookBlobs(book, true), (page) => hashPage(snapshot, page));
  console.log({ verified });
  if (!options.truncate) return verified;
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    await tx.execute(sql`LOCK TABLE books IN SHARE MODE`);
    const current = createHash('sha256');
    let cursor: string | undefined;
    for (;;) {
      const page: BookRow[] = await tx.select().from(books)
        .where(cursor ? gt(books.id, cursor) : undefined).orderBy(books.id).limit(500);
      if (!page.length) break;
      if (page.some((book) => book.storageDriver !== 's3')) throw new Error('Unmigrated books remain');
      hashPage(current, page);
      cursor = page[page.length - 1]!.id;
    }
    if (!snapshot.digest().equals(current.digest())) throw new Error('Books changed during verification');
    console.log({ verified, remainingLocal: 0, action: 'TRUNCATE book_chapters' });
    await tx.execute(sql`TRUNCATE TABLE book_chapters`);
  });
  return verified;
}

export async function migrateBooks(args: string[]) {
  const options = migrationOptions(args);
  if (options.verify) return verifyAll(options);
  if (!options.dryRun && config.BOOK_STORAGE_DRIVER !== 's3') {
    throw new Error('Enable S3 storage before migrating or cleaning originals');
  }
  if (options.cleanupLocal) {
    const pending = getDb().select({ id: bookBlobCleanup.id }).from(bookBlobCleanup).where(and(
      retainedLocal, eq(bookBlobCleanup.bookId, books.id), eq(bookBlobCleanup.userId, books.userId),
    ));
    return forBooks(and(eq(books.storageDriver, 's3'), exists(pending))!, options, async (book) => {
      await verifyBookBlobs(book, true);
      await removeOriginal(book);
    });
  }
  const processed = await forBooks(eq(books.storageDriver, 'local'), options,
    (book) => migrateOne(book, options));
  console.log({ [options.dryRun ? 'wouldMigrate' : 'migrated']: processed });
  if (options.truncate) await verifyAll(options);
  return processed;
}

if (isMain(import.meta.url)) runScript(() => migrateBooks(process.argv.slice(2)));
