import { BOOK_CATEGORIES, type BookCategory } from '@folio/dto';
import {
  fetchCatalogPage,
  getOpenCircuitSourceKeys,
  getSourceRateLimitKey,
  isAbortError,
  normalizeBookAuthor,
  normalizeBookTitle,
  SourceCircuitOpenError,
  type SourceRule,
} from '@folio/source-engine';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import {
  findBookByIdentity,
  findBookBySourceUrl,
  upsertBookSourceLink,
} from '../books/books.service.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { books, catalogCrawlStates, catalogEntries, syncJobs } from '../db/schema.js';
import { AppError } from '../errors.js';
import { checkStorageBudget } from './storage-budget.js';
import { checkDataDirDiskSpace } from '../storage/disk.js';
import { loadAvailableSources } from './sources.service.js';
import { createSyncJob } from './sync-jobs.service.js';
import type { SyncWorkerLogger } from './sync-worker.js';

const NEXT_PAGE_DELAY_MS = 3_000;
const TRANSIENT_ERROR_BACKOFF_MS = 60_000;
const CIRCUIT_OPEN_BACKOFF_MS = 5 * 60 * 1000;
const MAX_ERROR_LENGTH = 1000;

const BOOK_CATEGORY_SET = new Set<string>(BOOK_CATEGORIES);

function toBookCategory(value: string | null | undefined): BookCategory | undefined {
  if (!value) return undefined;
  return BOOK_CATEGORY_SET.has(value) ? (value as BookCategory) : undefined;
}

function truncateText(value: string, maxLen: number): string {
  return [...value.trim()].slice(0, maxLen).join('');
}

function toSafeErrorMessage(err: unknown): string {
  const raw =
    err instanceof Error ? err.message || err.name : typeof err === 'string' ? err : String(err);
  const normalized = raw.replace(/\s+/g, ' ').trim();
  return truncateText(normalized || '书库页面抓取失败', MAX_ERROR_LENGTH);
}

export interface RunCatalogTickOptions {
  fetchCatalogPageFn?: typeof fetchCatalogPage;
  customSourcesDir?: string;
  signal?: AbortSignal;
  logger?: SyncWorkerLogger;
  diskCheckFn?: typeof checkDataDirDiskSpace;
  feedBufferPerGroup?: number;
  discoverBufferPerSource?: number;
}

export interface CatalogTickResult {
  pagesCrawled: number;
  entriesInserted: number;
  jobsEnqueued: number;
  entriesSkippedAsDuplicate: number;
  diskSafetyPaused: boolean;
  storageBudgetPaused: boolean;
}

