import type { SyncBatchUnresolvedItem } from '@folio/dto';
import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }),
  displayName: varchar('display_name', { length: 64 }),
  avatarKey: varchar('avatar_key', { length: 512 }),
  sessionVersion: integer('session_version').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;

// Encrypted per-account model configuration. Never include it in user/profile responses.
export const translationSettings = pgTable('user_translation_settings', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  sealed: text('sealed').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const oidcIdentities = pgTable(
  'oidc_identities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    issuer: varchar('issuer', { length: 512 }).notNull(),
    sub: varchar('sub', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('oidc_identities_issuer_sub_uidx').on(t.issuer, t.sub),
    uniqueIndex('oidc_identities_user_issuer_uidx').on(t.userId, t.issuer),
  ],
);

export type OidcIdentityRow = typeof oidcIdentities.$inferSelect;

export const accessTokens = pgTable(
  'access_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 64 }).notNull(),
    tokenPrefix: varchar('token_prefix', { length: 24 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('access_tokens_user_id_idx').on(t.userId)],
);

export type AccessTokenRow = typeof accessTokens.$inferSelect;

export const books = pgTable(
  'books',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 200 }).notNull(),
    author: varchar('author', { length: 120 }).notNull().default(''),
    description: text('description'),
    format: varchar('format', { length: 16 }).notNull().default('txt'),
    visibility: varchar('visibility', { length: 16 }).notNull().default('private'),
    fileRelPath: varchar('file_rel_path', { length: 512 }).notNull(),
    storageDriver: varchar('storage_driver', { length: 16, enum: ['local', 's3'] }).notNull().default('local'),
    storageEncoding: varchar('storage_encoding', { length: 16, enum: ['plain', 'zstd'] }).notNull().default('plain'),
    storedSizeBytes: bigint('stored_size_bytes', { mode: 'number' }).notNull().default(0),
    originalFilename: varchar('original_filename', { length: 255 }),
    fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }).notNull().default(0),
    wordCount: integer('word_count').notNull().default(0),
    chapterCount: integer('chapter_count').notNull().default(0),
    contentSha256: varchar('content_sha256', { length: 64 }).notNull(),
    contentFingerprint: varchar('content_fingerprint', { length: 64 }),
    proseShingles: jsonb('prose_shingles').$type<string[]>().notNull().default([]),
    coverKey: varchar('cover_key', { length: 512 }),
    category: varchar('category', { length: 32 }),
    rawCategory: varchar('raw_category', { length: 64 }),
    categoryLocked: boolean('category_locked').notNull().default(false),
    serialStatus: varchar('serial_status', { length: 16 }).notNull().default('unknown'),
    normTitle: varchar('norm_title', { length: 200 }).notNull().default(''),
    normAuthor: varchar('norm_author', { length: 120 }).notNull().default(''),
    missingChapterCount: integer('missing_chapter_count').notNull().default(0),
    sourceId: varchar('source_id', { length: 64 }),
    sourceUrl: varchar('source_url', { length: 1000 }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    lastRefreshQueuedAt: timestamp('last_refresh_queued_at', { withTimezone: true }),
    lastRepairQueuedAt: timestamp('last_repair_queued_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('books_user_updated_idx').on(t.userId, t.updatedAt.desc()),
    index('books_user_sha256_idx').on(t.userId, t.contentSha256),
    index('books_user_fingerprint_idx').on(t.userId, t.contentFingerprint),
    index('books_user_category_idx').on(t.userId, t.category),
    index('books_user_norm_identity_idx').on(t.userId, t.normTitle, t.normAuthor),
  ],
);

export type BookRow = typeof books.$inferSelect;
export type NewBookRow = typeof books.$inferInsert;

// A retired revision must stay addressable even after the book or user is removed.
export const bookBlobCleanup = pgTable(
  'book_blob_cleanup',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull(),
    bookId: uuid('book_id').notNull(),
    storageDriver: varchar('storage_driver', { length: 16, enum: ['local', 's3'] }).notNull(),
    fileRelPath: varchar('file_rel_path', { length: 512 }).notNull(),
    runAfter: timestamp('run_after', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('book_blob_cleanup_run_after_idx').on(t.runAfter),
    index('book_blob_cleanup_book_id_idx').on(t.bookId),
  ],
);

