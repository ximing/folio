import { z } from 'zod';
import { isoDateSchema } from './common.js';

export const bookFormatSchema = z.enum(['txt']);
export type BookFormat = z.infer<typeof bookFormatSchema>;

export const bookVisibilitySchema = z.enum(['private', 'public']);
export type BookVisibility = z.infer<typeof bookVisibilitySchema>;

export const BOOK_CATEGORIES = [
  '玄幻奇幻',
  '仙侠修真',
  '都市现实',
  '科幻未来',
  '历史军事',
  '悬疑灵异',
  '游戏竞技',
  '武侠',
  '轻小说',
  '言情女频',
  '传统文学',
  '其他',
] as const;
export const bookCategorySchema = z.enum(BOOK_CATEGORIES);
export type BookCategory = z.infer<typeof bookCategorySchema>;

export const BOOK_SERIAL_STATUSES = ['ongoing', 'completed', 'unknown'] as const;
export const bookSerialStatusSchema = z.enum(BOOK_SERIAL_STATUSES);
export type BookSerialStatus = z.infer<typeof bookSerialStatusSchema>;

export const bookSourceLinkSchema = z.object({
  id: z.string().uuid(),
  sourceId: z.string().nullable(),
  sourceName: z.string().nullable(),
  sourceUrl: z.string(),
  isPrimary: z.boolean(),
  lastChapterCount: z.number().int().nonnegative().nullable(),
  lastSyncedAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
});
export type BookSourceLink = z.infer<typeof bookSourceLinkSchema>;

export const tagNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(32);

export const tagsArraySchema = z
  .array(tagNameSchema)
  .max(20)
  .transform((arr) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      const cleaned = item.trim();
      if (!cleaned) continue;
      const lower = cleaned.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(cleaned);
    }
    return out;
  });

export const readingProgressSchema = z.object({
  chapterIndex: z.number().int().min(0),
  // Source text coordinates survive changes to font, paper size and bilingual layout.
  paragraphIndex: z.number().int().min(0).max(2147483647).optional(),
  paragraphOffset: z.number().int().min(0).max(2147483647).optional(),
  scrollRatio: z.number().min(0).max(1),
  updatedAt: isoDateSchema,
});
export type ReadingProgress = z.infer<typeof readingProgressSchema>;

export const bookSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  title: z.string().min(1).max(200),
  author: z.string().max(120),
  description: z.string().max(4000).nullable(),
  format: bookFormatSchema,
  visibility: bookVisibilitySchema,
  fileSizeBytes: z.number().int().nonnegative(),
  wordCount: z.number().int().nonnegative(),
  chapterCount: z.number().int().nonnegative(),
  contentSha256: z.string(),
  originalFilename: z.string().nullable(),
  coverKey: z.string().nullable(),
  coverUrl: z.string().url().nullable(),
  tags: z.array(z.string()),
  category: bookCategorySchema.nullable(),
  rawCategory: z.string().nullable(),
  categoryLocked: z.boolean(),
  serialStatus: bookSerialStatusSchema,
  missingChapterCount: z.number().int().nonnegative(),
  sourceId: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  lastSyncedAt: isoDateSchema.nullable(),
  sources: z.array(bookSourceLinkSchema).optional(),
  readingProgress: readingProgressSchema.nullable().optional(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type Book = z.infer<typeof bookSchema>;

export const bookDetailSchema = bookSchema.extend({
  sources: z.array(bookSourceLinkSchema).default([]),
});
export type BookDetail = z.infer<typeof bookDetailSchema>;

export const bookSortSchema = z.enum([
  'updated_desc',
  'created_desc',
  'title_asc',
  'last_read_desc',
]);
export type BookSort = z.infer<typeof bookSortSchema>;

export const bookListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  title: z.string().trim().max(200).optional(),
  author: z.string().trim().max(120).optional(),
  tag: z.string().trim().max(32).optional(),
  tags: z.union([z.string(), z.array(z.string())]).optional(),
  category: z.union([bookCategorySchema, z.literal('uncategorized')]).optional(),
  serialStatus: bookSerialStatusSchema.optional(),
  hasMissingChapters: z.preprocess(
    (v) => (v === 'true' ? true : v === 'false' ? false : v),
    z.boolean().optional(),
  ),
  sort: bookSortSchema.default('updated_desc'),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  offset: z.coerce.number().int().min(0).default(0),
});
export type BookListQuery = z.infer<typeof bookListQuerySchema>;

