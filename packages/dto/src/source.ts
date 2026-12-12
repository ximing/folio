import { z } from 'zod';
import { isoDateSchema } from './common.js';
import { bookCategorySchema, tagsArraySchema } from './book.js';

export const sourceInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  homepage: z.string().url(),
  enabled: z.boolean(),
  builtin: z.boolean(),
  searchable: z.boolean(),
  proxyRequired: z.boolean(),
  concurrency: z.number().int().positive(),
  delay: z.number().nonnegative(),
});
export type SourceInfo = z.infer<typeof sourceInfoSchema>;

export const sourceSearchQuerySchema = z.object({
  keyword: z.string().trim().min(1).max(100),
  sources: z.union([z.string(), z.array(z.string())]).optional(),
  timeout: z.coerce.number().min(1).max(60).optional(),
  retries: z.coerce.number().int().min(0).max(5).optional(),
  budget: z.coerce.number().min(2).max(120).optional(),
});
export type SourceSearchQuery = z.infer<typeof sourceSearchQuerySchema>;

export const sourceSearchResultSchema = z.object({
  sourceId: z.string(),
  sourceName: z.string(),
  title: z.string(),
  author: z.string(),
  url: z.string().url(),
  latestChapter: z.string().nullable().optional(),
});
export type SourceSearchResult = z.infer<typeof sourceSearchResultSchema>;

export const sourceSearchErrorSchema = z.object({
  sourceId: z.string(),
  sourceName: z.string(),
  message: z.string(),
});
export type SourceSearchError = z.infer<typeof sourceSearchErrorSchema>;

export const sourceSearchResponseSchema = z.object({
  keyword: z.string(),
  results: z.array(sourceSearchResultSchema),
  errors: z.array(sourceSearchErrorSchema),
});
export type SourceSearchResponse = z.infer<typeof sourceSearchResponseSchema>;

export const syncJobStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'partial_completed',
  'failed',
  'cancelled',
  'skipped',
]);
export type SyncJobStatus = z.infer<typeof syncJobStatusSchema>;

export const syncDuplicatePolicySchema = z.enum([
  'upgrade_if_better',
  'skip_existing',
  'keep_both',
]);
export type SyncDuplicatePolicy = z.infer<typeof syncDuplicatePolicySchema>;

export const syncJobErrorCodeSchema = z.enum([
  'toc_empty',
  'rate_limited',
  'http_5xx',
  'http_4xx',
  'timeout',
  'empty_content',
  'parse_error',
  'source_unavailable',
  'cancelled',
  'unknown',
]);
export type SyncJobErrorCode = z.infer<typeof syncJobErrorCodeSchema>;

export const createSyncJobInputSchema = z.object({
  sourceId: z.string().trim().min(1).max(64).optional(),
  url: z.string().trim().url().max(1000),
  title: z.string().trim().min(1).max(200).optional(),
  author: z.string().trim().max(120).optional(),
  tags: tagsArraySchema.optional(),
  bookId: z.string().uuid().optional(),
  maxChapters: z.coerce.number().int().min(1).max(50000).optional(),
  duplicatePolicy: syncDuplicatePolicySchema.optional(),
  category: bookCategorySchema.optional(),
  batchId: z.string().uuid().optional(),
  maxRetries: z.coerce.number().int().min(0).max(10).optional(),
});
export type CreateSyncJobInput = z.infer<typeof createSyncJobInputSchema>;

export const syncJobSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  bookId: z.string().uuid().nullable(),
  batchId: z.string().uuid().nullable(),
  sourceId: z.string().nullable(),
  sourceName: z.string().nullable(),
  sourceUrl: z.string(),
  title: z.string().nullable(),
  author: z.string().nullable(),
  tags: z.array(z.string()),
  status: syncJobStatusSchema,
  duplicatePolicy: syncDuplicatePolicySchema,
  maxChapters: z.number().int().positive().nullable(),
  totalChapters: z.number().int().nonnegative(),
  fetchedChapters: z.number().int().nonnegative(),
  failedChapters: z.number().int().nonnegative(),
  attemptCount: z.number().int().nonnegative(),
  maxRetries: z.number().int().nonnegative(),
  nextRetryAt: isoDateSchema.nullable(),
  errorCode: syncJobErrorCodeSchema.nullable(),
  errorMessage: z.string().nullable(),
  errorSnippet: z.string().nullable(),
  skippedReason: z.string().nullable(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  startedAt: isoDateSchema.nullable(),
  finishedAt: isoDateSchema.nullable(),
});
export type SyncJob = z.infer<typeof syncJobSchema>;