export const bookSources = pgTable(
  'book_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceId: varchar('source_id', { length: 64 }),
    sourceName: varchar('source_name', { length: 120 }),
    sourceUrl: varchar('source_url', { length: 1000 }).notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    lastChapterCount: integer('last_chapter_count'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('book_sources_user_url_uidx').on(t.userId, t.sourceUrl),
    index('book_sources_book_id_idx').on(t.bookId),
  ],
);

export type BookSourceRow = typeof bookSources.$inferSelect;

export const bookTags = pgTable(
  'book_tags',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tag: varchar('tag', { length: 32 }).notNull(),
    tagLower: varchar('tag_lower', { length: 32 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.bookId, t.tagLower] }),
    index('book_tags_user_tag_lower_idx').on(t.userId, t.tagLower),
  ],
);

export type BookTagRow = typeof bookTags.$inferSelect;

export const bookChapters = pgTable(
  'book_chapters',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    chapterIndex: integer('chapter_index').notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    wordCount: integer('word_count').notNull().default(0),
    byteOffset: bigint('byte_offset', { mode: 'number' }).notNull(),
    byteLength: integer('byte_length').notNull(),
  },
  (t) => [uniqueIndex('book_chapters_book_index_uidx').on(t.bookId, t.chapterIndex)],
);

export type BookChapterRow = typeof bookChapters.$inferSelect;

export const bookTranslationPreferences = pgTable(
  'book_translation_preferences',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
    mode: varchar('mode', { length: 16 }).notNull().default('original'),
    sourceLanguage: varchar('source_language', { length: 16 }).notNull().default('zh'),
    targetLanguage: varchar('target_language', { length: 16 }).notNull().default('en'),
    cacheVersion: uuid('cache_version').notNull().defaultRandom(),
    storageDriver: varchar('storage_driver', { length: 16 }).notNull().default('local'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookId] })],
);

export const readingProgress = pgTable(
  'reading_progress',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    chapterIndex: integer('chapter_index').notNull().default(0),
    paragraphIndex: integer('paragraph_index'),
    paragraphOffset: integer('paragraph_offset'),
    scrollRatio: doublePrecision('scroll_ratio').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookId] })],
);

export type ReadingProgressRow = typeof readingProgress.$inferSelect;

export const syncBatches = pgTable(
  'sync_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 120 }),
    totalItems: integer('total_items').notNull().default(0),
    unresolvedItemsJson: jsonb('unresolved_items_json')
      .$type<SyncBatchUnresolvedItem[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('sync_batches_user_created_idx').on(t.userId, t.createdAt.desc())],
);

export type SyncBatchRow = typeof syncBatches.$inferSelect;

export const syncJobs = pgTable(
  'sync_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id').references(() => books.id, { onDelete: 'set null' }),
    // book_id becomes NULL on deletion. Preserve the original intent across retries.
    targeted: boolean('targeted').notNull().default(false),
    autoRefresh: boolean('auto_refresh').notNull().default(false),
    repairMissing: boolean('repair_missing').notNull().default(false),
    batchId: uuid('batch_id').references(() => syncBatches.id, { onDelete: 'set null' }),
    sourceId: varchar('source_id', { length: 64 }),
    sourceName: varchar('source_name', { length: 120 }),
    sourceUrl: varchar('source_url', { length: 1000 }).notNull(),
    title: varchar('title', { length: 200 }),
    author: varchar('author', { length: 120 }),
    category: varchar('category', { length: 32 }),
    tagsJson: jsonb('tags_json').$type<string[]>().notNull().default([]),
    duplicatePolicy: varchar('duplicate_policy', { length: 24 })
      .notNull()
      .default('upgrade_if_better'),
    maxChapters: integer('max_chapters'),
    status: varchar('status', { length: 24 }).notNull().default('pending'),
    totalChapters: integer('total_chapters').notNull().default(0),
    fetchedChapters: integer('fetched_chapters').notNull().default(0),
    failedChapters: integer('failed_chapters').notNull().default(0),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxRetries: integer('max_retries').notNull().default(3),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    errorCode: varchar('error_code', { length: 32 }),
    errorMessage: text('error_message'),
    errorSnippet: text('error_snippet'),
    skippedReason: text('skipped_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('sync_jobs_user_created_idx').on(t.userId, t.createdAt.desc()),
    index('sync_jobs_status_created_idx').on(t.status, t.createdAt),
    index('sync_jobs_batch_id_idx').on(t.batchId),
    index('sync_jobs_status_retry_idx').on(t.status, t.nextRetryAt, t.createdAt),
  ],
);