export const bookListResponseSchema = z.object({
  items: z.array(bookSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type BookListResponse = z.infer<typeof bookListResponseSchema>;

export const updateBookInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  author: z.string().trim().max(120).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  tags: tagsArraySchema.optional(),
  category: bookCategorySchema.nullable().optional(),
  serialStatus: bookSerialStatusSchema.optional(),
});
export type UpdateBookInput = z.infer<typeof updateBookInputSchema>;

export const chapterSummarySchema = z.object({
  index: z.number().int().min(0),
  title: z.string(),
  wordCount: z.number().int().nonnegative(),
  byteOffset: z.number().int().nonnegative(),
  byteLength: z.number().int().nonnegative(),
});
export type ChapterSummary = z.infer<typeof chapterSummarySchema>;

export const chapterListResponseSchema = z.object({
  bookId: z.string().uuid(),
  total: z.number().int().nonnegative(),
  chapters: z.array(chapterSummarySchema),
});
export type ChapterListResponse = z.infer<typeof chapterListResponseSchema>;

export const chapterDetailSchema = z.object({
  bookId: z.string().uuid(),
  index: z.number().int().min(0),
  title: z.string(),
  content: z.string(),
  wordCount: z.number().int().nonnegative(),
  prevIndex: z.number().int().min(0).nullable(),
  nextIndex: z.number().int().min(0).nullable(),
  totalChapters: z.number().int().nonnegative(),
});
export type ChapterDetail = z.infer<typeof chapterDetailSchema>;

export const inBookSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type InBookSearchQuery = z.infer<typeof inBookSearchQuerySchema>;

export const inBookSearchMatchSchema = z.object({
  chapterIndex: z.number().int().min(0),
  chapterTitle: z.string(),
  snippet: z.string(),
  matchCount: z.number().int().positive(),
});
export type InBookSearchMatch = z.infer<typeof inBookSearchMatchSchema>;

export const inBookSearchResponseSchema = z.object({
  bookId: z.string().uuid(),
  query: z.string(),
  totalMatches: z.number().int().nonnegative(),
  truncated: z.boolean(),
  matches: z.array(inBookSearchMatchSchema),
});
export type InBookSearchResponse = z.infer<typeof inBookSearchResponseSchema>;

export const updateReadingProgressInputSchema = z.object({
  chapterIndex: z.number().int().min(0),
  // Source text coordinates survive changes to font, paper size and bilingual layout.
  paragraphIndex: z.number().int().min(0).max(2147483647).optional(),
  paragraphOffset: z.number().int().min(0).max(2147483647).optional(),
  scrollRatio: z.number().min(0).max(1).default(0),
});
export type UpdateReadingProgressInput = z.infer<typeof updateReadingProgressInputSchema>;

export const tagCountSchema = z.object({
  name: z.string(),
  count: z.number().int().nonnegative(),
});
export type TagCount = z.infer<typeof tagCountSchema>;

export const categoryCountSchema = z.object({
  category: z.string(),
  count: z.number().int().nonnegative(),
});
export type CategoryCount = z.infer<typeof categoryCountSchema>;

export const coverPresignInputSchema = z.object({
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  sizeBytes: z.number().int().positive().max(10 * 1024 * 1024),
});
export type CoverPresignInput = z.infer<typeof coverPresignInputSchema>;

export const coverPresignResponseSchema = z.object({
  uploadUrl: z.string().url(),
  key: z.string(),
  expiresIn: z.number().int().positive(),
});
export type CoverPresignResponse = z.infer<typeof coverPresignResponseSchema>;

export const confirmCoverInputSchema = z.object({
  key: z.string().min(1).max(512),
});
export type ConfirmCoverInput = z.infer<typeof confirmCoverInputSchema>;

export const dedupMergedPairSchema = z.object({
  keptBookId: z.string().uuid(),
  keptTitle: z.string(),
  removedBookId: z.string().uuid(),
  removedTitle: z.string(),
});
export type DedupMergedPair = z.infer<typeof dedupMergedPairSchema>;

export const dedupBooksResponseSchema = z.object({
  mergedPairs: z.array(dedupMergedPairSchema),
  removedBookIds: z.array(z.string().uuid()),
});
export type DedupBooksResponse = z.infer<typeof dedupBooksResponseSchema>;
