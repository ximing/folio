import { z } from 'zod';
import { isoDateSchema } from './common.js';
import { tagsArraySchema } from './book.js';

export const sourceInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  homepage: z.string().url(),
  enabled: z.boolean(),
  builtin: z.boolean(),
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
  'failed',
  'cancelled',
]);
export type SyncJobStatus = z.infer<typeof syncJobStatusSchema>;

export const createSyncJobInputSchema = z.object({
  sourceId: z.string().trim().min(1).max(64).optional(),
  url: z.string().trim().url().max(1000),
  title: z.string().trim().min(1).max(200).optional(),
  author: z.string().trim().max(120).optional(),
  tags: tagsArraySchema.optional(),
  bookId: z.string().uuid().optional(),
  maxChapters: z.coerce.number().int().min(1).max(50000).optional(),
});
export type CreateSyncJobInput = z.infer<typeof createSyncJobInputSchema>;

export const syncJobSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  bookId: z.string().uuid().nullable(),
  sourceId: z.string().nullable(),
  sourceName: z.string().nullable(),
  sourceUrl: z.string(),
  title: z.string().nullable(),
  author: z.string().nullable(),
  tags: z.array(z.string()),
  status: syncJobStatusSchema,
  totalChapters: z.number().int().nonnegative(),
  fetchedChapters: z.number().int().nonnegative(),
  failedChapters: z.number().int().nonnegative(),
  errorMessage: z.string().nullable(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  startedAt: isoDateSchema.nullable(),
  finishedAt: isoDateSchema.nullable(),
});
export type SyncJob = z.infer<typeof syncJobSchema>;

export const syncJobListResponseSchema = z.object({
  items: z.array(syncJobSchema),
});
export type SyncJobListResponse = z.infer<typeof syncJobListResponseSchema>;
