import { createHash } from 'node:crypto';
import { extractProseFingerprint, type DownloadedChapter } from '@folio/source-engine';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { countWords, normalizeTxtContent, type ParsedChapter } from '../books/txt-parser.js';
import { getDb } from '../db/index.js';
import {
  bookBlobCleanup, bookChapters, books, readingProgress,
  syncJobChapterFailures as holes, syncJobs,
  type BookRow, type SyncJobChapterFailureRow as Failure, type SyncJobRow,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import { enqueueBlobCleanup } from '../storage/blob-cleanup.js';
import { revisionMatches } from '../storage/book-revision.js';
import { planBookBlobs, readBookBodyForSync, readChaptersForSync, verifyBookBlobs, writeBookBlobs } from '../storage/book-store.js';
import { fetchRepairs } from './repair-fetch.js';

function ambiguous(): never {
  throw new AppError(409, 'REPAIR_UNSAFE', '缺章记录与现有目录无法唯一对应，保留已有版本');
}

function conflict(): never {
  throw new AppError(409, 'BOOK_CHANGED', '书籍或补章任务已变更');
}

function unresolved(book: BookRow) {
  return and(eq(holes.userId, book.userId), eq(holes.bookId, book.id), isNull(holes.resolvedAt));
}

function locate(book: BookRow, rows: Failure[]) {
  const gaps = new Map<number, Failure>();
  for (const row of rows) {
    const i = row.chapterIndex;
    if (i < 0 || i >= book.chapterCount + book.missingChapterCount || !row.chapterTitle.trim()) ambiguous();
    const other = gaps.get(i);
    if (other && (other.chapterTitle !== row.chapterTitle || other.chapterUrl !== row.chapterUrl)) ambiguous();
    // Identical failures from multiple jobs describe a single absolute position.
    if (!other || row.updatedAt > other.updatedAt) gaps.set(i, row);
  }
  if (gaps.size !== book.missingChapterCount) ambiguous();
  return gaps;
}

// Only insert new byte sequences. Existing chapter contents, the header, separators
// and unindexed trailing bytes are copied verbatim, including unusual whitespace.
export function mergeRepairs(
  body: Buffer, old: ParsedChapter[], gaps: Map<number, Failure>, recovered: Map<number, DownloadedChapter>,
) {
  const chunks: Buffer[] = [];
  const chapters: ParsedChapter[] = [];
  const positions: number[] = [];
  let cursor = 0;
  let added = 0;
  let previousEnd = 0;
  for (let absolute = 0; absolute < old.length + gaps.size; absolute++) {
    const hole = gaps.get(absolute);
    const current = old[positions.length];
    if (!hole) {
      if (!current || current.byteOffset < previousEnd || current.byteOffset + current.byteLength > body.length) {
        ambiguous();
      }
      positions.push(chapters.length);
      chapters.push({ ...current, chapterIndex: chapters.length, byteOffset: current.byteOffset + added });
      previousEnd = current.byteOffset + current.byteLength;
      continue;
    }
    const repair = recovered.get(absolute);
    if (!repair) continue;
    const content = normalizeTxtContent(repair.content);
    if (repair.index !== absolute || repair.status !== 'fetched' || !content.trim()) ambiguous();
    const offset = current?.byteOffset ?? previousEnd;
    const section = hole.chapterTitle + '\n\n' + content;
    const insertion = Buffer.from(current ? section + '\n\n' : '\n\n' + section);
    chunks.push(body.subarray(cursor, offset), insertion);
    chapters.push({
      chapterIndex: chapters.length, title: hole.chapterTitle, wordCount: countWords(section),
      byteOffset: offset + added + (current ? 0 : 2), byteLength: Buffer.byteLength(section),
    });
    cursor = offset;
    added += insertion.length;
  }
  if (positions.length !== old.length || chapters.length !== old.length + recovered.size) ambiguous();
  chunks.push(body.subarray(cursor));
  return { utf8Buffer: Buffer.concat(chunks), chapters, positions };
}

async function stageRepair(
  book: BookRow, old: ParsedChapter[], gaps: Map<number, Failure>, recovered: Map<number, DownloadedChapter>,
  signal: AbortSignal,
) {
  const { utf8Buffer, chapters, positions } = mergeRepairs(await readBookBodyForSync(book), old, gaps, recovered);
  signal.throwIfAborted();
  const text = utf8Buffer.toString('utf8');
  const { contentFingerprint, proseShingles } = extractProseFingerprint(text);
  const plan = planBookBlobs(book.userId, book.id, book.storageDriver);
  const pendingId = await enqueueBlobCleanup(getDb(), { ...book, ...plan });
  const blobs = await writeBookBlobs({
    userId: book.userId, bookId: book.id, driver: plan.storageDriver,
    revision: plan.revision, utf8Buffer, chapters,
  });
  const patch = {
    ...blobs, fileSizeBytes: utf8Buffer.length, chapterCount: chapters.length,
    wordCount: countWords(text), contentSha256: createHash('sha256').update(utf8Buffer).digest('hex'),
    contentFingerprint, proseShingles, missingChapterCount: gaps.size - recovered.size,
  };
  signal.throwIfAborted();
  if (blobs.storageDriver === 's3') await verifyBookBlobs({ ...book, ...patch }, true, chapters);
  return { pendingId, positions, patch };
}

export async function repairBook(
  job: SyncJobRow, book: BookRow, signal: AbortSignal,
  onProgress: (fetched: number, attempted: number) => Promise<void>,
  fetchFn = fetchRepairs,
): Promise<SyncJobRow> {
  const db = getDb();
  const rows = await db.select().from(holes).where(unresolved(book)).orderBy(asc(holes.id));
  const gaps = locate(book, rows);
  const failures = [...gaps.values()].sort((a, b) =>
    a.updatedAt.getTime() - b.updatedAt.getTime() || a.chapterIndex - b.chapterIndex);
  const chapters = await readChaptersForSync(book);
  signal.throwIfAborted();
  const recovered = await fetchFn({ book, chapters, failures, signal, onProgress });
  signal.throwIfAborted();
  const staged = recovered.size ? await stageRepair(book, chapters, gaps, recovered, signal) : null;
  return db.transaction(async (tx) => {
    if (!job.sourceId) conflict();
    const [current] = await tx.select({ id: books.id }).from(books).where(and(
      revisionMatches(book), eq(books.missingChapterCount, gaps.size),
      eq(books.sourceUrl, job.sourceUrl), eq(books.sourceId, job.sourceId),
    )).for('update');
    if (!current) conflict();
    const locked = await tx.select().from(holes).where(unresolved(book)).orderBy(asc(holes.id)).for('update');
    if (locked.length !== rows.length || locked.some((row, i) => {
      const prior = rows[i]!;
      return row.id !== prior.id || row.chapterIndex !== prior.chapterIndex ||
        row.chapterTitle !== prior.chapterTitle || row.chapterUrl !== prior.chapterUrl;
    })) conflict();

    const now = new Date();
    const remaining = gaps.size - recovered.size;
    const [finished] = await tx.update(syncJobs).set({
      status: remaining ? 'partial_completed' : 'completed',
      totalChapters: gaps.size, fetchedChapters: recovered.size, failedChapters: remaining,
      errorCode: null, errorMessage: null, errorSnippet: null, skippedReason: null,
      nextRetryAt: null, finishedAt: now, updatedAt: now,
    }).where(and(
      eq(syncJobs.id, job.id), eq(syncJobs.userId, book.userId), eq(syncJobs.bookId, book.id),
      eq(syncJobs.status, 'running'), eq(syncJobs.repairMissing, true),
    )).returning();
    if (!finished) conflict();
    signal.throwIfAborted();
    if (!staged) return finished;

    const [pending] = await tx.delete(bookBlobCleanup).where(eq(bookBlobCleanup.id, staged.pendingId))
      .returning({ id: bookBlobCleanup.id });
    if (!pending) conflict();
    await tx.update(books).set({ ...staged.patch, updatedAt: now }).where(eq(books.id, book.id));
    await tx.delete(bookChapters).where(eq(bookChapters.bookId, book.id));
    await enqueueBlobCleanup(tx, book);
    const progressWhere = and(eq(readingProgress.userId, book.userId), eq(readingProgress.bookId, book.id));
    const [progress] = await tx.select().from(readingProgress).where(progressWhere).for('update');
    if (progress) {
      const index = staged.positions[progress.chapterIndex];
      if (index === undefined) ambiguous();
      if (index !== progress.chapterIndex) {
        await tx.update(readingProgress).set({ chapterIndex: index, updatedAt: now }).where(progressWhere);
      }
    }
    await tx.update(holes).set({ resolvedAt: now, updatedAt: now }).where(and(
      unresolved(book), inArray(holes.id, rows.filter(row => recovered.has(row.chapterIndex)).map(row => row.id)),
    ));
    signal.throwIfAborted();
    return finished;
  });
}