export const syncJobListQuerySchema = z.object({
  status: syncJobStatusSchema.optional(),
  sourceId: z.string().trim().min(1).max(64).optional(),
  batchId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type SyncJobListQuery = z.infer<typeof syncJobListQuerySchema>;

export const syncJobListResponseSchema = z.object({
  items: z.array(syncJobSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});
export type SyncJobListResponse = z.infer<typeof syncJobListResponseSchema>;

export const syncJobChapterFailureSchema = z.object({
  id: z.number().int(),
  jobId: z.string().uuid(),
  bookId: z.string().uuid().nullable(),
  chapterIndex: z.number().int().nonnegative(),
  chapterTitle: z.string(),
  chapterUrl: z.string(),
  errorMessage: z.string(),
  attempts: z.number().int().nonnegative(),
  resolvedAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type SyncJobChapterFailure = z.infer<typeof syncJobChapterFailureSchema>;

export const syncJobChapterFailureListResponseSchema = z.object({
  items: z.array(syncJobChapterFailureSchema),
});
export type SyncJobChapterFailureListResponse = z.infer<
  typeof syncJobChapterFailureListResponseSchema
>;

export const retrySyncJobInputSchema = z.object({
  mode: z.enum(['resume', 'failed_chapters_only', 'full']).default('resume'),
  sourceId: z.string().trim().min(1).max(64).optional(),
  url: z.string().trim().url().max(1000).optional(),
});
export type RetrySyncJobInput = z.infer<typeof retrySyncJobInputSchema>;

export const syncBatchItemInputSchema = z
  .object({
    url: z.string().trim().url().max(1000).optional(),
    sourceId: z.string().trim().min(1).max(64).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    author: z.string().trim().max(120).optional(),
    tags: tagsArraySchema.optional(),
    category: bookCategorySchema.optional(),
    maxChapters: z.coerce.number().int().min(1).max(50000).optional(),
    duplicatePolicy: syncDuplicatePolicySchema.optional(),
  })
  .refine((item) => Boolean(item.url || item.title), {
    message: 'At least one of url or title is required',
  });
export type SyncBatchItemInput = z.infer<typeof syncBatchItemInputSchema>;

export const createSyncBatchInputSchema = z.object({
  name: z.string().trim().max(120).optional(),
  items: z.array(syncBatchItemInputSchema).min(1).max(200),
  duplicatePolicy: syncDuplicatePolicySchema.default('upgrade_if_better'),
  tags: tagsArraySchema.optional(),
  preferredSourceIds: z.array(z.string().trim().min(1).max(64)).optional(),
});
export type CreateSyncBatchInput = z.infer<typeof createSyncBatchInputSchema>;

export const syncBatchUnresolvedItemSchema = z.object({
  title: z.string(),
  author: z.string().optional(),
  reason: z.string(),
});
export type SyncBatchUnresolvedItem = z.infer<typeof syncBatchUnresolvedItemSchema>;

export const syncBatchSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  name: z.string().nullable(),
  totalItems: z.number().int().nonnegative(),
  queuedCount: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
  runningCount: z.number().int().nonnegative(),
  completedCount: z.number().int().nonnegative(),
  partialCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  unresolvedItems: z.array(syncBatchUnresolvedItemSchema),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type SyncBatch = z.infer<typeof syncBatchSchema>;

export const syncBatchDetailSchema = syncBatchSchema.extend({
  jobs: z.array(syncJobSchema),
});
export type SyncBatchDetail = z.infer<typeof syncBatchDetailSchema>;

export const syncBatchListResponseSchema = z.object({
  items: z.array(syncBatchSchema),
});
export type SyncBatchListResponse = z.infer<typeof syncBatchListResponseSchema>;