export type SyncJobRow = typeof syncJobs.$inferSelect;

export const syncJobChapterFailures = pgTable(
  'sync_job_chapter_failures',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => syncJobs.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id').references(() => books.id, { onDelete: 'set null' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    chapterIndex: integer('chapter_index').notNull(),
    chapterTitle: varchar('chapter_title', { length: 255 }).notNull(),
    chapterUrl: varchar('chapter_url', { length: 1000 }).notNull(),
    errorMessage: text('error_message').notNull(),
    attempts: integer('attempts').notNull().default(1),
    isPermanent: boolean('is_permanent').notNull().default(false),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('sync_job_chapter_failures_job_idx_uidx').on(t.jobId, t.chapterIndex),
    index('sync_job_chapter_failures_book_idx').on(t.bookId, t.resolvedAt),
  ],
);

export type SyncJobChapterFailureRow = typeof syncJobChapterFailures.$inferSelect;

export const catalogCrawlStates = pgTable(
  'catalog_crawl_states',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceId: varchar('source_id', { length: 64 }).notNull(),
    sourceName: varchar('source_name', { length: 120 }),
    feedKey: varchar('feed_key', { length: 64 }).notNull(),
    label: varchar('label', { length: 120 }).notNull(),
    tier: integer('tier').notNull().default(2),
    startUrl: varchar('start_url', { length: 1000 }).notNull(),
    currentUrl: varchar('current_url', { length: 1000 }),
    pagesCrawled: integer('pages_crawled').notNull().default(0),
    entriesDiscovered: integer('entries_discovered').notNull().default(0),
    newEntriesCount: integer('new_entries_count').notNull().default(0),
    status: varchar('status', { length: 24 }).notNull().default('active'),
    autoEnqueue: boolean('auto_enqueue').notNull().default(true),
    lastError: text('last_error'),
    lastCrawledAt: timestamp('last_crawled_at', { withTimezone: true }),
    nextCrawlAt: timestamp('next_crawl_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('catalog_crawl_states_user_source_feed_uidx').on(t.userId, t.sourceId, t.feedKey),
    index('catalog_crawl_states_status_next_idx').on(t.status, t.nextCrawlAt),
  ],
);

export type CatalogCrawlStateRow = typeof catalogCrawlStates.$inferSelect;

