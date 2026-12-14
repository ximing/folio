import type {
  CatalogCrawlState,
  CatalogEntryListResponse,
  CatalogFeedListResponse,
  CatalogSummary,
} from '@folio/dto';
import {
  normalizeBookAuthor,
  normalizeBookTitle,
  type CatalogBookItem,
  type CatalogFeedRule,
  type ParsedCatalogPage,
  type SourceRule,
} from '@folio/source-engine';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../app.js';
import { ingestNormalizedBook } from '../books/books.service.js';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { books, bookSources, catalogCrawlStates, catalogEntries, syncJobs } from '../db/schema.js';
import { checkDataDirDiskSpace } from '../storage/disk.js';
import {
  closeIsolatedDb,
  createIsolatedDb,
  dropIsolatedDb,
  type IsolatedDb,
} from '../testkit/isolated-db.js';
import { storageLimitReached } from './storage-budget.js';
import { runCatalogTick } from './catalog-crawler.js';
import { getCatalogSummary, reconcileCatalogEntryForJob } from './catalog.service.js';

const isoCtx = inject('isolatedDb');
const runDb = isoCtx.available ? describe : describe.skip;

function makeCatalogItem(
  source: Pick<SourceRule, 'id' | 'name'>,
  feedKey: string,
  tier: 1 | 2 | 3,
  input: {
    title: string;
    author: string;
    url: string;
    category?: CatalogBookItem['category'];
    rawCategory?: string | null;
    serialStatus?: CatalogBookItem['serialStatus'];
    latestChapter?: string | null;
  },
): CatalogBookItem {
  return {
    sourceId: source.id,
    sourceName: source.name,
    feedKey,
    tier,
    title: input.title,
    author: input.author,
    url: input.url,
    normTitle: normalizeBookTitle(input.title),
    normAuthor: normalizeBookAuthor(input.author),
    rawCategory: input.rawCategory ?? input.category ?? null,
    category: input.category ?? null,
    rawStatus: input.serialStatus ?? null,
    serialStatus: input.serialStatus ?? 'unknown',
    latestChapter: input.latestChapter ?? null,
  };
}

it('pauses exactly at the storage limit and supports disabled limits', () => {
  expect(storageLimitReached(10, null)).toBe(false);
  expect(storageLimitReached(9, 10)).toBe(false);
  expect(storageLimitReached(10, 10)).toBe(true);
  expect(storageLimitReached(11, 10)).toBe(true);
});