export async function runCatalogTick(
  opts?: RunCatalogTickOptions,
): Promise<CatalogTickResult> {
  const result: CatalogTickResult = {
    pagesCrawled: 0,
    entriesInserted: 0,
    jobsEnqueued: 0,
    entriesSkippedAsDuplicate: 0,
    diskSafetyPaused: false,
    storageBudgetPaused: false,
  };

  if (opts?.signal?.aborted) {
    return result;
  }

  const db = getDb();
  const fetchPageFn = opts?.fetchCatalogPageFn ?? fetchCatalogPage;
  const diskCheckFn = opts?.diskCheckFn ?? checkDataDirDiskSpace;
  const feedBufferPerGroup = opts?.feedBufferPerGroup ?? config.CATALOG_FEED_BUFFER_PER_GROUP;
  const discoverBufferPerSource =
    opts?.discoverBufferPerSource ?? config.CATALOG_DISCOVER_BUFFER_PER_SOURCE;

  const sources = loadAvailableSources(opts?.customSourcesDir);
  const enabledSourceById = new Map<string, SourceRule>();
  const allSourcesByGroup = new Map<string, string[]>();

  for (const source of sources) {
    if (!source.enabled) continue;
    enabledSourceById.set(source.id, source);
    const groupKey = getSourceRateLimitKey(source);
    const members = allSourcesByGroup.get(groupKey);
    if (members) {
      members.push(source.id);
    } else {
      allSourcesByGroup.set(groupKey, [source.id]);
    }
  }

  // =========================================================================
  // Step A — Discover next catalog page (backpressure-driven, max 1 page/source/tick)
  // =========================================================================
  const now = new Date();
  const dueCrawls = await db
    .select()
    .from(catalogCrawlStates)
    .where(
      and(
        eq(catalogCrawlStates.status, 'active'),
        isNotNull(catalogCrawlStates.currentUrl),
        or(isNull(catalogCrawlStates.nextCrawlAt), lte(catalogCrawlStates.nextCrawlAt, now)),
      ),
    )
    .orderBy(
      asc(catalogCrawlStates.tier),
      sql`${catalogCrawlStates.lastCrawledAt} ASC NULLS FIRST`,
      asc(catalogCrawlStates.createdAt),
    );

  const openCircuitsStepA = new Set(getOpenCircuitSourceKeys());
  const processedUserSources = new Set<string>();

  for (const crawl of dueCrawls) {
    if (opts?.signal?.aborted) {
      break;
    }

    const userSourceKey = `${crawl.userId}::${crawl.sourceId}`;
    if (processedUserSources.has(userSourceKey)) {
      continue;
    }

    const source = enabledSourceById.get(crawl.sourceId);
    if (!source || !source.catalogs || source.catalogs.length === 0) {
      continue;
    }
    const feed = source.catalogs.find((f) => f.key === crawl.feedKey);
    if (!feed) {
      continue;
    }

    const groupKey = getSourceRateLimitKey(source);
    if (openCircuitsStepA.has(groupKey) || openCircuitsStepA.has(source.id)) {
      continue;
    }

    const [discoveredRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(catalogEntries)
      .where(
        and(
          eq(catalogEntries.userId, crawl.userId),
          eq(catalogEntries.sourceId, crawl.sourceId),
          eq(catalogEntries.status, 'discovered'),
        ),
      );
    if (Number(discoveredRow?.count ?? 0) >= discoverBufferPerSource) {
      processedUserSources.add(userSourceKey);
      continue;
    }

    processedUserSources.add(userSourceKey);
    const targetUrl = crawl.currentUrl!;

    try {
      const parsed = await fetchPageFn(source, feed, targetUrl, {
        proxy: source.proxyRequired ? config.SOURCE_PROXY_URL : undefined,
        signal: opts?.signal,
        sourceKey: groupKey,
      });

      const seenUrls = new Set<string>();
      const rowsToInsert: Array<typeof catalogEntries.$inferInsert> = [];
      const crawledAt = new Date();

      for (let itemIndex = 0; itemIndex < parsed.items.length; itemIndex += 1) {
        const item = parsed.items[itemIndex]!;
        const sourceUrl = truncateText(item.url ?? '', 1000);
        const title = truncateText(item.title ?? '', 200);
        if (!sourceUrl || !title || seenUrls.has(sourceUrl)) {
          continue;
        }
        seenUrls.add(sourceUrl);

        const author = truncateText(item.author ?? '', 120);
        const normTitle = truncateText(item.normTitle || normalizeBookTitle(title), 200);
        const normAuthor = truncateText(item.normAuthor || normalizeBookAuthor(author), 120);
        const rawCategory = item.rawCategory ? truncateText(item.rawCategory, 64) : null;
        const latestChapter = item.latestChapter ? truncateText(item.latestChapter, 255) : null;

        rowsToInsert.push({
          userId: crawl.userId,
          sourceId: source.id,
          sourceName: source.name,
          feedKey: feed.key,
          tier: feed.tier,
          sourceUrl,
          title,
          author,
          normTitle,
          normAuthor,
          rawCategory,
          category: toBookCategory(item.category) ?? null,
          serialStatus: item.serialStatus ?? 'unknown',
          latestChapter,
          rankPosition: crawl.pagesCrawled * 100 + itemIndex,
          status: 'discovered',
          discoveredAt: crawledAt,
          updatedAt: crawledAt,
        });
      }

      let insertedCount = 0;
      if (rowsToInsert.length > 0) {
        const inserted = await db
          .insert(catalogEntries)
          .values(rowsToInsert)
          .onConflictDoNothing({
            target: [catalogEntries.userId, catalogEntries.sourceUrl],
          })
          .returning({ id: catalogEntries.id });
        insertedCount = inserted.length;
      }

      const nextPagesCrawled = crawl.pagesCrawled + 1;
      const reachedEnd =
        !parsed.nextPageUrl ||
        parsed.nextPageUrl === targetUrl ||
        (feed.maxPages !== undefined && nextPagesCrawled >= feed.maxPages);

      await db
        .update(catalogCrawlStates)
        .set({
          pagesCrawled: nextPagesCrawled,
          entriesDiscovered: crawl.entriesDiscovered + parsed.items.length,
          newEntriesCount: crawl.newEntriesCount + insertedCount,
          lastCrawledAt: crawledAt,
          lastError: null,
          status: reachedEnd ? 'completed' : 'active',
          currentUrl: reachedEnd ? null : truncateText(parsed.nextPageUrl!, 1000),
          nextCrawlAt: reachedEnd ? null : new Date(crawledAt.getTime() + NEXT_PAGE_DELAY_MS),
          updatedAt: crawledAt,
        })
        .where(eq(catalogCrawlStates.id, crawl.id));

      result.pagesCrawled += 1;
      result.entriesInserted += insertedCount;
    } catch (err: unknown) {
      if (opts?.signal?.aborted || isAbortError(err)) {
        break;
      }
      const errMsg = toSafeErrorMessage(err);
      const backoffMs =
        err instanceof SourceCircuitOpenError
          ? Math.max(CIRCUIT_OPEN_BACKOFF_MS, err.retryAfterMs ?? CIRCUIT_OPEN_BACKOFF_MS)
          : TRANSIENT_ERROR_BACKOFF_MS;
      const failedAt = new Date();

      await db
        .update(catalogCrawlStates)
        .set({
          status: 'active',
          lastError: errMsg,
          nextCrawlAt: new Date(failedAt.getTime() + backoffMs),
          updatedAt: failedAt,
        })
        .where(eq(catalogCrawlStates.id, crawl.id));

      opts?.logger?.warn?.('catalog crawl page failed; scheduled backoff', {
        crawlId: crawl.id,
        sourceId: crawl.sourceId,
        feedKey: crawl.feedKey,
        url: targetUrl,
        backoffMs,
        error: errMsg,
      });
    }
  }

  if (opts?.signal?.aborted) {
    return result;
  }

  // =========================================================================
  // Step B — Cross-Source Deduplicated Auto-Feeder
  // =========================================================================
  const [diskCheck, budget] = await Promise.all([diskCheckFn(), checkStorageBudget()]);
  result.storageBudgetPaused = budget.storageBudgetPaused;
  if (budget.storageBudgetPaused) {
    opts?.logger?.warn?.('catalog auto-feeder paused at OSS storage limit', {
      storageLimitBytes: budget.storageLimitBytes,
    });
  }
  if (diskCheck.lowSpace) {
    result.diskSafetyPaused = true;
    opts?.logger?.warn?.('catalog auto-feeder paused due to low disk space', {
      freeBytes: diskCheck.freeBytes,
      minFreeBytes: diskCheck.minFreeBytes,
    });
  }
  if (result.diskSafetyPaused || result.storageBudgetPaused) return result;

  const autoEnqueuePairs = await db
    .select({
      userId: catalogCrawlStates.userId,
      sourceId: catalogCrawlStates.sourceId,
      minTier: sql<number>`min(${catalogCrawlStates.tier})::int`,
    })
    .from(catalogCrawlStates)
    .where(
      and(
        eq(catalogCrawlStates.autoEnqueue, true),
        inArray(catalogCrawlStates.status, ['active', 'completed']),
      ),
    )
    .groupBy(catalogCrawlStates.userId, catalogCrawlStates.sourceId);

  if (autoEnqueuePairs.length === 0) {
    return result;
  }

  const openCircuitsStepB = new Set(getOpenCircuitSourceKeys());
  const userGroupBuckets = new Map<
    string,
    { userId: string; groupKey: string; minTier: number; sourceIds: Set<string> }
  >();

  for (const pair of autoEnqueuePairs) {
    const source = enabledSourceById.get(pair.sourceId);
    if (!source) continue;
    const groupKey = getSourceRateLimitKey(source);
    if (openCircuitsStepB.has(groupKey) || openCircuitsStepB.has(source.id)) {
      continue;
    }

    const bucketKey = `${pair.userId}::${groupKey}`;
    let bucket = userGroupBuckets.get(bucketKey);
    const pairTier = Number(pair.minTier ?? 2);
    if (!bucket) {
      bucket = { userId: pair.userId, groupKey, minTier: pairTier, sourceIds: new Set() };
      userGroupBuckets.set(bucketKey, bucket);
    } else if (pairTier < bucket.minTier) {
      bucket.minTier = pairTier;
    }
    bucket.sourceIds.add(source.id);
  }

  const sortedBuckets = Array.from(userGroupBuckets.values()).sort((a, b) => {
    if (a.minTier !== b.minTier) return a.minTier - b.minTier;
    return a.groupKey.localeCompare(b.groupKey);
  });

  for (const bucket of sortedBuckets) {
    if (opts?.signal?.aborted) {
      break;
    }

    const { userId, groupKey, sourceIds } = bucket;
    const eligibleSourceIds = Array.from(sourceIds);
    const groupSourceIds = allSourcesByGroup.get(groupKey) ?? eligibleSourceIds;

    const [queuedRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(syncJobs)
      .where(
        and(
          eq(syncJobs.userId, userId),
          inArray(syncJobs.sourceId, groupSourceIds),
          inArray(syncJobs.status, ['pending', 'running']),
        ),
      );
    const currentQueuedCount = Number(queuedRow?.count ?? 0);
    const slotsToFill = feedBufferPerGroup - currentQueuedCount;
    if (slotsToFill <= 0) {
      continue;
    }

    const candidates = await db
      .select()
      .from(catalogEntries)
      .where(
        and(
          eq(catalogEntries.userId, userId),
          inArray(catalogEntries.sourceId, eligibleSourceIds),
          eq(catalogEntries.status, 'discovered'),
        ),
      )
      .orderBy(asc(catalogEntries.tier), asc(catalogEntries.rankPosition), asc(catalogEntries.id))
      .limit(Math.max(slotsToFill * 6, 40));

    let enqueued = 0;

    for (const entry of candidates) {
      if (enqueued >= slotsToFill || opts?.signal?.aborted) {
        break;
      }

      const stepNow = new Date();

      // 1. Skip entries without a normalized title
      if (!entry.normTitle) {
        await db
          .update(catalogEntries)
          .set({ status: 'duplicate_skipped', updatedAt: stepNow })
          .where(eq(catalogEntries.id, entry.id));
        result.entriesSkippedAsDuplicate += 1;
        continue;
      }

      // 2. Dedup against book_sources & books
      let existingBook = await findBookBySourceUrl(userId, entry.sourceUrl);
      if (!existingBook && entry.normAuthor !== '') {
        existingBook = await findBookByIdentity(userId, entry.title, entry.author);
      }
      if (!existingBook && entry.normAuthor === '') {
        const [matchedByTitle] = await db
          .select()
          .from(books)
          .where(and(eq(books.userId, userId), eq(books.normTitle, entry.normTitle)))
          .orderBy(desc(books.chapterCount), desc(books.updatedAt))
          .limit(1);
        existingBook = matchedByTitle ?? null;
      }

      if (existingBook && existingBook.missingChapterCount === 0) {
        await db
          .update(catalogEntries)
          .set({
            status: 'duplicate_skipped',
            linkedBookId: existingBook.id,
            updatedAt: stepNow,
          })
          .where(eq(catalogEntries.id, entry.id));

        await upsertBookSourceLink({
          userId,
          bookId: existingBook.id,
          sourceId: entry.sourceId,
          sourceName: entry.sourceName,
          sourceUrl: entry.sourceUrl,
          isPrimary: false,
        });
        result.entriesSkippedAsDuplicate += 1;
        continue;
      }

      // 3. Cross-source dedup against OTHER catalog_entries & active sync_jobs
      const siblingIdentityFilter =
        entry.normAuthor !== ''
          ? and(
              eq(catalogEntries.normTitle, entry.normTitle),
              eq(catalogEntries.normAuthor, entry.normAuthor),
            )
          : eq(catalogEntries.normTitle, entry.normTitle);

      const [otherActiveEntry] = await db
        .select({
          id: catalogEntries.id,
          status: catalogEntries.status,
          linkedBookId: catalogEntries.linkedBookId,
        })
        .from(catalogEntries)
        .where(
          and(
            eq(catalogEntries.userId, userId),
            ne(catalogEntries.id, entry.id),
            siblingIdentityFilter,
            inArray(catalogEntries.status, ['queued', 'synced']),
          ),
        )
        .limit(1);

      const [existingActiveUrlJob] = otherActiveEntry
        ? [undefined]
        : await db
            .select({ id: syncJobs.id })
            .from(syncJobs)
            .where(
              and(
                eq(syncJobs.userId, userId),
                eq(syncJobs.sourceUrl, entry.sourceUrl),
                inArray(syncJobs.status, ['pending', 'running']),
              ),
            )
            .limit(1);

      if (otherActiveEntry || existingActiveUrlJob) {
        const linkedBookId = otherActiveEntry?.linkedBookId ?? null;
        await db
          .update(catalogEntries)
          .set({
            status: 'duplicate_skipped',
            linkedBookId,
            ...(existingActiveUrlJob ? { lastJobId: existingActiveUrlJob.id } : {}),
            updatedAt: stepNow,
          })
          .where(eq(catalogEntries.id, entry.id));

        if (otherActiveEntry?.status === 'synced' && linkedBookId) {
          await upsertBookSourceLink({
            userId,
            bookId: linkedBookId,
            sourceId: entry.sourceId,
            sourceName: entry.sourceName,
            sourceUrl: entry.sourceUrl,
            isPrimary: false,
          });
        }
        result.entriesSkippedAsDuplicate += 1;
        continue;
      }

      // 4. Enqueue sync job
      try {
        const job = await createSyncJob(
          userId,
          {
            sourceId: entry.sourceId,
            url: entry.sourceUrl,
            title: entry.title,
            author: entry.author || undefined,
            category: toBookCategory(entry.category),
            duplicatePolicy: 'upgrade_if_better',
          },
          { customSourcesDir: opts?.customSourcesDir },
        );

        // If createSyncJob deduplicated onto an existing active job from a different URL
        if (job.sourceUrl !== entry.sourceUrl) {
          await db
            .update(catalogEntries)
            .set({
              status: 'duplicate_skipped',
              updatedAt: stepNow,
            })
            .where(eq(catalogEntries.id, entry.id));
          result.entriesSkippedAsDuplicate += 1;
          continue;
        }

        await db
          .update(catalogEntries)
          .set({
            status: 'queued',
            lastJobId: job.id,
            updatedAt: stepNow,
          })
          .where(eq(catalogEntries.id, entry.id));

        enqueued += 1;
        result.jobsEnqueued += 1;
      } catch (err: unknown) {
        if (err instanceof AppError) {
          await db
            .update(catalogEntries)
            .set({ status: 'failed', updatedAt: stepNow })
            .where(eq(catalogEntries.id, entry.id));
        }
        opts?.logger?.warn?.('failed to enqueue sync job from catalog entry', {
          entryId: entry.id,
          sourceId: entry.sourceId,
          sourceUrl: entry.sourceUrl,
          error: toSafeErrorMessage(err),
        });
      }
    }
  }

  return result;
}