export const catalogEntries = pgTable(
  'catalog_entries',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceId: varchar('source_id', { length: 64 }).notNull(),
    sourceName: varchar('source_name', { length: 120 }),
    feedKey: varchar('feed_key', { length: 64 }).notNull(),
    tier: integer('tier').notNull().default(2),
    sourceUrl: varchar('source_url', { length: 1000 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    author: varchar('author', { length: 120 }).notNull().default(''),
    normTitle: varchar('norm_title', { length: 200 }).notNull(),
    normAuthor: varchar('norm_author', { length: 120 }).notNull().default(''),
    rawCategory: varchar('raw_category', { length: 64 }),
    category: varchar('category', { length: 32 }),
    serialStatus: varchar('serial_status', { length: 16 }).notNull().default('unknown'),
    latestChapter: varchar('latest_chapter', { length: 255 }),
    rankPosition: integer('rank_position').notNull().default(0),
    status: varchar('status', { length: 24 }).notNull().default('discovered'),
    linkedBookId: uuid('linked_book_id').references(() => books.id, { onDelete: 'set null' }),
    lastJobId: uuid('last_job_id').references(() => syncJobs.id, { onDelete: 'set null' }),
    discoveredAt: timestamp('discovered_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('catalog_entries_user_source_url_uidx').on(t.userId, t.sourceUrl),
    index('catalog_entries_user_norm_idx').on(t.userId, t.normTitle, t.normAuthor),
    index('catalog_entries_user_pick_idx').on(
      t.userId,
      t.sourceId,
      t.status,
      t.tier,
      t.rankPosition,
    ),
  ],
);

export type CatalogEntryRow = typeof catalogEntries.$inferSelect;

// One clientEventId can cross local midnight. dedupKey is the retry identity of each stored piece.
export const readingSessions = pgTable(
  'reading_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    clientEventId: varchar('client_event_id', { length: 36 }).notNull(),
    dedupKey: varchar('dedup_key', { length: 64 }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }).notNull(),
    timeZone: varchar('time_zone', { length: 64 }).notNull(),
    localDate: varchar('local_date', { length: 10 }).notNull(),
    activeSeconds: integer('active_seconds').notNull(),
    chapterIndex: integer('chapter_index').notNull(),
    paragraphIndex: integer('paragraph_index'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('reading_sessions_user_dedup_uidx').on(t.userId, t.dedupKey),
    index('reading_sessions_user_day_idx').on(t.userId, t.localDate),
    index('reading_sessions_user_book_day_idx').on(t.userId, t.bookId, t.localDate),
  ],
);

export type ReadingSessionRow = typeof readingSessions.$inferSelect;

export const characterExtracts = pgTable(
  'character_extracts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    chapterIndex: integer('chapter_index').notNull(),
    paragraphStart: integer('paragraph_start').notNull(),
    paragraphEnd: integer('paragraph_end').notNull(),
    contentSha256: varchar('content_sha256', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('character_extracts_span_uidx').on(
      t.userId,
      t.bookId,
      t.chapterIndex,
      t.paragraphStart,
      t.paragraphEnd,
      t.contentSha256,
    ),
    index('character_extracts_user_book_idx').on(t.userId, t.bookId, t.chapterIndex),
  ],
);

export type CharacterExtractRow = typeof characterExtracts.$inferSelect;

export const characterMentions = pgTable(
  'character_mentions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    extractId: uuid('extract_id')
      .notNull()
      .references(() => characterExtracts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    chapterIndex: integer('chapter_index').notNull(),
    paragraphIndex: integer('paragraph_index').notNull(),
    name: varchar('name', { length: 40 }).notNull(),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    summary: text('summary').notNull().default(''),
    excerpts: jsonb('excerpts').$type<{ paragraphIndex: number; text: string }[]>().notNull().default([]),
  },
  (t) => [
    index('character_mentions_user_book_pos_idx').on(
      t.userId,
      t.bookId,
      t.chapterIndex,
      t.paragraphIndex,
    ),
  ],
);

export type CharacterMentionRow = typeof characterMentions.$inferSelect;

export const characterRelations = pgTable(
  'character_relations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    extractId: uuid('extract_id')
      .notNull()
      .references(() => characterExtracts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    chapterIndex: integer('chapter_index').notNull(),
    paragraphIndex: integer('paragraph_index').notNull(),
    fromName: varchar('from_name', { length: 40 }).notNull(),
    toName: varchar('to_name', { length: 40 }).notNull(),
    label: varchar('label', { length: 40 }).notNull(),
    description: text('description').notNull().default(''),
    excerpt: text('excerpt').notNull().default(''),
  },
  (t) => [
    index('character_relations_user_book_pos_idx').on(
      t.userId,
      t.bookId,
      t.chapterIndex,
      t.paragraphIndex,
    ),
  ],
);

export type CharacterRelationRow = typeof characterRelations.$inferSelect;
