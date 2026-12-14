import {
  BOOK_CATEGORIES,
  BOOK_SERIAL_STATUSES,
  type BookCategory,
  type BookSerialStatus,
  type CatalogCrawlState,
  type CatalogCrawlStatus,
  type CatalogEntry,
  type CatalogEntryListQuery,
  type CatalogEntryListResponse,
  type CatalogEntryStatus,
  type CatalogFeedInfo,
  type CatalogSummary,
  type StartCatalogCrawlInput,
  type UpdateCatalogCrawlInput,
} from '@folio/dto';
import { normalizeCategory, normalizeSerialStatus } from '@folio/source-engine';
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { upsertBookSourceLink } from '../books/books.service.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import {
  books,
  catalogCrawlStates,
  catalogEntries,
  syncJobs,
  type CatalogCrawlStateRow,
  type CatalogEntryRow,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import { checkStorageBudget } from './storage-budget.js';
import { checkDataDirDiskSpace } from '../storage/disk.js';
import { loadAvailableSources } from './sources.service.js';

const BOOK_CATEGORY_SET = new Set<string>(BOOK_CATEGORIES);
const BOOK_SERIAL_STATUS_SET = new Set<string>(BOOK_SERIAL_STATUSES);

const HIGH_QUALITY_CATEGORY_SOURCES = new Set<string>([
  'suduguu',
  'shuhaige',
  'd8zw',
  'xbiquge-info',
  'fsshu',
]);

const NOISY_CATEGORY_SOURCES = new Set<string>(['biquge365', 'bqg-info']);

export function getSourceCategoryWeight(sourceId: string | null | undefined): number {
  if (!sourceId) return 1;
  if (HIGH_QUALITY_CATEGORY_SOURCES.has(sourceId)) return 2;
  if (NOISY_CATEGORY_SOURCES.has(sourceId)) return 1;
  return 1;
}

const VALID_CRAWL_STATUSES = new Set<CatalogCrawlStatus>([
  'active',
  'paused',
  'completed',
  'error',
]);

const VALID_ENTRY_STATUSES = new Set<CatalogEntryStatus>([
  'discovered',
  'queued',
  'synced',
  'duplicate_skipped',
  'failed',
]);

function toBookCategory(value: string | null | undefined): BookCategory | null {
  if (!value) return null;
  return BOOK_CATEGORY_SET.has(value) ? (value as BookCategory) : null;
}

function toBookSerialStatus(value: string | null | undefined): BookSerialStatus {
  if (!value) return 'unknown';
  return BOOK_SERIAL_STATUS_SET.has(value) ? (value as BookSerialStatus) : 'unknown';
}

function toCrawlStatus(value: string): CatalogCrawlStatus {
  return VALID_CRAWL_STATUSES.has(value as CatalogCrawlStatus)
    ? (value as CatalogCrawlStatus)
    : 'error';
}

