import {
  tagsArraySchema,
  type Book,
  type BookListQuery,
  type BookListResponse,
  type ChapterDetail,
  type ChapterListResponse,
  type ConfirmCoverInput,
  type CoverPresignInput,
  type CoverPresignResponse,
  type InBookSearchResponse,
  type ReadingProgress,
  type TagCount,
  type UpdateBookInput,
  type UpdateReadingProgressInput,
} from '@folio/dto';
import { createHash, randomUUID } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import {
  bookChapters,
  books,
  bookTags,
  readingProgress,
  type BookRow,
  type ReadingProgressRow,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import {
  bookRelPathFor,
  deleteBookDir,
  openBookReadStream,
  readChapterSlice,
  resolveSafeBookPath,
  writeBookFileAtomic,
} from '../storage/local-books.js';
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
import { searchInBookBuffer } from './inbook-search.js';
import {
  countWords,
  decodeTxtBuffer,
  inferMetadata,
  normalizeTxtContent,
  parseChapters,
} from './txt-parser.js';

export type OnDuplicatePolicy = 'error' | 'replace' | 'keep';

export interface IngestNormalizedBookInput {
  userId: string;
  title?: string;
  author?: string;
  description?: string | null;
  tags?: string[];
  utf8Content: string;
  originalFilename?: string | null;
  sourceId?: string | null;
  sourceUrl?: string | null;
  existingBookId?: string;
  onDuplicate?: OnDuplicatePolicy;
  cover?: { buffer: Buffer; contentType: string } | null;
}

const CHAPTER_INSERT_BATCH = 500;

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
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toBookDto(
  row: BookRow,
  tags: string[],
  progress: ReadingProgress | null | undefined,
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
    sourceId: row.sourceId ?? null,
    sourceUrl: row.sourceUrl ?? null,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    ...(progress !== undefined ? { readingProgress: progress } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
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
    map.set(row.bookId, {
      chapterIndex: row.chapterIndex,
      scrollRatio: row.scrollRatio,
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return map;
}

function normalizeTags(rawTags: string[] | undefined): string[] {
  if (!rawTags || rawTags.length === 0) return [];
  return tagsArraySchema.parse(rawTags);
}

/**
 * Shared ingestion pipeline used by both multipart TXT uploads and Wave 2's
 * book-source sync worker. Writes UTF-8 TXT atomically to DATA_DIR, indexes
 * chapters with exact byte offsets, updates tags, and optionally uploads cover.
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
  const parsedChapters = parseChapters(normalized);
  const inferred = inferMetadata(normalized, input.originalFilename);

  const explicitTitle = input.title !== undefined ? truncateText(input.title, 200) : '';
  const explicitAuthor = input.author !== undefined ? truncateText(input.author, 120) : undefined;
  const resolvedTitle = explicitTitle || inferred.title;
  const resolvedAuthor = explicitAuthor !== undefined ? explicitAuthor : inferred.author;
  const normalizedTags = input.tags !== undefined ? normalizeTags(input.tags) : undefined;

  const db = getDb();
  const onDuplicate: OnDuplicatePolicy = input.onDuplicate ?? 'error';

  let targetBook: BookRow | undefined;
  if (input.existingBookId) {
    targetBook = await getOwnedBookRow(input.userId, input.existingBookId);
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
    }
  }

  const bookId = targetBook?.id ?? randomUUID();
  const fileRelPath = bookRelPathFor(input.userId, bookId);

  // Validate and upload optional cover before mutating DB.
  let uploadedCoverKey: string | null = null;
  if (input.cover) {
    const { mime } = validateCoverUpload(input.cover.contentType, input.cover.buffer.length);
    uploadedCoverKey = coverKeyFor(input.userId, bookId, mime);
    await putObject(uploadedCoverKey, input.cover.buffer, mime);
  }

  // Write TXT atomically to local DATA_DIR.
  await writeBookFileAtomic(fileRelPath, utf8Buffer);

  const now = new Date();
  const isSourceSync = Boolean(input.sourceId || input.sourceUrl);
  const oldCoverKey = targetBook?.coverKey ?? null;

  let savedRow: BookRow;
  try {
    savedRow = await db.transaction(async (tx) => {
      let row: BookRow | undefined;
      if (targetBook) {
        const nextTitle = explicitTitle || targetBook.title || resolvedTitle;
        const nextAuthor = explicitAuthor !== undefined ? explicitAuthor : targetBook.author;
        const nextDescription =
          input.description !== undefined ? input.description : targetBook.description;
        const nextCoverKey = uploadedCoverKey ?? targetBook.coverKey;

        const [updated] = await tx
          .update(books)
          .set({
            title: nextTitle,
            author: nextAuthor,
            description: nextDescription,
            fileRelPath,
            originalFilename:
              input.originalFilename !== undefined
                ? input.originalFilename
                : targetBook.originalFilename,
            fileSizeBytes,
            wordCount,
            chapterCount: parsedChapters.length,
            contentSha256,
            coverKey: nextCoverKey,
            sourceId: input.sourceId !== undefined ? input.sourceId : targetBook.sourceId,
            sourceUrl: input.sourceUrl !== undefined ? input.sourceUrl : targetBook.sourceUrl,
            lastSyncedAt: isSourceSync ? now : targetBook.lastSyncedAt,
            updatedAt: now,
          })
          .where(and(eq(books.id, bookId), eq(books.userId, input.userId)))
          .returning();
        row = updated;
      } else {
        const [inserted] = await tx
          .insert(books)
          .values({
            id: bookId,
            userId: input.userId,
            title: resolvedTitle,
            author: resolvedAuthor,
            description: input.description ?? null,
            format: 'txt',
            visibility: 'private',
            fileRelPath,
            originalFilename: input.originalFilename ?? null,
            fileSizeBytes,
            wordCount,
            chapterCount: parsedChapters.length,
            contentSha256,
            coverKey: uploadedCoverKey,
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

      // Replace chapters in chunks
      await tx.delete(bookChapters).where(eq(bookChapters.bookId, bookId));
      for (let i = 0; i < parsedChapters.length; i += CHAPTER_INSERT_BATCH) {
        const batch = parsedChapters.slice(i, i + CHAPTER_INSERT_BATCH);
        await tx.insert(bookChapters).values(
          batch.map((ch) => ({
            bookId,
            chapterIndex: ch.chapterIndex,
            title: ch.title,
            wordCount: ch.wordCount,
            byteOffset: ch.byteOffset,
            byteLength: ch.byteLength,
          })),
        );
      }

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
    if (!targetBook) {
      await deleteBookDir(input.userId, bookId).catch(() => undefined);
    }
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

export async function getBookDetail(userId: string, bookId: string): Promise<Book> {
  const row = await getOwnedBookRow(userId, bookId);
  const [tagsMap, progressMap] = await Promise.all([
    loadTagsForBooks([row.id]),
    loadProgressForBooks(userId, [row.id]),
  ]);
  return toBookDto(row, tagsMap.get(row.id) ?? [], progressMap.get(row.id) ?? null);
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
    if (input.title !== undefined) patch.title = truncateText(input.title, 200);
    if (input.author !== undefined) patch.author = truncateText(input.author, 120);
    if (input.description !== undefined) patch.description = input.description;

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

export async function deleteBook(userId: string, bookId: string): Promise<void> {
  const row = await getOwnedBookRow(userId, bookId);
  const deleted = await getDb()
    .delete(books)
    .where(and(eq(books.id, bookId), eq(books.userId, userId)))
    .returning({ id: books.id });
  if (deleted.length === 0) throw AppError.of(404, 'BOOK_NOT_FOUND');

  await deleteBookDir(userId, bookId).catch(() => undefined);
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
): Promise<{ stream: ReadStream; filename: string; fileSizeBytes: number }> {
  const row = await getOwnedBookRow(userId, bookId);
  const stream = await openBookReadStream(row.fileRelPath);
  const safeBase = row.title.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || row.id;
  const filename = safeBase.toLowerCase().endsWith('.txt') ? safeBase : `${safeBase}.txt`;
  return {
    stream,
    filename,
    fileSizeBytes: Number(row.fileSizeBytes),
  };
}

export async function listBookChapters(
  userId: string,
  bookId: string,
): Promise<ChapterListResponse> {
  await getOwnedBookRow(userId, bookId);
  const rows = await getDb()
    .select()
    .from(bookChapters)
    .where(eq(bookChapters.bookId, bookId))
    .orderBy(asc(bookChapters.chapterIndex));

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
  const book = await getOwnedBookRow(userId, bookId);
  const [chapter] = await getDb()
    .select()
    .from(bookChapters)
    .where(and(eq(bookChapters.bookId, bookId), eq(bookChapters.chapterIndex, chapterIndex)))
    .limit(1);
  if (!chapter) throw AppError.of(404, 'CHAPTER_NOT_FOUND');

  const content = await readChapterSlice(
    book.fileRelPath,
    Number(chapter.byteOffset),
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

export async function searchBookContent(
  userId: string,
  bookId: string,
  query: string,
  limit: number,
): Promise<InBookSearchResponse> {
  const book = await getOwnedBookRow(userId, bookId);
  const chapters = await getDb()
    .select({
      chapterIndex: bookChapters.chapterIndex,
      title: bookChapters.title,
      byteOffset: bookChapters.byteOffset,
      byteLength: bookChapters.byteLength,
    })
    .from(bookChapters)
    .where(eq(bookChapters.bookId, bookId))
    .orderBy(asc(bookChapters.chapterIndex));

  const fullPath = resolveSafeBookPath(book.fileRelPath);
  let contentBuffer: Buffer;
  try {
    contentBuffer = await readFile(fullPath);
  } catch {
    throw AppError.of(404, 'BOOK_FILE_NOT_FOUND');
  }

  const result = searchInBookBuffer(
    contentBuffer,
    chapters.map((ch) => ({
      chapterIndex: ch.chapterIndex,
      title: ch.title,
      byteOffset: Number(ch.byteOffset),
      byteLength: ch.byteLength,
    })),
    query,
    limit,
  );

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
  const [row] = await getDb()
    .insert(readingProgress)
    .values({
      userId,
      bookId,
      chapterIndex: input.chapterIndex,
      scrollRatio: input.scrollRatio,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [readingProgress.userId, readingProgress.bookId],
      set: {
        chapterIndex: input.chapterIndex,
        scrollRatio: input.scrollRatio,
        updatedAt: now,
      },
    })
    .returning();

  const dto = toReadingProgressDto(row);
  if (!dto) throw AppError.of(500, 'INTERNAL_ERROR');
  return dto;
}
