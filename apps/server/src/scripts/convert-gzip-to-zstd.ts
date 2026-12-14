import { and, eq, ne, sql } from 'drizzle-orm';
import { parseArgs, promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { bookBlobCleanup, books, type BookRow } from '../db/schema.js';
import { enqueueBlobCleanup } from '../storage/blob-cleanup.js';
import {
  loadGzipForConversion, planBookBlobs, verifyBookBlobs, writeBookBlobs,
} from '../storage/book-store.js';
import { forBooks, isMain, positiveInt, revisionMatches, runScript } from './book-maintenance.js';

export function conversionOptions(args: string[]) {
  const { values } = parseArgs({ args, options: {
    'dry-run': { type: 'boolean' },
    verify: { type: 'boolean' },
    limit: { type: 'string' },
    concurrency: { type: 'string' },
  } });
  if (values['dry-run'] && values.verify) throw new Error('Choose either --dry-run or --verify');
  return {
    dryRun: values['dry-run'], verify: values.verify,
    limit: values.limit === undefined ? undefined : positiveInt(values.limit),
    concurrency: positiveInt(values.concurrency ?? '4', 32),
  };
}

const inflateGzip = promisify(gunzip);
const remote = eq(books.storageDriver, 's3');
// The retired codec may no longer be part of the application's writable enum.
const legacy = and(remote, sql`${books.storageEncoding} = 'gzip'`)!;

async function convertOne(book: BookRow, dryRun: boolean) {
  const original = await loadGzipForConversion(book, inflateGzip);
  if (dryRun) return;
  const db = getDb();
  const plan = planBookBlobs(book.userId, book.id, 's3');
  const pendingId = await enqueueBlobCleanup(db, { ...plan, userId: book.userId, id: book.id });
  const archived = await writeBookBlobs({
    ...original, userId: book.userId, bookId: book.id, driver: 's3', revision: plan.revision,
  });
  await verifyBookBlobs({ ...book, ...archived }, true, original.chapters);
  await db.transaction(async (tx) => {
    const [lease] = await tx.delete(bookBlobCleanup).where(eq(bookBlobCleanup.id, pendingId))
      .returning({ id: bookBlobCleanup.id });
    if (!lease) throw new Error('Staged upload expired');
    const [updated] = await tx.update(books).set(archived).where(and(
      legacy, revisionMatches(book), eq(books.storedSizeBytes, book.storedSizeBytes),
    )).returning({ id: books.id });
    if (!updated) throw new Error('Book changed during conversion');
    // In-flight readers may still hold the old pointer. Leave the original intact for an hour.
    await enqueueBlobCleanup(tx, book);
  });
  return archived.storedSizeBytes;
}

export async function convertGzipToZstd(args: string[]) {
  const options = conversionOptions(args);
  if (options.verify) {
    const [remaining] = await getDb().select({ id: books.id }).from(books)
      .where(and(remote, ne(books.storageEncoding, 'zstd'))).limit(1);
    if (remaining) throw new Error('Unconverted S3 books remain');
    const verified = await forBooks(remote, options, async (book) => {
      if (book.storageEncoding !== 'zstd' || !book.fileRelPath.endsWith('/book.txt.zst')) {
        throw new Error('Unexpected S3 encoding');
      }
      await verifyBookBlobs(book, true);
    });
    console.log({ verified, remainingNonZstd: 0 });
    return verified;
  }
  if (!options.dryRun && config.BOOK_STORAGE_DRIVER !== 's3') {
    throw new Error('Enable S3 storage before converting books');
  }
  let gzipBytes = 0;
  let zstdBytes = 0;
  const processed = await forBooks(legacy, options, async (book) => {
    const size = await convertOne(book, Boolean(options.dryRun));
    gzipBytes += book.storedSizeBytes;
    zstdBytes += size ?? 0;
  });
  console.log(options.dryRun ? { wouldConvert: processed, gzipBytes }
    : { converted: processed, gzipBytes, zstdBytes, savedBytes: gzipBytes - zstdBytes });
  return processed;
}

if (isMain(import.meta.url)) runScript(() => convertGzipToZstd(process.argv.slice(2)));