function toEntryStatus(value: string): CatalogEntryStatus {
  return VALID_ENTRY_STATUSES.has(value as CatalogEntryStatus)
    ? (value as CatalogEntryStatus)
    : 'discovered';
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function toCatalogCrawlStateDto(row: CatalogCrawlStateRow): CatalogCrawlState {
  const tier = Math.min(3, Math.max(1, row.tier));
  return {
    id: row.id,
    userId: row.userId,
    sourceId: row.sourceId,
    sourceName: row.sourceName ?? null,
    feedKey: row.feedKey,
    label: row.label,
    tier,
    startUrl: row.startUrl,
    currentUrl: row.currentUrl ?? null,
    pagesCrawled: row.pagesCrawled,
    entriesDiscovered: row.entriesDiscovered,
    newEntriesCount: row.newEntriesCount,
    status: toCrawlStatus(row.status),
    autoEnqueue: row.autoEnqueue,
    lastError: row.lastError ?? null,
    lastCrawledAt: row.lastCrawledAt ? row.lastCrawledAt.toISOString() : null,
    nextCrawlAt: row.nextCrawlAt ? row.nextCrawlAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCatalogEntryDto(row: CatalogEntryRow): CatalogEntry {
  return {
    id: Number(row.id),
    sourceId: row.sourceId,
    sourceName: row.sourceName ?? null,
    feedKey: row.feedKey,
    tier: row.tier,
    sourceUrl: row.sourceUrl,
    title: row.title,
    author: row.author,
    normTitle: row.normTitle,
    normAuthor: row.normAuthor,
    rawCategory: row.rawCategory ?? null,
    category: toBookCategory(row.category),
    serialStatus: toBookSerialStatus(row.serialStatus),
    latestChapter: row.latestChapter ?? null,
    rankPosition: row.rankPosition,
    status: toEntryStatus(row.status),
    linkedBookId: row.linkedBookId ?? null,
    lastJobId: row.lastJobId ?? null,
    discoveredAt: row.discoveredAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface CatalogServiceOptions {
  customSourcesDir?: string;
  diskCheckFn?: typeof checkDataDirDiskSpace;
}

export function listCatalogFeeds(opts?: { customSourcesDir?: string }): CatalogFeedInfo[] {
  const sources = loadAvailableSources(opts?.customSourcesDir);
  const feeds: CatalogFeedInfo[] = [];

  for (const source of sources) {
    if (!source.enabled || !source.catalogs || source.catalogs.length === 0) {
      continue;
    }
    for (const feed of source.catalogs) {
      feeds.push({
        key: feed.key,
        sourceId: source.id,
        sourceName: source.name,
        label: feed.label,
        tier: feed.tier,
        startUrl: feed.url,
        defaultCategory: feed.defaultCategory ? normalizeCategory(feed.defaultCategory) : null,
        ...(feed.defaultStatus
          ? { defaultStatus: normalizeSerialStatus(feed.defaultStatus) }
          : {}),
      });
    }
  }

  feeds.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    const srcCmp = a.sourceId.localeCompare(b.sourceId);
    if (srcCmp !== 0) return srcCmp;
    return a.key.localeCompare(b.key);
  });

  return feeds;
}

export async function getCatalogSummary(
  userId: string,
  opts?: { diskCheckFn?: typeof checkDataDirDiskSpace },
): Promise<CatalogSummary> {
  const db = getDb();
  const diskCheckFn = opts?.diskCheckFn ?? checkDataDirDiskSpace;

  const [[statsRow], feedRows, disk, budget, [jobs]] = await Promise.all([
    db
      .select({
        totalEntries: sql<number>`count(*)::int`,
        uniqueBooks: sql<number>`count(distinct (${catalogEntries.normTitle}, ${catalogEntries.normAuthor}))::int`,
        discoveredCount: sql<number>`count(*) filter (where ${catalogEntries.status} = 'discovered')::int`,
        queuedCount: sql<number>`count(*) filter (where ${catalogEntries.status} = 'queued')::int`,
        syncedCount: sql<number>`count(*) filter (where ${catalogEntries.status} = 'synced')::int`,
        duplicateSkippedCount: sql<number>`count(*) filter (where ${catalogEntries.status} = 'duplicate_skipped')::int`,
        failedCount: sql<number>`count(*) filter (where ${catalogEntries.status} = 'failed')::int`,
      })
      .from(catalogEntries)
      .where(eq(catalogEntries.userId, userId)),
    db
      .select()
      .from(catalogCrawlStates)
      .where(eq(catalogCrawlStates.userId, userId))
      .orderBy(
        asc(catalogCrawlStates.tier),
        asc(catalogCrawlStates.sourceId),
        asc(catalogCrawlStates.feedKey),
      ),
    diskCheckFn(),
    checkStorageBudget(userId),
    db.select({
      activeRepairs: sql<number>`count(*) filter (where ${syncJobs.repairMissing})::int`,
      activeRefreshes: sql<number>`count(*) filter (where ${syncJobs.targeted} and not ${syncJobs.repairMissing})::int`,
    }).from(syncJobs).where(and(
      eq(syncJobs.userId, userId), isNotNull(syncJobs.bookId),
      inArray(syncJobs.status, ['pending', 'running']),
    )),
  ]);

  const feeds = feedRows.map(toCatalogCrawlStateDto);
  const activeFeeds = feeds.filter((f) => f.status === 'active').length;

  return {
    totalEntries: Number(statsRow?.totalEntries ?? 0),
    uniqueBooks: Number(statsRow?.uniqueBooks ?? 0),
    discoveredCount: Number(statsRow?.discoveredCount ?? 0),
    queuedCount: Number(statsRow?.queuedCount ?? 0),
    syncedCount: Number(statsRow?.syncedCount ?? 0),
    duplicateSkippedCount: Number(statsRow?.duplicateSkippedCount ?? 0),
    failedCount: Number(statsRow?.failedCount ?? 0),
    diskFreeBytes: disk.freeBytes,
    diskMinFreeBytes: disk.minFreeBytes,
    diskSafetyPaused: disk.lowSpace,
    ...budget,
    activeRepairs: jobs?.activeRepairs ?? 0,
    activeRefreshes: jobs?.activeRefreshes ?? 0,
    autoRepairEnabled: config.SYNC_AUTO_REPAIR_ENABLED,
    autoRefreshEnabled: config.SYNC_AUTO_REFRESH_ENABLED,
    activeFeeds,
    feeds,
  };
}

export async function startCatalogCrawls(
  userId: string,
  input: StartCatalogCrawlInput,
  opts?: CatalogServiceOptions,
): Promise<CatalogSummary> {
  const sources = loadAvailableSources(opts?.customSourcesDir);
  const sourceFilter =
    input.sourceIds && input.sourceIds.length > 0 ? new Set(input.sourceIds) : null;
  const feedFilter =
    input.feedKeys && input.feedKeys.length > 0 ? new Set(input.feedKeys) : null;
  const maxTier = input.maxTier ?? 2;
  const autoEnqueue = input.autoEnqueue ?? true;

  const db = getDb();
  const now = new Date();

  for (const source of sources) {
    if (!source.enabled || !source.catalogs || source.catalogs.length === 0) {
      continue;
    }
    if (sourceFilter && !sourceFilter.has(source.id)) {
      continue;
    }

    for (const feed of source.catalogs) {
      if (feed.tier > maxTier) {
        continue;
      }
      if (feedFilter && !feedFilter.has(feed.key)) {
        continue;
      }

      await db
        .insert(catalogCrawlStates)
        .values({
          userId,
          sourceId: source.id,
          sourceName: source.name,
          feedKey: feed.key,
          label: feed.label,
          tier: feed.tier,
          startUrl: feed.url,
          currentUrl: feed.url,
          status: 'active',
          autoEnqueue,
          lastError: null,
          nextCrawlAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            catalogCrawlStates.userId,
            catalogCrawlStates.sourceId,
            catalogCrawlStates.feedKey,
          ],
          set: {
            sourceName: source.name,
            label: feed.label,
            tier: feed.tier,
            startUrl: feed.url,
            status: sql`CASE WHEN ${catalogCrawlStates.status} = 'completed' THEN 'completed' ELSE 'active' END`,
            currentUrl: sql`CASE WHEN ${catalogCrawlStates.status} = 'completed' THEN ${catalogCrawlStates.currentUrl} ELSE COALESCE(${catalogCrawlStates.currentUrl}, ${feed.url}) END`,
            autoEnqueue,
            lastError: null,
            nextCrawlAt: null,
            updatedAt: now,
          },
        });
    }
  }

  return getCatalogSummary(userId, { diskCheckFn: opts?.diskCheckFn });
}

export async function pauseAllCatalogCrawls(
  userId: string,
  opts?: { diskCheckFn?: typeof checkDataDirDiskSpace },
): Promise<CatalogSummary> {
  const db = getDb();
  const now = new Date();
  await db
    .update(catalogCrawlStates)
    .set({
      status: 'paused',
      updatedAt: now,
    })
    .where(and(eq(catalogCrawlStates.userId, userId), eq(catalogCrawlStates.status, 'active')));

  return getCatalogSummary(userId, opts);
}

export async function updateCatalogCrawl(
  userId: string,
  crawlId: string,
  input: UpdateCatalogCrawlInput,
): Promise<CatalogCrawlState> {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(catalogCrawlStates)
    .where(and(eq(catalogCrawlStates.id, crawlId), eq(catalogCrawlStates.userId, userId)))
    .limit(1);

  if (!existing) {
    throw AppError.of(404, 'CATALOG_CRAWL_NOT_FOUND');
  }

  const now = new Date();
  const patch: Partial<typeof catalogCrawlStates.$inferInsert> = {
    updatedAt: now,
  };

  if (input.autoEnqueue !== undefined) {
    patch.autoEnqueue = input.autoEnqueue;
  }

  if (input.resetCursor === true) {
    patch.currentUrl = existing.startUrl;
    patch.pagesCrawled = 0;
    patch.lastError = null;
    patch.nextCrawlAt = null;
    if (input.status === undefined && existing.status === 'completed') {
      patch.status = 'active';
    }
  }

  if (input.status !== undefined) {
    patch.status = input.status;
    if (input.status === 'active') {
      patch.lastError = null;
      patch.nextCrawlAt = null;
      if (!existing.currentUrl && input.resetCursor !== true) {
        patch.currentUrl = existing.startUrl;
      }
    }
  }

  const [updated] = await db
    .update(catalogCrawlStates)
    .set(patch)
    .where(and(eq(catalogCrawlStates.id, crawlId), eq(catalogCrawlStates.userId, userId)))
    .returning();

  if (!updated) {
    throw AppError.of(404, 'CATALOG_CRAWL_NOT_FOUND');
  }

  return toCatalogCrawlStateDto(updated);
}

export async function listCatalogEntries(
  userId: string,
  query?: Partial<CatalogEntryListQuery>,
): Promise<CatalogEntryListResponse> {
  const db = getDb();
  const page = Math.max(1, query?.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query?.pageSize ?? 50));
  const offset = (page - 1) * pageSize;

  const conditions: SQL[] = [eq(catalogEntries.userId, userId)];

  const trimmedQ = query?.q?.trim();
  if (trimmedQ) {
    const pattern = `%${escapeLike(trimmedQ)}%`;
    conditions.push(
      or(
        sql`${catalogEntries.title} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${catalogEntries.author} ILIKE ${pattern} ESCAPE '\\'`,
      )!,
    );
  }

  if (query?.sourceId) {
    conditions.push(eq(catalogEntries.sourceId, query.sourceId));
  }

  if (query?.category) {
    if (query.category === 'uncategorized') {
      conditions.push(isNull(catalogEntries.category));
    } else {
      conditions.push(eq(catalogEntries.category, query.category));
    }
  }

  if (query?.status) {
    conditions.push(eq(catalogEntries.status, query.status));
  }

  const whereClause = and(...conditions);

  const [[countRow], rows] = await Promise.all([
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(catalogEntries)
      .where(whereClause),
    db
      .select()
      .from(catalogEntries)
      .where(whereClause)
      .orderBy(asc(catalogEntries.tier), asc(catalogEntries.rankPosition), asc(catalogEntries.id))
      .limit(pageSize)
      .offset(offset),
  ]);

  return {
    items: rows.map(toCatalogEntryDto),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  };
}

export interface ReconcileCatalogJobInput {
  id: string;
  userId: string;
  bookId: string | null;
  sourceId: string | null;
  sourceUrl: string;
  status: string;
  title?: string | null;
  author?: string | null;
}

export async function reconcileCatalogEntryForJob(job: ReconcileCatalogJobInput): Promise<void> {
  let targetStatus: CatalogEntryStatus | null = null;
  if (job.status === 'completed' || job.status === 'partial_completed') {
    targetStatus = 'synced';
  } else if (job.status === 'skipped') {
    targetStatus = 'duplicate_skipped';
  } else if (job.status === 'failed') {
    targetStatus = 'failed';
  }

  if (!targetStatus) {
    return;
  }

  const db = getDb();
  const now = new Date();
  const matchCondition = and(
    eq(catalogEntries.userId, job.userId),
    or(eq(catalogEntries.lastJobId, job.id), eq(catalogEntries.sourceUrl, job.sourceUrl)),
  );

  const updatedEntries = await db
    .update(catalogEntries)
    .set({
      status: targetStatus,
      ...(targetStatus === 'synced' || targetStatus === 'duplicate_skipped'
        ? { linkedBookId: job.bookId }
        : {}),
      lastJobId: job.id,
      updatedAt: now,
    })
    .where(matchCondition)
    .returning({
      id: catalogEntries.id,
      normTitle: catalogEntries.normTitle,
      normAuthor: catalogEntries.normAuthor,
      sourceUrl: catalogEntries.sourceUrl,
    });

  // When a job fails, release any alternate-source entries that had been tentatively skipped
  // while this job was queued (linkedBookId IS NULL) so the next catalog tick can fail over.
  if (targetStatus === 'failed' && updatedEntries.length > 0) {
    const failedIds = updatedEntries.map((e) => e.id);
    for (const failed of updatedEntries) {
      if (!failed.normTitle) continue;
      const identityFilter =
        failed.normAuthor !== ''
          ? and(
              eq(catalogEntries.normTitle, failed.normTitle),
              eq(catalogEntries.normAuthor, failed.normAuthor),
            )
          : eq(catalogEntries.normTitle, failed.normTitle);

      const [stillActive] = await db
        .select({ id: catalogEntries.id })
        .from(catalogEntries)
        .where(
          and(
            eq(catalogEntries.userId, job.userId),
            identityFilter,
            inArray(catalogEntries.status, ['queued', 'synced']),
          ),
        )
        .limit(1);

      if (stillActive) {
        continue;
      }

      await db
        .update(catalogEntries)
        .set({
          status: 'discovered',
          updatedAt: now,
        })
        .where(
          and(
            eq(catalogEntries.userId, job.userId),
            identityFilter,
            eq(catalogEntries.status, 'duplicate_skipped'),
            isNull(catalogEntries.linkedBookId),
            ...failedIds.map((id) => ne(catalogEntries.id, id)),
          ),
        );
    }
    return;
  }

  if (
    (job.status === 'completed' || job.status === 'partial_completed') &&
    job.bookId
  ) {
    const [book] = await db
      .select({
        id: books.id,
        normTitle: books.normTitle,
        normAuthor: books.normAuthor,
      })
      .from(books)
      .where(and(eq(books.id, job.bookId), eq(books.userId, job.userId)))
      .limit(1);

    if (book && book.normTitle) {
      const siblingEntries = await db
        .update(catalogEntries)
        .set({
          status: 'duplicate_skipped',
          linkedBookId: book.id,
          updatedAt: now,
        })
        .where(
          and(
            eq(catalogEntries.userId, job.userId),
            eq(catalogEntries.normTitle, book.normTitle),
            eq(catalogEntries.normAuthor, book.normAuthor),
            ne(catalogEntries.sourceUrl, job.sourceUrl),
            or(
              eq(catalogEntries.status, 'discovered'),
              and(
                eq(catalogEntries.status, 'duplicate_skipped'),
                isNull(catalogEntries.linkedBookId),
              ),
            ),
          ),
        )
        .returning({
          sourceId: catalogEntries.sourceId,
          sourceName: catalogEntries.sourceName,
          sourceUrl: catalogEntries.sourceUrl,
        });

      for (const sibling of siblingEntries) {
        await upsertBookSourceLink({
          userId: job.userId,
          bookId: book.id,
          sourceId: sibling.sourceId,
          sourceName: sibling.sourceName,
          sourceUrl: sibling.sourceUrl,
          isPrimary: false,
        });
      }
    }
  }
}

export async function resolveConsensusCategory(
  userId: string,
  normTitle: string,
  normAuthor: string,
  downloadedCategory: BookCategory | null | undefined,
  jobCategory: BookCategory | null | undefined,
  currentSourceId: string,
): Promise<BookCategory | undefined> {
  const detailSpecific =
    downloadedCategory && downloadedCategory !== '其他' ? downloadedCategory : null;
  const jobSpecific = jobCategory && jobCategory !== '其他' ? jobCategory : null;
  const currentVote = detailSpecific ?? jobSpecific;

  const votesBySource = new Map<string, BookCategory>();

  if (normTitle) {
    const db = getDb();
    const identityFilter = normAuthor
      ? and(
          eq(catalogEntries.normTitle, normTitle),
          eq(catalogEntries.normAuthor, normAuthor),
        )
      : eq(catalogEntries.normTitle, normTitle);

    const rows = await db
      .select({
        sourceId: catalogEntries.sourceId,
        category: catalogEntries.category,
        tier: catalogEntries.tier,
      })
      .from(catalogEntries)
      .where(
        and(
          eq(catalogEntries.userId, userId),
          identityFilter,
          isNotNull(catalogEntries.category),
          ne(catalogEntries.category, '其他'),
        ),
      )
      .orderBy(asc(catalogEntries.tier), asc(catalogEntries.id));

    for (const row of rows) {
      const cat = toBookCategory(row.category);
      if (!cat || cat === '其他') continue;
      if (!votesBySource.has(row.sourceId)) {
        votesBySource.set(row.sourceId, cat);
      }
    }
  }

  if (currentVote) {
    const key = currentSourceId || '__current__';
    votesBySource.set(key, currentVote);
  }

  if (votesBySource.size === 0) {
    return downloadedCategory ?? jobCategory ?? undefined;
  }

  const scoreByCategory = new Map<BookCategory, number>();
  for (const [srcId, cat] of votesBySource.entries()) {
    const weight = getSourceCategoryWeight(srcId);
    scoreByCategory.set(cat, (scoreByCategory.get(cat) ?? 0) + weight);
  }

  let bestCategory: BookCategory | undefined;
  let bestScore = -1;

  for (const [cat, score] of scoreByCategory.entries()) {
    if (score > bestScore) {
      bestCategory = cat;
      bestScore = score;
    } else if (score === bestScore && bestCategory) {
      if (detailSpecific && cat === detailSpecific) {
        bestCategory = cat;
      } else if (
        (!detailSpecific || bestCategory !== detailSpecific) &&
        jobSpecific &&
        cat === jobSpecific
      ) {
        bestCategory = cat;
      }
    }
  }

  return bestCategory ?? downloadedCategory ?? jobCategory ?? undefined;
}

export interface ReconcileAutoSyncedCategoriesResult {
  checked: number;
  updated: number;
  updates: Array<{
    bookId: string;
    from: BookCategory | null;
    to: BookCategory;
  }>;
}

export async function reconcileAutoSyncedCategories(
  userId: string,
): Promise<ReconcileAutoSyncedCategoriesResult> {
  const db = getDb();
  const unlockedBooks = await db
    .select({
      id: books.id,
      normTitle: books.normTitle,
      normAuthor: books.normAuthor,
      category: books.category,
      sourceId: books.sourceId,
    })
    .from(books)
    .where(and(eq(books.userId, userId), eq(books.categoryLocked, false)));

  const updates: Array<{ bookId: string; from: BookCategory | null; to: BookCategory }> = [];
  const now = new Date();

  for (const book of unlockedBooks) {
    if (!book.normTitle) continue;
    const currentCategory = toBookCategory(book.category);
    const consensus = await resolveConsensusCategory(
      userId,
      book.normTitle,
      book.normAuthor,
      currentCategory,
      null,
      book.sourceId ?? '',
    );
    if (consensus && consensus !== currentCategory) {
      await db
        .update(books)
        .set({
          category: consensus,
          updatedAt: now,
        })
        .where(
          and(
            eq(books.id, book.id),
            eq(books.userId, userId),
            eq(books.categoryLocked, false),
          ),
        );
      updates.push({
        bookId: book.id,
        from: currentCategory,
        to: consensus,
      });
    }
  }

  return {
    checked: unlockedBooks.length,
    updated: updates.length,
    updates,
  };
}