describe('disk space safety guard (unit)', () => {
  it('checks real directory disk space and flags lowSpace when threshold exceeds free space', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'folio-disk-test-'));
    try {
      const normal = await checkDataDirDiskSpace(tmpDir, 0.000001);
      expect(normal.freeBytes).not.toBeNull();
      expect(normal.freeBytes!).toBeGreaterThan(0);
      expect(normal.lowSpace).toBe(false);

      const low = await checkDataDirDiskSpace(tmpDir, 10_000_000);
      expect(low.freeBytes).not.toBeNull();
      expect(low.lowSpace).toBe(true);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

runDb('Catalog crawler, deduplicated auto-feeder & API (real PG)', () => {
  let iso: IsolatedDb;
  let app: FastifyInstance;
  let tempDataDir: string;
  let prevDataDir: string;
  const createdUserIds: string[] = [];

  async function registerTestUser(prefix: string): Promise<{ token: string; userId: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`,
        password: 'password1234',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ accessToken: string; user: { id: string } }>();
    createdUserIds.push(body.user.id);
    return { token: body.accessToken, userId: body.user.id };
  }

  beforeAll(async () => {
    iso = await createIsolatedDb('folio_cat_t');
    tempDataDir = await mkdtemp(path.join(os.tmpdir(), 'folio-catalog-test-'));
    prevDataDir = config.DATA_DIR;
    (config as { DATA_DIR: string }).DATA_DIR = tempDataDir;
    app = await buildApp({ db: iso.db });
  });

  afterEach(async () => {
    // Pause/clean catalog crawls created by tests so subsequent runCatalogTick calls are isolated
    for (const uid of createdUserIds) {
      await iso.db.delete(catalogEntries).where(eq(catalogEntries.userId, uid));
      await iso.db.delete(catalogCrawlStates).where(eq(catalogCrawlStates.userId, uid));
      await iso.db.delete(syncJobs).where(eq(syncJobs.userId, uid));
    }
  });

  afterAll(async () => {
    await app.close();
    setDb(null);
    (config as { DATA_DIR: string }).DATA_DIR = prevDataDir;
    await rm(tempDataDir, { recursive: true, force: true });
    await closeIsolatedDb(iso);
    await dropIsolatedDb(iso.schemaName);
  });

  it('supports catalog feeds, start crawls, summary, patch, pause-all, and entries filtering', async () => {
    const { token: tokenA, userId: userAId } = await registerTestUser('cat-crud-a');
    const { token: tokenB } = await registerTestUser('cat-crud-b');

    // 1. GET /api/sources/catalog/feeds
    const feedsRes = await app.inject({
      method: 'GET',
      url: '/api/sources/catalog/feeds',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(feedsRes.statusCode).toBe(200);
    const feedsBody = feedsRes.json<CatalogFeedListResponse>();
    expect(feedsBody.items.length).toBeGreaterThanOrEqual(30);
    expect(feedsBody.items.some((f) => f.sourceId === 'bqg-info' && f.key === 'quanben')).toBe(
      true,
    );

    // 2. POST /api/sources/catalog/crawls (tier <= 2 for bqg-info)
    const startRes = await app.inject({
      method: 'POST',
      url: '/api/sources/catalog/crawls',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        sourceIds: ['bqg-info'],
        maxTier: 2,
        autoEnqueue: true,
      },
    });
    expect(startRes.statusCode).toBe(200);
    const started = startRes.json<CatalogSummary>();
    expect(started.activeFeeds).toBe(2); // rank (tier 1) + quanben (tier 2)
    expect(started.feeds).toHaveLength(2);
    expect(started.feeds.every((f) => f.status === 'active' && f.tier <= 2)).toBe(true);

    const quanbenFeed = started.feeds.find((f) => f.feedKey === 'quanben')!;
    expect(quanbenFeed).toBeDefined();

    // 3. GET /api/sources/catalog/summary
    const summaryRes = await app.inject({
      method: 'GET',
      url: '/api/sources/catalog/summary',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(summaryRes.statusCode).toBe(200);
    const summary = summaryRes.json<CatalogSummary>();
    expect(summary.activeFeeds).toBe(2);
    expect(summary.diskMinFreeBytes).toBeGreaterThan(0);

    // Isolation: user B cannot PATCH user A's crawl
    const forbiddenPatch = await app.inject({
      method: 'PATCH',
      url: `/api/sources/catalog/crawls/${quanbenFeed.id}`,
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { status: 'paused' },
    });
    expect(forbiddenPatch.statusCode).toBe(404);

    // 4. PATCH /api/sources/catalog/crawls/:id (pause + toggle autoEnqueue + resetCursor)
    await iso.db
      .update(catalogCrawlStates)
      .set({
        pagesCrawled: 5,
        currentUrl: 'https://www.bqg.info/quanben/sort/5.html',
        lastError: 'transient error',
      })
      .where(eq(catalogCrawlStates.id, quanbenFeed.id));

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/sources/catalog/crawls/${quanbenFeed.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        status: 'paused',
        autoEnqueue: false,
        resetCursor: true,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = patchRes.json<CatalogCrawlState>();
    expect(patched.status).toBe('paused');
    expect(patched.autoEnqueue).toBe(false);
    expect(patched.pagesCrawled).toBe(0);
    expect(patched.currentUrl).toBe(quanbenFeed.startUrl);
    expect(patched.lastError).toBeNull();

    // 5. POST /api/sources/catalog/crawls/pause-all
    const pauseAllRes = await app.inject({
      method: 'POST',
      url: '/api/sources/catalog/crawls/pause-all',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(pauseAllRes.statusCode).toBe(200);
    const pausedSummary = pauseAllRes.json<CatalogSummary>();
    expect(pausedSummary.activeFeeds).toBe(0);
    expect(pausedSummary.feeds.every((f) => f.status === 'paused')).toBe(true);

    // 6. Seed entries and verify GET /api/sources/catalog/entries filters
    await iso.db.insert(catalogEntries).values([
      {
        userId: userAId,
        sourceId: 'bqg-info',
        sourceName: '笔趣阁info',
        feedKey: 'quanben',
        tier: 2,
        sourceUrl: 'https://www.bqg.info/book/1001/',
        title: '诡秘之主',
        author: '爱潜水的乌贼',
        normTitle: normalizeBookTitle('诡秘之主'),
        normAuthor: normalizeBookAuthor('爱潜水的乌贼'),
        rawCategory: '玄幻',
        category: '玄幻奇幻',
        serialStatus: 'completed',
        rankPosition: 0,
        status: 'discovered',
      },
      {
        userId: userAId,
        sourceId: 'biquge365',
        sourceName: '笔趣阁365',
        feedKey: 'quanben',
        tier: 2,
        sourceUrl: 'https://www.biquge365.net/newbook/2002/',
        title: '未知分类之书',
        author: '神秘人',
        normTitle: normalizeBookTitle('未知分类之书'),
        normAuthor: normalizeBookAuthor('神秘人'),
        rawCategory: null,
        category: null,
        serialStatus: 'ongoing',
        rankPosition: 1,
        status: 'queued',
      },
    ]);

    const byQuery = await app.inject({
      method: 'GET',
      url: '/api/sources/catalog/entries?q=诡秘&sourceId=bqg-info&category=玄幻奇幻&status=discovered',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(byQuery.statusCode).toBe(200);
    const byQueryBody = byQuery.json<CatalogEntryListResponse>();
    expect(byQueryBody.total).toBe(1);
    expect(byQueryBody.items[0]?.title).toBe('诡秘之主');

    const uncategorizedRes = await app.inject({
      method: 'GET',
      url: '/api/sources/catalog/entries?category=uncategorized',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(uncategorizedRes.statusCode).toBe(200);
    const uncatBody = uncategorizedRes.json<CatalogEntryListResponse>();
    expect(uncatBody.total).toBe(1);
    expect(uncatBody.items[0]?.title).toBe('未知分类之书');
  });

  it('discovers page 1, advances cursor to page 2, and deduplicates identical books across sources', async () => {
    const { token, userId } = await registerTestUser('cat-dedup');

    const startRes = await app.inject({
      method: 'POST',
      url: '/api/sources/catalog/crawls',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        sourceIds: ['bqg-info', 'biquge365'],
        feedKeys: ['rank', 'sort-1'],
        maxTier: 2,
        autoEnqueue: true,
      },
    });
    expect(startRes.statusCode).toBe(200);
    expect(startRes.json<CatalogSummary>().feeds).toHaveLength(2);

    const fetchedUrls: string[] = [];
    const mockFetchPage = async (
      source: SourceRule,
      feed: CatalogFeedRule,
      pageUrl?: string,
    ): Promise<ParsedCatalogPage> => {
      const url = pageUrl ?? feed.url;
      fetchedUrls.push(`${source.id}:${url}`);
      if (source.id === 'bqg-info') {
        return {
          items: [
            makeCatalogItem(source, feed.key, feed.tier, {
              title: '凡人修仙传',
              author: '忘语',
              url: 'https://www.bqg.info/book/5001/',
              category: '仙侠修真',
              serialStatus: 'completed',
            }),
            makeCatalogItem(source, feed.key, feed.tier, {
              title: '庆余年',
              author: '猫腻',
              url: 'https://www.bqg.info/book/5002/',
              category: '历史军事',
              serialStatus: 'completed',
            }),
          ],
          nextPageUrl: 'https://www.bqg.info/quanben/sort/2.html',
        };
      }
      return {
        items: [
          makeCatalogItem(source, feed.key, feed.tier, {
            title: '凡人修仙传（全本）',
            author: '忘语',
            url: 'https://www.biquge365.net/newbook/8001/',
            category: '仙侠修真',
            serialStatus: 'completed',
          }),
        ],
        nextPageUrl: 'https://www.biquge365.net/sort/1_2/',
      };
    };

    const tick = await runCatalogTick({
      fetchCatalogPageFn: mockFetchPage,
      diskCheckFn: async () => ({
        freeBytes: 500 * 1024 * 1024 * 1024,
        minFreeBytes: 15 * 1024 * 1024 * 1024,
        lowSpace: false,
      }),
    });

    expect(tick.pagesCrawled).toBe(2);
    expect(tick.entriesInserted).toBe(3);
    // 凡人修仙传 from 2 sources -> only 1 queued + 1 duplicate_skipped; 庆余年 -> 1 queued
    expect(tick.jobsEnqueued).toBe(2);
    expect(tick.entriesSkippedAsDuplicate).toBe(1);
    expect(fetchedUrls).toHaveLength(2);

    const summary = await getCatalogSummary(userId, {
      diskCheckFn: async () => ({
        freeBytes: 500 * 1024 * 1024 * 1024,
        minFreeBytes: 15 * 1024 * 1024 * 1024,
        lowSpace: false,
      }),
    });
    expect(summary.totalEntries).toBe(3);
    expect(summary.uniqueBooks).toBe(2);
    expect(summary.queuedCount).toBe(2);
    expect(summary.duplicateSkippedCount).toBe(1);

    const bqgCrawl = summary.feeds.find((f) => f.sourceId === 'bqg-info')!;
    const b365Crawl = summary.feeds.find((f) => f.sourceId === 'biquge365')!;
    // bqg-info/rank has maxPages=1, so it completes cleanly after page 1
    expect(bqgCrawl.pagesCrawled).toBe(1);
    expect(bqgCrawl.status).toBe('completed');
    expect(bqgCrawl.currentUrl).toBeNull();
    // biquge365/sort-1 has maxPages=500, so it advances cursor to page 2
    expect(b365Crawl.pagesCrawled).toBe(1);
    expect(b365Crawl.status).toBe('active');
    expect(b365Crawl.currentUrl).toBe('https://www.biquge365.net/sort/1_2/');

    const jobs = await iso.db
      .select()
      .from(syncJobs)
      .where(eq(syncJobs.userId, userId));
    expect(jobs).toHaveLength(2);
  });

  it('fails over cleanly to Source B when Source A job fails and reconciles backup links on completion', async () => {
    const { token, userId } = await registerTestUser('cat-failover');

    // Start crawls for bqg-info (rank, tier 1) and biquge365 (sort-3, tier 2), mark completed so Step A skips fetch
    await app.inject({
      method: 'POST',
      url: '/api/sources/catalog/crawls',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        sourceIds: ['bqg-info', 'biquge365'],
        feedKeys: ['rank', 'sort-3'],
        maxTier: 2,
        autoEnqueue: true,
      },
    });
    await iso.db
      .update(catalogCrawlStates)
      .set({ status: 'completed', currentUrl: null })
      .where(eq(catalogCrawlStates.userId, userId));

    // Insert Source A (tier 1) and Source B (tier 2) entries for the same book
    await iso.db.insert(catalogEntries).values([
      {
        userId,
        sourceId: 'bqg-info',
        sourceName: '笔趣阁info',
        feedKey: 'quanben',
        tier: 1,
        sourceUrl: 'https://www.bqg.info/book/9001/',
        title: '雪中悍刀行',
        author: '烽火戏诸侯',
        normTitle: normalizeBookTitle('雪中悍刀行'),
        normAuthor: normalizeBookAuthor('烽火戏诸侯'),
        category: '玄幻奇幻',
        serialStatus: 'completed',
        rankPosition: 0,
        status: 'discovered',
      },
      {
        userId,
        sourceId: 'biquge365',
        sourceName: '笔趣阁365',
        feedKey: 'quanben',
        tier: 2,
        sourceUrl: 'https://www.biquge365.net/newbook/9001/',
        title: '雪中悍刀行',
        author: '烽火戏诸侯',
        normTitle: normalizeBookTitle('雪中悍刀行'),
        normAuthor: normalizeBookAuthor('烽火戏诸侯'),
        category: '玄幻奇幻',
        serialStatus: 'completed',
        rankPosition: 1,
        status: 'discovered',
      },
    ]);

    const okDisk = async () => ({
      freeBytes: 500 * 1024 * 1024 * 1024,
      minFreeBytes: 15 * 1024 * 1024 * 1024,
      lowSpace: false,
    });

    // Tick 1: Source A gets queued, Source B gets tentatively duplicate_skipped
    const tick1 = await runCatalogTick({ diskCheckFn: okDisk });
    expect(tick1.jobsEnqueued).toBe(1);

    const [entryA1] = await iso.db
      .select()
      .from(catalogEntries)
      .where(and(eq(catalogEntries.userId, userId), eq(catalogEntries.sourceId, 'bqg-info')));
    const [entryB1] = await iso.db
      .select()
      .from(catalogEntries)
      .where(and(eq(catalogEntries.userId, userId), eq(catalogEntries.sourceId, 'biquge365')));
    expect(entryA1?.status).toBe('queued');
    expect(entryA1?.lastJobId).toBeTruthy();
    expect(entryB1?.status).toBe('duplicate_skipped');

    // Simulate Source A job failing -> reconcileCatalogEntryForJob marks Source A failed and releases Source B
    await iso.db
      .update(syncJobs)
      .set({ status: 'failed' })
      .where(eq(syncJobs.id, entryA1!.lastJobId!));

    await reconcileCatalogEntryForJob({
      id: entryA1!.lastJobId!,
      userId,
      bookId: null,
      sourceId: 'bqg-info',
      sourceUrl: entryA1!.sourceUrl,
      status: 'failed',
      title: '雪中悍刀行',
      author: '烽火戏诸侯',
    });

    const [entryAAfterFail] = await iso.db
      .select()
      .from(catalogEntries)
      .where(eq(catalogEntries.id, entryA1!.id));
    expect(entryAAfterFail?.status).toBe('failed');

    // Tick 2: Source B fails over and gets enqueued!
    const tick2 = await runCatalogTick({ diskCheckFn: okDisk });
    expect(tick2.jobsEnqueued).toBe(1);

    const [entryB2] = await iso.db
      .select()
      .from(catalogEntries)
      .where(eq(catalogEntries.id, entryB1!.id));
    expect(entryB2?.status).toBe('queued');
    expect(entryB2?.lastJobId).toBeTruthy();
    expect(entryB2?.lastJobId).not.toBe(entryA1!.lastJobId);

    // Add a 3rd discovered source (d8zw) and verify completion reconciliation marks it duplicate_skipped + registers backup book_source link
    await iso.db.insert(catalogEntries).values({
      userId,
      sourceId: 'd8zw',
      sourceName: '大八中文',
      feedKey: 'quanben',
      tier: 3,
      sourceUrl: 'https://www.d8zw.com/book/9001/',
      title: '雪中悍刀行',
      author: '烽火戏诸侯',
      normTitle: normalizeBookTitle('雪中悍刀行'),
      normAuthor: normalizeBookAuthor('烽火戏诸侯'),
      category: '玄幻奇幻',
      serialStatus: 'completed',
      rankPosition: 5,
      status: 'discovered',
    });

    const ingested = await ingestNormalizedBook({
      userId,
      title: '雪中悍刀行',
      author: '烽火戏诸侯',
      utf8Content: '书名：雪中悍刀行\n作者：烽火戏诸侯\n\n第一章 凉州\n\n北凉铁骑甲天下。\n',
      sourceId: 'biquge365',
      sourceName: '笔趣阁365',
      sourceUrl: entryB2!.sourceUrl,
    });

    await reconcileCatalogEntryForJob({
      id: entryB2!.lastJobId!,
      userId,
      bookId: ingested.id,
      sourceId: 'biquge365',
      sourceUrl: entryB2!.sourceUrl,
      status: 'completed',
      title: '雪中悍刀行',
      author: '烽火戏诸侯',
    });

    const [entryBFinal] = await iso.db
      .select()
      .from(catalogEntries)
      .where(eq(catalogEntries.id, entryB2!.id));
    expect(entryBFinal?.status).toBe('synced');
    expect(entryBFinal?.linkedBookId).toBe(ingested.id);

    const [entryCFinal] = await iso.db
      .select()
      .from(catalogEntries)
      .where(and(eq(catalogEntries.userId, userId), eq(catalogEntries.sourceId, 'd8zw')));
    expect(entryCFinal?.status).toBe('duplicate_skipped');
    expect(entryCFinal?.linkedBookId).toBe(ingested.id);

    const backupLinks = await iso.db
      .select()
      .from(bookSources)
      .where(and(eq(bookSources.bookId, ingested.id), eq(bookSources.sourceId, 'd8zw')));
    expect(backupLinks).toHaveLength(1);
    expect(backupLinks[0]?.isPrimary).toBe(false);
    expect(backupLinks[0]?.sourceUrl).toBe('https://www.d8zw.com/book/9001/');
  });

  it('counts live OSS bytes globally but keeps usage per user and disk checks independent', async () => {
    const { userId } = await registerTestUser('budget-a');
    const { userId: other } = await registerTestUser('budget-b');
    const base = { title: 'budget', fileRelPath: 'unused', contentSha256: 'a'.repeat(64) };
    await iso.db.insert(books).values([
      { ...base, userId, fileSizeBytes: 900 },
      { ...base, userId, storageDriver: 's3', fileSizeBytes: 400, storedSizeBytes: 90 },
      { ...base, userId: other, storageDriver: 's3', fileSizeBytes: 10 },
    ]);
    const prev = config.CATALOG_MAX_STORAGE_GB;
    const diskCheckFn = async () => ({ freeBytes: 200, minFreeBytes: 100, lowSpace: false });
    try {
      config.CATALOG_MAX_STORAGE_GB = 100 / 1024 ** 3;
      expect(await getCatalogSummary(userId, { diskCheckFn })).toMatchObject({
        storageBudgetPaused: true, storageUsedBytes: 90, storageLimitBytes: 100,
        libraryLogicalBytes: 1300, diskSafetyPaused: false,
      });
      expect(await runCatalogTick({ diskCheckFn })).toMatchObject({
        storageBudgetPaused: true, jobsEnqueued: 0, diskSafetyPaused: false,
      });
      await iso.db.delete(books).where(eq(books.userId, other));
      expect((await runCatalogTick({ diskCheckFn })).storageBudgetPaused).toBe(false);
    } finally {
      config.CATALOG_MAX_STORAGE_GB = prev;
      await iso.db.delete(books).where(eq(books.userId, userId));
      await iso.db.delete(books).where(eq(books.userId, other));
    }
  });

  it('pauses auto-feeding and flags diskSafetyPaused when disk space is below threshold', async () => {
    const { token, userId } = await registerTestUser('cat-disk-guard');

    await app.inject({
      method: 'POST',
      url: '/api/sources/catalog/crawls',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        sourceIds: ['bqg-info'],
        feedKeys: ['quanben'],
        maxTier: 2,
        autoEnqueue: true,
      },
    });
    await iso.db
      .update(catalogCrawlStates)
      .set({ status: 'completed', currentUrl: null })
      .where(eq(catalogCrawlStates.userId, userId));

    await iso.db.insert(catalogEntries).values({
      userId,
      sourceId: 'bqg-info',
      sourceName: '笔趣阁info',
      feedKey: 'quanben',
      tier: 2,
      sourceUrl: 'https://www.bqg.info/book/7777/',
      title: '低磁盘不入队测试',
      author: '测试作者',
      normTitle: normalizeBookTitle('低磁盘不入队测试'),
      normAuthor: normalizeBookAuthor('测试作者'),
      category: '都市现实',
      serialStatus: 'completed',
      rankPosition: 0,
      status: 'discovered',
    });

    const lowDiskCheck = async () => ({
      freeBytes: 5 * 1024 * 1024 * 1024,
      minFreeBytes: 15 * 1024 * 1024 * 1024,
      lowSpace: true,
    });

    const tick = await runCatalogTick({ diskCheckFn: lowDiskCheck });
    expect(tick.diskSafetyPaused).toBe(true);
    expect(tick.jobsEnqueued).toBe(0);

    const jobs = await iso.db
      .select()
      .from(syncJobs)
      .where(eq(syncJobs.userId, userId));
    expect(jobs).toHaveLength(0);

    const summary = await getCatalogSummary(userId, { diskCheckFn: lowDiskCheck });
    expect(summary.diskSafetyPaused).toBe(true);
    expect(summary.discoveredCount).toBe(1);
    expect(summary.queuedCount).toBe(0);
  });
});
