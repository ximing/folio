import {
  BOOK_CATEGORIES,
  BOOK_SERIAL_STATUSES,
  tagsArraySchema,
  type Book,
  type BookCategory,
  type BookDetail,
  type BookListQuery,
  type BookListResponse,
  type BookSerialStatus,
  type BookSourceLink,
  type CategoryCount,
  type ChapterDetail,
  type ChapterListResponse,
  type ConfirmCoverInput,
  type CoverPresignInput,
  type CoverPresignResponse,
  type DedupBooksResponse,
  type DedupMergedPair,
  type InBookSearchResponse,
  type ReadingProgress,
  type SyncJobChapterFailureListResponse,
  type TagCount,
  type UpdateBookInput,
  type UpdateReadingProgressInput,
} from '@folio/dto';
import {
  computeShingleOverlap,
  extractProseFingerprint,
  isNearDuplicateShingleOverlap,
  normalizeBookAuthor,
  normalizeBookTitle,
} from '@folio/source-engine';
import { createHash, randomUUID } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { getDb } from '../db/index.js';
import {
  bookBlobCleanup,
  bookChapters,
  books,
  bookSources,
  bookTags,
  catalogEntries,
  readingProgress,
  syncJobChapterFailures,
  syncJobs,
  type BookRow,
  type BookSourceRow,
  type ReadingProgressRow,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import { readChapterSlice } from '../storage/local-books.js';
import { enqueueBlobCleanup, enqueueTranslationCleanup, runBlobCleanup, scheduleRetainedCleanup } from '../storage/blob-cleanup.js';
import { revisionMatches } from '../storage/book-revision.js';
import { openLocalBook, planBookBlobs, readBookChapters, writeBookBlobs } from '../storage/book-store.js';
import {
  COVER_PUT_TTL_SEC,
  coverKeyFor,
  deleteObject,
  isCoverKeyForBook,
  presignPut,
  putObject,
  signCoverUrl,
  validateCoverUpload,
} from '../storage/s3.js';
import { downloadRange, type DownloadRange } from './download-range.js';
import { searchInBookBuffer } from './inbook-search.js';
import {
  countWords,
  decodeTxtBuffer,
  inferMetadata,
  normalizeTxtContent,
  parseChapters,
  type ParsedChapter,
} from './txt-parser.js';

export type OnDuplicatePolicy = 'error' | 'replace' | 'keep';

export interface ExplicitBookChapter {
  chapterIndex: number;
  title: string;
  wordCount: number;
  byteOffset: number;
  byteLength: number;
}

export interface IngestNormalizedBookInput {
  userId: string;
  title?: string;
  author?: string;
  description?: string | null;
  tags?: string[];
  category?: BookCategory | null;
  rawCategory?: string | null;
  forceCategory?: boolean;
  serialStatus?: BookSerialStatus;
  missingChapterCount?: number;
  utf8Content: string;
  explicitChapters?: ExplicitBookChapter[];
  originalFilename?: string | null;
  sourceId?: string | null;
  sourceName?: string | null;
  sourceUrl?: string | null;
  existingBookId?: string;
  expectedFileRelPath?: string;
  onDuplicate?: OnDuplicatePolicy;
  cover?: { buffer: Buffer; contentType: string } | null;
}

const BOOK_CATEGORY_SET = new Set<string>(BOOK_CATEGORIES);
const BOOK_SERIAL_STATUS_SET = new Set<string>(BOOK_SERIAL_STATUSES);

function toBookCategory(value: string | null | undefined): BookCategory | null {
  if (!value) return null;
  return BOOK_CATEGORY_SET.has(value) ? (value as BookCategory) : null;
}

function toBookSerialStatus(value: string | null | undefined): BookSerialStatus {
  if (!value) return 'unknown';
  return BOOK_SERIAL_STATUS_SET.has(value) ? (value as BookSerialStatus) : 'unknown';
}

function toBookSourceLinkDto(row: BookSourceRow): BookSourceLink {
  return {
    id: row.id,
    sourceId: row.sourceId ?? null,
    sourceName: row.sourceName ?? null,
    sourceUrl: row.sourceUrl,
    isPrimary: row.isPrimary,
    lastChapterCount: row.lastChapterCount ?? null,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function truncateText(value: string, maxLen: number): string {
  return [...value.trim()].slice(0, maxLen).join('');
}

function toReadingProgressDto(row: ReadingProgressRow | undefined): ReadingProgress | null {
  if (!row) return null;
  return {
    chapterIndex: row.chapterIndex,
    scrollRatio: row.scrollRatio,
    ...(row.paragraphIndex != null && {
      paragraphIndex: row.paragraphIndex,
      paragraphOffset: row.paragraphOffset ?? 0,
    }),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toBookDto(
  row: BookRow,
  tags: string[],
  progress: ReadingProgress | null | undefined,
  sources?: BookSourceLink[],
): Promise<Book> {
  const coverUrl = await signCoverUrl(row.coverKey ?? null);
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    author: row.author,
    description: row.description ?? null,
    format: 'txt',
    visibility: row.visibility === 'public' ? 'public' : 'private',
    fileSizeBytes: Number(row.fileSizeBytes),
    wordCount: row.wordCount,
    chapterCount: row.chapterCount,
    contentSha256: row.contentSha256,
    originalFilename: row.originalFilename ?? null,
    coverKey: row.coverKey ?? null,
    coverUrl,
    tags,
    category: toBookCategory(row.category),
    rawCategory: row.rawCategory ?? null,
    categoryLocked: row.categoryLocked,
    serialStatus: toBookSerialStatus(row.serialStatus),
    missingChapterCount: row.missingChapterCount,
    sourceId: row.sourceId ?? null,
    sourceUrl: row.sourceUrl ?? null,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    ...(sources !== undefined ? { sources } : {}),
    ...(progress !== undefined ? { readingProgress: progress } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadSourcesForBook(bookId: string): Promise<BookSourceLink[]> {
  const rows = await getDb()
    .select()
    .from(bookSources)
    .where(eq(bookSources.bookId, bookId))
    .orderBy(desc(bookSources.isPrimary), desc(bookSources.lastSyncedAt), asc(bookSources.createdAt));
  return rows.map(toBookSourceLinkDto);
}

export async function findBookBySourceUrl(
  userId: string,
  sourceUrl: string,
): Promise<BookRow | null> {
  const trimmed = sourceUrl.trim();
  if (!trimmed) return null;
  const db = getDb();
  const [linked] = await db
    .select({ book: books })
    .from(bookSources)
    .innerJoin(books, eq(bookSources.bookId, books.id))
    .where(and(eq(bookSources.userId, userId), eq(bookSources.sourceUrl, trimmed)))
    .limit(1);
  if (linked) return linked.book;

  const [direct] = await db
    .select()
    .from(books)
    .where(and(eq(books.userId, userId), eq(books.sourceUrl, trimmed)))
    .limit(1);
  return direct ?? null;
}

export async function findBookByIdentity(
  userId: string,
  title: string,
  author: string,
): Promise<BookRow | null> {
  const normTitle = truncateText(normalizeBookTitle(title), 200);
  const normAuthor = truncateText(normalizeBookAuthor(author), 120);
  if (!normTitle || !normAuthor) {
    return null;
  }

  const [matched] = await getDb()
    .select()
    .from(books)
    .where(
      and(
        eq(books.userId, userId),
        eq(books.normTitle, normTitle),
        eq(books.normAuthor, normAuthor),
      ),
    )
    .orderBy(desc(books.chapterCount), desc(books.updatedAt))
    .limit(1);

  return matched ?? null;
}

export async function findNearDuplicateBook(
  userId: string,
  params: {
    contentFingerprint: string | null;
    proseShingles: string[];
    normTitle: string;
    normAuthor: string;
    wordCount: number;
  },
): Promise<BookRow | null> {
  const { contentFingerprint, proseShingles, normTitle, normAuthor, wordCount } = params;
  if (!contentFingerprint && proseShingles.length === 0) {
    return null;
  }

  const db = getDb();

  if (contentFingerprint) {
    const [exact] = await db
      .select()
      .from(books)
      .where(
        and(
          eq(books.userId, userId),
          eq(books.contentFingerprint, contentFingerprint),
        ),
      )
      .orderBy(asc(books.missingChapterCount), desc(books.chapterCount), desc(books.wordCount))
      .limit(1);
    if (exact) {
      return exact;
    }
  }

  if (proseShingles.length === 0) {
    return null;
  }

  const matchOrs: SQL[] = [];
  if (normAuthor) {
    matchOrs.push(eq(books.normAuthor, normAuthor));
  }
  if (normTitle) {
    matchOrs.push(eq(books.normTitle, normTitle));
  }
  const minWords = Math.max(0, Math.floor(wordCount * 0.7));
  const maxWords = Math.ceil(wordCount * 1.35);
  matchOrs.push(and(gte(books.wordCount, minWords), lte(books.wordCount, maxWords))!);

  const candidates = await db
    .select()
    .from(books)
    .where(
      and(
        eq(books.userId, userId),
        sql`jsonb_array_length(${books.proseShingles}) > 0`,
        or(...matchOrs),
      ),
    )
    .orderBy(asc(books.missingChapterCount), desc(books.chapterCount), desc(books.wordCount))
    .limit(100);

  let bestBook: BookRow | null = null;
  let bestRatio = 0;
  let bestShared = 0;

  for (const candidate of candidates) {
    const candShingles = Array.isArray(candidate.proseShingles) ? candidate.proseShingles : [];
    if (!isNearDuplicateShingleOverlap(proseShingles, candShingles)) {
      continue;
    }
    const { shared, ratio } = computeShingleOverlap(proseShingles, candShingles);
    if (!bestBook || ratio > bestRatio || (ratio === bestRatio && shared > bestShared)) {
      bestBook = candidate;
      bestRatio = ratio;
      bestShared = shared;
    }
  }

  return bestBook;
}

export async function upsertBookSourceLink(params: {
  userId: string;
  bookId: string;
  sourceId?: string | null;
  sourceName?: string | null;
  sourceUrl: string;
  isPrimary?: boolean;
  lastChapterCount?: number | null;
  lastSyncedAt?: Date | null;
}): Promise<void> {
  const trimmedUrl = params.sourceUrl.trim();
  if (!trimmedUrl) return;
  const db = getDb();
  const now = new Date();
  await db.transaction(async (tx) => {
    if (params.isPrimary) {
      await tx
        .update(bookSources)
        .set({ isPrimary: false })
        .where(and(eq(bookSources.bookId, params.bookId), ne(bookSources.sourceUrl, trimmedUrl)));
    }
    await tx
      .insert(bookSources)
      .values({
        bookId: params.bookId,
        userId: params.userId,
        sourceId: params.sourceId ?? null,
        sourceName: params.sourceName ?? null,
        sourceUrl: trimmedUrl,
        isPrimary: params.isPrimary ?? false,
        lastChapterCount: params.lastChapterCount ?? null,
        lastSyncedAt: params.lastSyncedAt ?? now,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [bookSources.userId, bookSources.sourceUrl],
        set: {
          bookId: params.bookId,
          ...(params.sourceId !== undefined ? { sourceId: params.sourceId } : {}),
          ...(params.sourceName !== undefined ? { sourceName: params.sourceName } : {}),
          ...(params.isPrimary ? { isPrimary: true } : {}),
          ...(params.lastChapterCount !== undefined
            ? { lastChapterCount: params.lastChapterCount }
            : {}),
          lastSyncedAt: params.lastSyncedAt ?? now,
        },
      });
  });
}

async function getOwnedBookRow(userId: string, bookId: string): Promise<BookRow> {
  const [row] = await getDb()
    .select()
    .from(books)
    .where(and(eq(books.id, bookId), eq(books.userId, userId)))
    .limit(1);
  if (!row) throw AppError.of(404, 'BOOK_NOT_FOUND');
  return row;
}

async function loadTagsForBooks(bookIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (bookIds.length === 0) return map;
  const rows = await getDb()
    .select({ bookId: bookTags.bookId, tag: bookTags.tag })
    .from(bookTags)
    .where(inArray(bookTags.bookId, bookIds))
    .orderBy(asc(bookTags.tagLower));
  for (const row of rows) {
    const list = map.get(row.bookId);
    if (list) list.push(row.tag);
    else map.set(row.bookId, [row.tag]);
  }
  return map;
}

async function loadProgressForBooks(
  userId: string,
  bookIds: string[],
): Promise<Map<string, ReadingProgress>> {
  const map = new Map<string, ReadingProgress>();
  if (bookIds.length === 0) return map;
  const rows = await getDb()
    .select()
    .from(readingProgress)
    .where(and(eq(readingProgress.userId, userId), inArray(readingProgress.bookId, bookIds)));
  for (const row of rows) {
    map.set(row.bookId, toReadingProgressDto(row)!);
  }
  return map;
}

function normalizeTags(rawTags: string[] | undefined): string[] {
  if (!rawTags || rawTags.length === 0) return [];
  return tagsArraySchema.parse(rawTags);
}

function resolveExplicitChapters(
  explicitChapters: ExplicitBookChapter[] | undefined,
  utf8Buffer: Buffer,
): ParsedChapter[] | null {
  if (!explicitChapters || explicitChapters.length === 0) {
    return null;
  }

  const totalBytes = utf8Buffer.length;
  const validated: ParsedChapter[] = [];
  for (let i = 0; i < explicitChapters.length; i += 1) {
    const ch = explicitChapters[i];
    if (!ch) return null;
    if (
      !Number.isInteger(ch.byteOffset) ||
      !Number.isInteger(ch.byteLength) ||
      ch.byteOffset < 0 ||
      ch.byteLength < 0 ||
      ch.byteOffset + ch.byteLength > totalBytes
    ) {
      return null;
    }

    const title = truncateText(ch.title, 255) || `第 ${i + 1} 章`;
    const wordCount =
      Number.isInteger(ch.wordCount) && ch.wordCount >= 0
        ? ch.wordCount
        : countWords(
            utf8Buffer.subarray(ch.byteOffset, ch.byteOffset + ch.byteLength).toString('utf8'),
          );

    validated.push({
      chapterIndex: i,
      title,
      wordCount,
      byteOffset: ch.byteOffset,
      byteLength: ch.byteLength,
    });
  }

  return validated.length > 0 ? validated : null;
}

/**
 * Shared ingestion pipeline used by both multipart TXT uploads and Wave 2's
 * book-source sync worker. Publish immutable text and index together by
 * switching the path in the same transaction that updates book metadata.
 */
export async function ingestNormalizedBook(input: IngestNormalizedBookInput): Promise<Book> {
  const normalized = normalizeTxtContent(input.utf8Content);
  const wordCount = countWords(normalized);
  if (wordCount === 0) {
    throw AppError.of(400, 'BOOK_EMPTY');
  }

  const utf8Buffer = Buffer.from(normalized, 'utf8');
  const fileSizeBytes = utf8Buffer.length;
  const contentSha256 = sha256Hex(utf8Buffer);
  const { contentFingerprint, proseShingles } = extractProseFingerprint(normalized);
  const explicit = normalized === input.utf8Content
    ? resolveExplicitChapters(input.explicitChapters, utf8Buffer)
    : null;
  const parsedChapters = explicit ?? parseChapters(normalized);
  const inferred = inferMetadata(normalized, input.originalFilename);

  const explicitTitle = input.title !== undefined ? truncateText(input.title, 200) : '';
  const explicitAuthor = input.author !== undefined ? truncateText(input.author, 120) : undefined;
  const resolvedTitle = explicitTitle || inferred.title;
  const resolvedAuthor = explicitAuthor !== undefined ? explicitAuthor : inferred.author;
  const resolvedNormTitle = truncateText(normalizeBookTitle(resolvedTitle), 200);
  const resolvedNormAuthor = truncateText(normalizeBookAuthor(resolvedAuthor), 120);
  const normalizedTags = input.tags !== undefined ? normalizeTags(input.tags) : undefined;

  const db = getDb();
  const onDuplicate: OnDuplicatePolicy = input.onDuplicate ?? 'error';

  let targetBook: BookRow | undefined;
  if (input.existingBookId) {
    targetBook = await getOwnedBookRow(input.userId, input.existingBookId);
    if (input.expectedFileRelPath && targetBook.fileRelPath !== input.expectedFileRelPath) {
      throw revisionConflict();
    }
  } else {
    const [duplicate] = await db
      .select()
      .from(books)
      .where(and(eq(books.userId, input.userId), eq(books.contentSha256, contentSha256)))
      .limit(1);

    if (duplicate) {
      if (onDuplicate === 'error') {
        throw AppError.of(409, 'DUPLICATE_BOOK', { existingBookId: duplicate.id });
      }
      if (onDuplicate === 'replace') {
        targetBook = duplicate;
      }
    } else if (onDuplicate !== 'keep') {
      const nearDup = await findNearDuplicateBook(input.userId, {
        contentFingerprint,
        proseShingles,
        normTitle: resolvedNormTitle,
        normAuthor: resolvedNormAuthor,
        wordCount,
      });

      if (nearDup) {
        if (onDuplicate === 'error') {
          throw AppError.of(409, 'DUPLICATE_BOOK', { existingBookId: nearDup.id });
        }
        if (onDuplicate === 'replace') {
          const existingIsStrictlyBetter =
            nearDup.missingChapterCount === 0 &&
            nearDup.chapterCount >= parsedChapters.length &&
            nearDup.wordCount >= wordCount * 0.98;

          if (existingIsStrictlyBetter) {
            const trimmedSourceUrl = input.sourceUrl?.trim();
            if (trimmedSourceUrl) {
              await upsertBookSourceLink({
                userId: input.userId,
                bookId: nearDup.id,
                sourceId: input.sourceId ?? null,
                sourceName: input.sourceName ?? null,
                sourceUrl: trimmedSourceUrl,
                isPrimary: false,
                lastChapterCount: parsedChapters.length,
                lastSyncedAt: new Date(),
              });
            }
            const [tagsMap, progressMap] = await Promise.all([
              loadTagsForBooks([nearDup.id]),
              loadProgressForBooks(input.userId, [nearDup.id]),
            ]);
            return toBookDto(
              nearDup,
              tagsMap.get(nearDup.id) ?? [],
              progressMap.get(nearDup.id) ?? null,
            );
          }

          targetBook = nearDup;
        }
      }
    }
  }

  if (targetBook && input.sourceUrl && (
    parsedChapters.length < targetBook.chapterCount ||
    (input.missingChapterCount ?? 0) > targetBook.missingChapterCount ||
    (input.expectedFileRelPath && input.explicitChapters && !explicit)
  )) {
    throw new AppError(409, 'BOOK_DOWNGRADE', '更新后已有章节可能丢失，保留已有版本');
  }
  const bookId = targetBook?.id ?? randomUUID();

  // Validate and upload optional cover before mutating DB.
  let uploadedCoverKey: string | null = null;
  if (input.cover) {
    const { mime } = validateCoverUpload(input.cover.contentType, input.cover.buffer.length);
    uploadedCoverKey = coverKeyFor(input.userId, bookId, mime);
    await putObject(uploadedCoverKey, input.cover.buffer, mime);
  }

  const now = new Date();
  const isSourceSync = Boolean(input.sourceId || input.sourceUrl);
  const oldCoverKey = targetBook?.coverKey ?? null;

  let savedRow: BookRow;
  try {
    // Reserve cleanup before either write. A crash or rollback leaves this
    // queued, while a successful commit consumes it and publishes the revision.
    const plan = planBookBlobs(input.userId, bookId);
    const pendingId = await enqueueBlobCleanup(db, { id: bookId, userId: input.userId, ...plan });
    const blobs = await writeBookBlobs({
      userId: input.userId,
      bookId,
      utf8Buffer,
      chapters: parsedChapters,
      driver: plan.storageDriver,
      revision: plan.revision,
    });
    savedRow = await db.transaction(async (tx) => {
      const [pending] = await tx
        .delete(bookBlobCleanup)
        .where(eq(bookBlobCleanup.id, pendingId))
        .returning({ id: bookBlobCleanup.id });
      if (!pending) throw AppError.of(500, 'INTERNAL_ERROR');
      let row: BookRow | undefined;
      if (targetBook) {
        const nextTitle = explicitTitle || targetBook.title || resolvedTitle;
        const nextAuthor = explicitAuthor !== undefined ? explicitAuthor : targetBook.author;
        const nextDescription =
          input.description !== undefined ? input.description : targetBook.description;
        const nextCoverKey = uploadedCoverKey ?? targetBook.coverKey;

        let nextCategory = targetBook.category;
        let nextCategoryLocked = targetBook.categoryLocked;
        if (input.category !== undefined) {
          if (input.forceCategory) {
            nextCategory = input.category;
            nextCategoryLocked = input.category !== null;
          } else if (!targetBook.categoryLocked && input.category !== null) {
            nextCategory = input.category;
          }
        }

        const nextRawCategory =
          input.rawCategory !== undefined && input.rawCategory !== null && input.rawCategory.trim()
            ? truncateText(input.rawCategory, 64)
            : targetBook.rawCategory;

        const nextSerialStatus =
          input.serialStatus && input.serialStatus !== 'unknown'
            ? input.serialStatus
            : targetBook.serialStatus;

        const nextMissingChapterCount =
          input.missingChapterCount !== undefined
            ? Math.max(0, Math.floor(input.missingChapterCount))
            : targetBook.missingChapterCount;

        const [updated] = await tx
          .update(books)
          .set({
            title: nextTitle,
            author: nextAuthor,
            normTitle: truncateText(normalizeBookTitle(nextTitle), 200),
            normAuthor: truncateText(normalizeBookAuthor(nextAuthor), 120),
            description: nextDescription,
            ...blobs,
            originalFilename:
              input.originalFilename !== undefined
                ? input.originalFilename
                : targetBook.originalFilename,
            fileSizeBytes,
            wordCount,
            chapterCount: parsedChapters.length,
            contentSha256,
            contentFingerprint,
            proseShingles,
            coverKey: nextCoverKey,
            category: nextCategory,
            rawCategory: nextRawCategory,
            categoryLocked: nextCategoryLocked,
            serialStatus: nextSerialStatus,
            missingChapterCount: nextMissingChapterCount,
            sourceId: input.sourceId !== undefined ? input.sourceId : targetBook.sourceId,
            sourceUrl: input.sourceUrl !== undefined ? input.sourceUrl : targetBook.sourceUrl,
            lastSyncedAt: isSourceSync ? now : targetBook.lastSyncedAt,
            updatedAt: now,
          })
          .where(revisionMatches(targetBook))
          .returning();
        if (!updated) throw revisionConflict();
        await enqueueBlobCleanup(tx, targetBook);
        row = updated;
      } else {
        const [inserted] = await tx
          .insert(books)
          .values({
            id: bookId,
            userId: input.userId,
            title: resolvedTitle,
            author: resolvedAuthor,
            normTitle: truncateText(normalizeBookTitle(resolvedTitle), 200),
            normAuthor: truncateText(normalizeBookAuthor(resolvedAuthor), 120),
            description: input.description ?? null,
            format: 'txt',
            visibility: 'private',
            ...blobs,
            originalFilename: input.originalFilename ?? null,
            fileSizeBytes,
            wordCount,
            chapterCount: parsedChapters.length,
            contentSha256,
            contentFingerprint,
            proseShingles,
            coverKey: uploadedCoverKey,
            category: input.category ?? null,
            rawCategory:
              input.rawCategory && input.rawCategory.trim()
                ? truncateText(input.rawCategory, 64)
                : null,
            categoryLocked: Boolean(input.forceCategory && input.category !== null && input.category !== undefined),
            serialStatus: input.serialStatus ?? 'unknown',
            missingChapterCount: Math.max(0, Math.floor(input.missingChapterCount ?? 0)),
            sourceId: input.sourceId ?? null,
            sourceUrl: input.sourceUrl ?? null,
            lastSyncedAt: isSourceSync ? now : null,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        row = inserted;
      }

      if (!row) throw AppError.of(500, 'INTERNAL_ERROR');

      // Upsert primary book_sources link when sourceUrl is provided
      const trimmedSourceUrl = input.sourceUrl?.trim();
      if (trimmedSourceUrl) {
        await tx
          .update(bookSources)
          .set({ isPrimary: false })
          .where(and(eq(bookSources.bookId, bookId), ne(bookSources.sourceUrl, trimmedSourceUrl)));
        await tx
          .insert(bookSources)
          .values({
            bookId,
            userId: input.userId,
            sourceId: input.sourceId ?? null,
            sourceName: input.sourceName ?? null,
            sourceUrl: trimmedSourceUrl,
            isPrimary: true,
            lastChapterCount: parsedChapters.length,
            lastSyncedAt: now,
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: [bookSources.userId, bookSources.sourceUrl],
            set: {
              bookId,
              sourceId: input.sourceId ?? null,
              ...(input.sourceName !== undefined ? { sourceName: input.sourceName } : {}),
              isPrimary: true,
              lastChapterCount: parsedChapters.length,
              lastSyncedAt: now,
            },
          });
      }

      // Legacy indexes cease to apply as soon as the new revision is published.
      if (targetBook) await tx.delete(bookChapters).where(eq(bookChapters.bookId, bookId));

      // Replace tags if caller supplied tags (or on brand new book with tags)
      if (normalizedTags !== undefined) {
        await tx.delete(bookTags).where(eq(bookTags.bookId, bookId));
        if (normalizedTags.length > 0) {
          await tx.insert(bookTags).values(
            normalizedTags.map((tag) => ({
              bookId,
              userId: input.userId,
              tag,
              tagLower: tag.toLowerCase(),
            })),
          );
        }
      }

      return row;
    });
  } catch (err) {
    if (uploadedCoverKey) {
      await deleteObject(uploadedCoverKey).catch(() => undefined);
    }
    throw err;
  }

  // Clean up replaced cover after transaction commits
  if (uploadedCoverKey && oldCoverKey && oldCoverKey !== uploadedCoverKey) {
    await deleteObject(oldCoverKey).catch(() => undefined);
  }

  const [tagsMap, progressMap] = await Promise.all([
    loadTagsForBooks([savedRow.id]),
    loadProgressForBooks(input.userId, [savedRow.id]),
  ]);

  return toBookDto(
    savedRow,
    tagsMap.get(savedRow.id) ?? [],
    progressMap.get(savedRow.id) ?? null,
  );
}

function isLikelyBinaryNonText(raw: Buffer): boolean {
  if (raw.length >= 4) {
    // Reject obvious PDF/ZIP/PNG/JPEG/ELF/etc. magic headers
    if (
      raw[0] === 0x25 &&
      raw[1] === 0x50 &&
      raw[2] === 0x44 &&
      raw[3] === 0x46
    ) {
      return true; // %PDF
    }
    if (
      raw[0] === 0x50 &&
      raw[1] === 0x4b &&
      raw[2] === 0x03 &&
      raw[3] === 0x04
    ) {
      return true; // ZIP / EPUB / DOCX
    }
    if (
      raw[0] === 0x89 &&
      raw[1] === 0x50 &&
      raw[2] === 0x4e &&
      raw[3] === 0x47
    ) {
      return true; // PNG
    }
  }
  return false;
}

export async function uploadBookFromBuffer(input: {
  userId: string;
  fileBuffer: Buffer;
  originalFilename?: string | null;
  title?: string;
  author?: string;
  description?: string | null;
  tags?: string[];
  category?: BookCategory;
  onDuplicate?: OnDuplicatePolicy;
  cover?: { buffer: Buffer; contentType: string } | null;
}): Promise<Book> {
  if (input.fileBuffer.length === 0) {
    throw AppError.of(400, 'BOOK_EMPTY');
  }
  if (isLikelyBinaryNonText(input.fileBuffer)) {
    throw AppError.of(400, 'BOOK_FILE_INVALID');
  }
  if (input.originalFilename) {
    const extMatch = input.originalFilename.match(/\.([a-z0-9]+)$/i);
    if (extMatch && extMatch[1] && extMatch[1].toLowerCase() !== 'txt') {
      throw AppError.of(400, 'BOOK_FILE_INVALID');
    }
  }

  const decoded = decodeTxtBuffer(input.fileBuffer);
  return ingestNormalizedBook({
    userId: input.userId,
    title: input.title,
    author: input.author,
    description: input.description,
    tags: input.tags,
    category: input.category,
    forceCategory: input.category !== undefined,
    utf8Content: decoded.text,
    originalFilename: input.originalFilename ?? null,
    onDuplicate: input.onDuplicate,
    cover: input.cover,
  });
}

function parseFilterTags(query: BookListQuery): string[] {
  const collected: string[] = [];
  if (query.tag) collected.push(query.tag);
  if (typeof query.tags === 'string') {
    collected.push(...query.tags.split(','));
  } else if (Array.isArray(query.tags)) {
    for (const item of query.tags) {
      collected.push(...item.split(','));
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of collected) {
    const lower = item.trim().toLowerCase();
    if (!lower || seen.has(lower)) continue;
    seen.add(lower);
    out.push(lower);
  }
  return out;
}

export async function listBooks(
  userId: string,
  query: BookListQuery,
): Promise<BookListResponse> {
  const db = getDb();
  const conditions: SQL[] = [eq(books.userId, userId)];

  if (query.q && query.q.trim().length > 0) {
    const pattern = `%${escapeLike(query.q.trim())}%`;
    const tagExists = sql`EXISTS (
      SELECT 1 FROM ${bookTags}
      WHERE ${bookTags.bookId} = ${books.id}
        AND ${bookTags.userId} = ${userId}
        AND ${bookTags.tagLower} ILIKE ${pattern} ESCAPE '\\'
    )`;
    const qCond = or(
      sql`${books.title} ILIKE ${pattern} ESCAPE '\\'`,
      sql`${books.author} ILIKE ${pattern} ESCAPE '\\'`,
      tagExists,
    );
    if (qCond) conditions.push(qCond);
  }

  if (query.title && query.title.trim().length > 0) {
    const pattern = `%${escapeLike(query.title.trim())}%`;
    conditions.push(sql`${books.title} ILIKE ${pattern} ESCAPE '\\'`);
  }

  if (query.author && query.author.trim().length > 0) {
    const pattern = `%${escapeLike(query.author.trim())}%`;
    conditions.push(sql`${books.author} ILIKE ${pattern} ESCAPE '\\'`);
  }

  const requiredTags = parseFilterTags(query);
  for (const tagLower of requiredTags) {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM ${bookTags}
        WHERE ${bookTags.bookId} = ${books.id}
          AND ${bookTags.userId} = ${userId}
          AND ${bookTags.tagLower} = ${tagLower}
      )`,
    );
  }

  if (query.category === 'uncategorized') {
    conditions.push(isNull(books.category));
  } else if (query.category) {
    conditions.push(eq(books.category, query.category));
  }

  if (query.serialStatus) {
    conditions.push(eq(books.serialStatus, query.serialStatus));
  }

  if (query.hasMissingChapters === true) {
    conditions.push(gt(books.missingChapterCount, 0));
  } else if (query.hasMissingChapters === false) {
    conditions.push(eq(books.missingChapterCount, 0));
  }

  const whereClause = and(...conditions);

  const [countRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(books)
    .where(whereClause);
  const total = Number(countRow?.total ?? 0);

  let rows: BookRow[];
  if (query.sort === 'last_read_desc') {
    const joined = await db
      .select({ book: books })
      .from(books)
      .leftJoin(
        readingProgress,
        and(eq(readingProgress.bookId, books.id), eq(readingProgress.userId, userId)),
      )
      .where(whereClause)
      .orderBy(
        sql`${readingProgress.updatedAt} DESC NULLS LAST`,
        desc(books.updatedAt),
        desc(books.createdAt),
      )
      .limit(query.limit)
      .offset(query.offset);
    rows = joined.map((r) => r.book);
  } else {
    const orderBy =
      query.sort === 'created_desc'
        ? [desc(books.createdAt)]
        : query.sort === 'title_asc'
          ? [asc(books.title), desc(books.updatedAt)]
          : [desc(books.updatedAt), desc(books.createdAt)];

    rows = await db
      .select()
      .from(books)
      .where(whereClause)
      .orderBy(...orderBy)
      .limit(query.limit)
      .offset(query.offset);
  }

  const bookIds = rows.map((r) => r.id);
  const [tagsMap, progressMap] = await Promise.all([
    loadTagsForBooks(bookIds),
    loadProgressForBooks(userId, bookIds),
  ]);

  const items = await Promise.all(
    rows.map((row) =>
      toBookDto(row, tagsMap.get(row.id) ?? [], progressMap.get(row.id) ?? null),
    ),
  );

  return {
    items,
    total,
    limit: query.limit,
    offset: query.offset,
  };
}

export async function listUserTags(userId: string): Promise<TagCount[]> {
  const rows = await getDb()
    .select({
      name: sql<string>`min(${bookTags.tag})`,
      count: sql<number>`count(*)::int`,
    })
    .from(bookTags)
    .where(eq(bookTags.userId, userId))
    .groupBy(bookTags.tagLower)
    .orderBy(sql`count(*) DESC`, sql`min(${bookTags.tag}) ASC`);

  return rows.map((row) => ({
    name: row.name,
    count: Number(row.count),
  }));
}

export async function listUserCategories(userId: string): Promise<CategoryCount[]> {
  const rows = await getDb()
    .select({
      category: books.category,
      count: sql<number>`count(*)::int`,
    })
    .from(books)
    .where(eq(books.userId, userId))
    .groupBy(books.category)
    .orderBy(sql`count(*) DESC`, asc(books.category));

  return rows.map((row) => ({
    category: row.category ?? 'uncategorized',
    count: Number(row.count),
  }));
}

export async function getBookDetail(userId: string, bookId: string): Promise<BookDetail> {
  const row = await getOwnedBookRow(userId, bookId);
  const [tagsMap, progressMap, sources] = await Promise.all([
    loadTagsForBooks([row.id]),
    loadProgressForBooks(userId, [row.id]),
    loadSourcesForBook(row.id),
  ]);
  const dto = await toBookDto(
    row,
    tagsMap.get(row.id) ?? [],
    progressMap.get(row.id) ?? null,
    sources,
  );
  return {
    ...dto,
    sources,
  };
}

export async function listBookMissingChapters(
  userId: string,
  bookId: string,
): Promise<SyncJobChapterFailureListResponse> {
  await getOwnedBookRow(userId, bookId);
  const rows = await getDb()
    .select()
    .from(syncJobChapterFailures)
    .where(
      and(
        eq(syncJobChapterFailures.bookId, bookId),
        eq(syncJobChapterFailures.userId, userId),
        isNull(syncJobChapterFailures.resolvedAt),
      ),
    )
    .orderBy(asc(syncJobChapterFailures.chapterIndex));

  return {
    items: rows.map((row) => ({
      id: Number(row.id),
      jobId: row.jobId,
      bookId: row.bookId ?? null,
      chapterIndex: row.chapterIndex,
      chapterTitle: row.chapterTitle,
      chapterUrl: row.chapterUrl,
      errorMessage: row.errorMessage,
      attempts: row.attempts,
      isPermanent: row.isPermanent,
      resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export async function updateBook(
  userId: string,
  bookId: string,
  input: UpdateBookInput,
): Promise<Book> {
  await getOwnedBookRow(userId, bookId);
  const now = new Date();

  const updated = await getDb().transaction(async (tx) => {
    const patch: Partial<typeof books.$inferInsert> = { updatedAt: now };
    if (input.title !== undefined) {
      const nextTitle = truncateText(input.title, 200);
      patch.title = nextTitle;
      patch.normTitle = truncateText(normalizeBookTitle(nextTitle), 200);
    }
    if (input.author !== undefined) {
      const nextAuthor = truncateText(input.author, 120);
      patch.author = nextAuthor;
      patch.normAuthor = truncateText(normalizeBookAuthor(nextAuthor), 120);
    }
    if (input.description !== undefined) patch.description = input.description;
    if (input.category !== undefined) {
      patch.category = input.category;
      patch.categoryLocked = input.category !== null;
    }
    if (input.serialStatus !== undefined) {
      patch.serialStatus = input.serialStatus;
    }

    const [row] = await tx
      .update(books)
      .set(patch)
      .where(and(eq(books.id, bookId), eq(books.userId, userId)))
      .returning();
    if (!row) throw AppError.of(404, 'BOOK_NOT_FOUND');

    if (input.tags !== undefined) {
      await tx.delete(bookTags).where(eq(bookTags.bookId, bookId));
      if (input.tags.length > 0) {
        await tx.insert(bookTags).values(
          input.tags.map((tag) => ({
            bookId,
            userId,
            tag,
            tagLower: tag.toLowerCase(),
          })),
        );
      }
    }

    return row;
  });

  const [tagsMap, progressMap] = await Promise.all([
    loadTagsForBooks([updated.id]),
    loadProgressForBooks(userId, [updated.id]),
  ]);

  return toBookDto(
    updated,
    tagsMap.get(updated.id) ?? [],
    progressMap.get(updated.id) ?? null,
  );
}

function revisionConflict(): AppError {
  return new AppError(409, 'BOOK_CHANGED', '书籍已变更，请重试');
}

export async function deleteBook(userId: string, bookId: string): Promise<void> {
  const { row, cleanupId, archiveJob } = await getDb().transaction(async (tx) => {
    const archiveJob = await enqueueTranslationCleanup(tx, userId, bookId);
    const [row] = await tx
      .delete(books)
      .where(and(eq(books.id, bookId), eq(books.userId, userId)))
      .returning();
    if (!row) throw AppError.of(404, 'BOOK_NOT_FOUND');
    await scheduleRetainedCleanup(tx, bookId);
    const cleanupId = await enqueueBlobCleanup(tx, row, 0);
    return { row, cleanupId, archiveJob };
  });
  await runBlobCleanup(cleanupId);
  if (archiveJob) await runBlobCleanup(archiveJob);
  if (row.coverKey) {
    await deleteObject(row.coverKey).catch(() => undefined);
  }
}

export async function presignBookCover(
  userId: string,
  bookId: string,
  input: CoverPresignInput,
): Promise<CoverPresignResponse> {
  await getOwnedBookRow(userId, bookId);
  const { mime } = validateCoverUpload(input.contentType, input.sizeBytes);
  const key = coverKeyFor(userId, bookId, mime);
  const uploadUrl = await presignPut(key, mime, COVER_PUT_TTL_SEC);
  return {
    uploadUrl,
    key,
    expiresIn: COVER_PUT_TTL_SEC,
  };
}

export async function confirmBookCover(
  userId: string,
  bookId: string,
  input: ConfirmCoverInput,
): Promise<Book> {
  const existing = await getOwnedBookRow(userId, bookId);
  if (!isCoverKeyForBook(input.key, userId, bookId)) {
    throw AppError.of(400, 'INVALID_COVER');
  }
  const [updated] = await getDb()
    .update(books)
    .set({ coverKey: input.key, updatedAt: new Date() })
    .where(and(eq(books.id, bookId), eq(books.userId, userId)))
    .returning();
  if (!updated) throw AppError.of(404, 'BOOK_NOT_FOUND');

  if (existing.coverKey && existing.coverKey !== input.key) {
    await deleteObject(existing.coverKey).catch(() => undefined);
  }

  return getBookDetail(userId, bookId);
}

export async function uploadBookCoverDirect(
  userId: string,
  bookId: string,
  buffer: Buffer,
  contentType: string,
): Promise<Book> {
  const existing = await getOwnedBookRow(userId, bookId);
  const { mime } = validateCoverUpload(contentType, buffer.length);
  const key = coverKeyFor(userId, bookId, mime);
  await putObject(key, buffer, mime);

  const [updated] = await getDb()
    .update(books)
    .set({ coverKey: key, updatedAt: new Date() })
    .where(and(eq(books.id, bookId), eq(books.userId, userId)))
    .returning();
  if (!updated) {
    await deleteObject(key).catch(() => undefined);
    throw AppError.of(404, 'BOOK_NOT_FOUND');
  }

  if (existing.coverKey && existing.coverKey !== key) {
    await deleteObject(existing.coverKey).catch(() => undefined);
  }

  return getBookDetail(userId, bookId);
}

export async function deleteBookCover(userId: string, bookId: string): Promise<Book> {
  const existing = await getOwnedBookRow(userId, bookId);
  const [updated] = await getDb()
    .update(books)
    .set({ coverKey: null, updatedAt: new Date() })
    .where(and(eq(books.id, bookId), eq(books.userId, userId)))
    .returning();
  if (!updated) throw AppError.of(404, 'BOOK_NOT_FOUND');

  if (existing.coverKey) {
    await deleteObject(existing.coverKey).catch(() => undefined);
  }

  return getBookDetail(userId, bookId);
}

export async function getBookDownload(
  userId: string,
  bookId: string,
  requested?: string,
  ifRange?: string,
): Promise<{
  stream: ReadStream | null;
  filename: string;
  fileSizeBytes: number;
  etag: string;
  range: DownloadRange;
}> {
  const row = await getOwnedBookRow(userId, bookId);
  const etag = '"' + row.contentSha256 + '"';
  const fileSizeBytes = Number(row.fileSizeBytes);
  const range = downloadRange(fileSizeBytes, etag, requested, ifRange);
  // Scope validation, size, ETag and the opened object to one immutable revision.
  const stream = range.status === 416 ? null : (await openLocalBook(row)).createReadStream(
    range.status === 206 ? { start: range.start, end: range.end } : undefined,
  );
  const safeBase = row.title.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || row.id;
  const filename = safeBase.toLowerCase().endsWith('.txt') ? safeBase : `${safeBase}.txt`;
  return {
    stream,
    filename,
    fileSizeBytes,
    etag,
    range,
  };
}

async function loadChapterIndex(userId: string, bookId: string) {
  const book = await getOwnedBookRow(userId, bookId);
  try {
    return { book, chapters: await readBookChapters(book) };
  } catch (error) {
    // A legacy book can switch revisions between reading its row and querying
    // book_chapters. Retry both the index and its owning snapshot together.
    if (book.storedSizeBytes !== 0) throw error;
    const current = await getOwnedBookRow(userId, bookId);
    if (current.fileRelPath === book.fileRelPath) throw error;
    return { book: current, chapters: await readBookChapters(current) };
  }
}

export async function listBookChapters(
  userId: string,
  bookId: string,
): Promise<ChapterListResponse> {
  const { chapters: rows } = await loadChapterIndex(userId, bookId);
  return {
    bookId,
    total: rows.length,
    chapters: rows.map((row) => ({
      index: row.chapterIndex,
      title: row.title,
      wordCount: row.wordCount,
      byteOffset: Number(row.byteOffset),
      byteLength: row.byteLength,
    })),
  };
}

export async function getBookChapter(
  userId: string,
  bookId: string,
  chapterIndex: number,
): Promise<ChapterDetail> {
  const { book, chapters } = await loadChapterIndex(userId, bookId);
  const chapter = chapters[chapterIndex];
  if (!chapter) throw AppError.of(404, 'CHAPTER_NOT_FOUND');

  const content = await readChapterSlice(
    await openLocalBook(book),
    chapter.byteOffset,
    chapter.byteLength,
  );
  const totalChapters = book.chapterCount;

  return {
    bookId,
    index: chapter.chapterIndex,
    title: chapter.title,
    content,
    wordCount: chapter.wordCount,
    prevIndex: chapter.chapterIndex > 0 ? chapter.chapterIndex - 1 : null,
    nextIndex: chapter.chapterIndex + 1 < totalChapters ? chapter.chapterIndex + 1 : null,
    totalChapters,
  };
}

async function readBookBytes(book: BookRow): Promise<Buffer> {
  const file = await openLocalBook(book);
  try {
    return await file.readFile();
  } finally {
    await file.close();
  }
}

export async function searchBookContent(
  userId: string,
  bookId: string,
  query: string,
  limit: number,
): Promise<InBookSearchResponse> {
  const { book, chapters } = await loadChapterIndex(userId, bookId);
  const contentBuffer = await readBookBytes(book);
  const result = searchInBookBuffer(contentBuffer, chapters, query, limit);

  return {
    bookId,
    ...result,
  };
}

export async function upsertReadingProgress(
  userId: string,
  bookId: string,
  input: UpdateReadingProgressInput,
): Promise<ReadingProgress> {
  const book = await getOwnedBookRow(userId, bookId);
  if (book.chapterCount > 0 && input.chapterIndex >= book.chapterCount) {
    throw AppError.of(400, 'VALIDATION_ERROR');
  }
  const now = new Date();
  const db = getDb();
  // A ratio-only update from an older app must also discard the previous anchor.
  const position = {
    chapterIndex: input.chapterIndex,
    scrollRatio: input.scrollRatio,
    paragraphIndex: input.paragraphIndex ?? null,
    paragraphOffset: input.paragraphIndex == null ? null : input.paragraphOffset ?? 0,
    updatedAt: now,
  };
  const write = (tx: Pick<typeof db, 'insert'>) => tx
    .insert(readingProgress)
    .values({
      userId,
      bookId,
      ...position,
    })
    .onConflictDoUpdate({
      target: [readingProgress.userId, readingProgress.bookId],
      set: position,
    })
    .returning();

  // Repair shifts dense chapter indices. Lock book before progress (the
  // publisher uses the same order) and refuse a stale index after a switch.
  const [row] = book.missingChapterCount > 0
    ? await db.transaction(async (tx) => {
        const [current] = await tx.select({ id: books.id }).from(books)
          .where(revisionMatches(book)).for('share');
        if (!current) throw revisionConflict();
        return write(tx);
      })
    : await write(db);
  const dto = toReadingProgressDto(row);
  if (!dto) throw AppError.of(500, 'INTERNAL_ERROR');
  return dto;
}

export async function deduplicateUserBooks(userId: string): Promise<DedupBooksResponse> {
  const db = getDb();
  const userBooks = await db
    .select()
    .from(books)
    .where(eq(books.userId, userId))
    .orderBy(asc(books.createdAt));

  if (userBooks.length < 2) {
    return { mergedPairs: [], removedBookIds: [] };
  }

  // Ensure every book has prose shingles computed (backfilling pre-migration books lazily)
  const fingerprints = new Map<string, { fp: string | null; shingles: string[] }>();
  for (const book of userBooks) {
    const existingShingles = Array.isArray(book.proseShingles) ? book.proseShingles : [];
    if (existingShingles.length > 0) {
      fingerprints.set(book.id, { fp: book.contentFingerprint ?? null, shingles: existingShingles });
      continue;
    }
    try {
      const raw = (await readBookBytes(book)).toString('utf8');
      const computed = extractProseFingerprint(normalizeTxtContent(raw));
      fingerprints.set(book.id, {
        fp: computed.contentFingerprint,
        shingles: computed.proseShingles,
      });
      if (computed.proseShingles.length > 0) {
        await db
          .update(books)
          .set({
            contentFingerprint: computed.contentFingerprint,
            proseShingles: computed.proseShingles,
          })
          .where(revisionMatches(book));
      }
    } catch {
      fingerprints.set(book.id, { fp: book.contentFingerprint ?? null, shingles: [] });
    }
  }

  // Union-Find clustering by exact fingerprint or MinHash shingle overlap
  const parent = userBooks.map((_, idx) => idx);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]!]!;
      cur = parent[cur]!;
    }
    return cur;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[rb] = ra;
    }
  };

  for (let i = 0; i < userBooks.length; i += 1) {
    const bookA = userBooks[i]!;
    const fpA = fingerprints.get(bookA.id)!;
    for (let j = i + 1; j < userBooks.length; j += 1) {
      const bookB = userBooks[j]!;
      const fpB = fingerprints.get(bookB.id)!;

      const sameExactFp =
        (fpA.fp !== null && fpA.fp === fpB.fp) ||
        bookA.contentSha256 === bookB.contentSha256;
      const sameNearProse =
        !sameExactFp &&
        fpA.shingles.length > 0 &&
        fpB.shingles.length > 0 &&
        isNearDuplicateShingleOverlap(fpA.shingles, fpB.shingles);

      if (sameExactFp || sameNearProse) {
        unite(i, j);
      }
    }
  }

  const groups = new Map<number, BookRow[]>();
  for (let i = 0; i < userBooks.length; i += 1) {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(userBooks[i]!);
    else groups.set(root, [userBooks[i]!]);
  }

  const mergedPairs: DedupMergedPair[] = [];
  const removedBookIds: string[] = [];

  for (const group of groups.values()) {
    if (group.length < 2) continue;

    // Pick highest-quality primary: most chapters, fewest missing chapters, largest wordCount
    group.sort((a, b) => {
      if (b.chapterCount !== a.chapterCount) return b.chapterCount - a.chapterCount;
      if (a.missingChapterCount !== b.missingChapterCount) {
        return a.missingChapterCount - b.missingChapterCount;
      }
      if (b.wordCount !== a.wordCount) return b.wordCount - a.wordCount;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });

    const primary = group[0]!;
    const duplicates = group.slice(1);
    const now = new Date();

    for (const dup of duplicates) {
      const { cleanupId, archiveJob } = await db.transaction(async (tx) => {
        // Dedup compares snapshots. Do not merge away an intervening sync.
        const locked = await tx
          .select({ id: books.id })
          .from(books)
          .where(or(revisionMatches(primary), revisionMatches(dup)))
          .orderBy(asc(books.id))
          .for('update');
        if (locked.length !== 2) throw revisionConflict();

        // 1. Migrate book_sources
        await tx
          .update(bookSources)
          .set({ bookId: primary.id, isPrimary: false })
          .where(and(eq(bookSources.userId, userId), eq(bookSources.bookId, dup.id)));

        const dupSourceUrl = dup.sourceUrl?.trim();
        if (dupSourceUrl) {
          await tx
            .insert(bookSources)
            .values({
              bookId: primary.id,
              userId,
              sourceId: dup.sourceId ?? null,
              sourceName: null,
              sourceUrl: dupSourceUrl,
              isPrimary: false,
              lastChapterCount: dup.chapterCount,
              lastSyncedAt: dup.lastSyncedAt ?? now,
              createdAt: now,
            })
            .onConflictDoUpdate({
              target: [bookSources.userId, bookSources.sourceUrl],
              set: {
                bookId: primary.id,
                isPrimary: false,
              },
            });
        }

        // 2. Merge book_tags
        const dupTags = await tx
          .select({ tag: bookTags.tag, tagLower: bookTags.tagLower })
          .from(bookTags)
          .where(eq(bookTags.bookId, dup.id));
        if (dupTags.length > 0) {
          await tx
            .insert(bookTags)
            .values(
              dupTags.map((t) => ({
                bookId: primary.id,
                userId,
                tag: t.tag,
                tagLower: t.tagLower,
              })),
            )
            .onConflictDoNothing();
        }

        // 3. Migrate reading_progress if primary has none
        const [primaryProgress] = await tx
          .select({ bookId: readingProgress.bookId })
          .from(readingProgress)
          .where(
            and(
              eq(readingProgress.userId, userId),
              eq(readingProgress.bookId, primary.id),
            ),
          )
          .limit(1);
        if (!primaryProgress) {
          await tx
            .update(readingProgress)
            .set({ bookId: primary.id })
            .where(
              and(
                eq(readingProgress.userId, userId),
                eq(readingProgress.bookId, dup.id),
              ),
            );
        }

        // 4. Re-point sync_jobs, sync_job_chapter_failures, and catalog_entries
        await tx
          .update(syncJobs)
          .set({ bookId: primary.id, updatedAt: now })
          .where(and(eq(syncJobs.userId, userId), eq(syncJobs.bookId, dup.id)));

        await tx
          .update(syncJobChapterFailures)
          .set({ bookId: primary.id, updatedAt: now })
          .where(
            and(
              eq(syncJobChapterFailures.userId, userId),
              eq(syncJobChapterFailures.bookId, dup.id),
            ),
          );

        await tx
          .update(catalogEntries)
          .set({ linkedBookId: primary.id, updatedAt: now })
          .where(
            and(
              eq(catalogEntries.userId, userId),
              eq(catalogEntries.linkedBookId, dup.id),
            ),
          );

        // 5. Delete duplicate book row
        const archiveJob = await enqueueTranslationCleanup(tx, userId, dup.id);
        await tx
          .delete(books)
          .where(and(eq(books.id, dup.id), eq(books.userId, userId)));
        await scheduleRetainedCleanup(tx, dup.id);
        return { cleanupId: await enqueueBlobCleanup(tx, dup, 0), archiveJob };
      });

      await runBlobCleanup(cleanupId);
      if (archiveJob) await runBlobCleanup(archiveJob);
      if (dup.coverKey) {
        await deleteObject(dup.coverKey).catch(() => undefined);
      }

      mergedPairs.push({
        keptBookId: primary.id,
        keptTitle: primary.title,
        removedBookId: dup.id,
        removedTitle: dup.title,
      });
      removedBookIds.push(dup.id);
    }
  }

  return { mergedPairs, removedBookIds };
}
