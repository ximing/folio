import { and, eq } from 'drizzle-orm';
import { books, type BookRow } from '../db/schema.js';

export function revisionMatches(book: BookRow) {
  return and(
    eq(books.id, book.id),
    eq(books.userId, book.userId),
    eq(books.storageDriver, book.storageDriver),
    eq(books.fileRelPath, book.fileRelPath),
    eq(books.contentSha256, book.contentSha256),
    eq(books.chapterCount, book.chapterCount),
    eq(books.fileSizeBytes, book.fileSizeBytes),
  )!;
}
