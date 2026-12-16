import { fixtureDir, installTestSources } from '../testkit/sources.js';
import type {
  Book,
  BookDetail,
  BookListResponse,
  CategoryCount,
  ChapterDetail,
  ChapterListResponse,
  InBookSearchResponse,
  SourceInfo,
  SyncBatchDetail,
  SyncBatchListResponse,
  SyncJob,
  SyncJobChapterFailureListResponse,
  SyncJobListResponse,
} from '@folio/dto';
import {
  assembleTxtWithChapters,
  ChapterMissingError,
  createAbortError,
  getSourceLimiter,
  normalizeBookAuthor,
  normalizeBookTitle,
  resetSourceLimiters,
  SourceCircuitOpenError,
  SourceUnavailableError,
  type BookTocResult,
  type DownloadBookOptions,
  type DownloadBookResult,
  type DownloadedChapter,
  type SourceRule,
} from '@folio/source-engine';
import { eq } from 'drizzle-orm';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../app.js';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { bookChapters, books, catalogEntries, syncJobs } from '../db/schema.js';
import { loadSyncChapters } from '../storage/sync-cache.js';
import { closeIsolatedDb, connectIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';
import { reconcileAutoSyncedCategories } from './catalog.service.js';
import { parseSourceIdsFilter, searchAcrossSources } from './sources.service.js';
import { createSyncBatch } from './sync-jobs.service.js';
import {
  claimNextPendingSyncJob,
  processOneSyncJob,
  recoverStuckSyncJobs,
  STUCK_JOB_ERROR_MESSAGE,
} from './sync-worker.js';

const isoCtx = inject('isolatedDb');
const runDb = isoCtx.available ? describe : describe.skip;

describe('sources service helpers (unit)', () => {
  it('parses comma-separated and array source filters and forwards options to searchSourcesFn', async () => {
    expect(parseSourceIdsFilter('alpha, gamma , alpha')).toEqual(['alpha', 'gamma']);
    expect(parseSourceIdsFilter(['alpha', 'gamma,beta'])).toEqual([
      'alpha',
      'gamma',
      'beta',
    ]);
    expect(parseSourceIdsFilter('   ')).toBeUndefined();

    let capturedSourceIds: string[] | undefined;
    let capturedKeyword = '';
    const res = await searchAcrossSources(
      {
        keyword: '诡秘之主',
        sources: 'alpha,gamma',
        timeout: 5,
        retries: 1,
        budget: 10,
      },
      {
        customSourcesDir: fixtureDir,
        searchSourcesFn: async (_rules, keyword, opts) => {
          capturedKeyword = keyword;
          capturedSourceIds = opts?.sourceIds;
          return {
            keyword,
            results: [
              {
                sourceId: 'alpha',
                sourceName: '甲站',
                title: '诡秘之主',
                author: '爱潜水的乌贼',
                url: 'https://www.alpha.test/book/123/',
              },
            ],
            errors: [],
          };
        },
      },
    );

    expect(capturedKeyword).toBe('诡秘之主');
    expect(capturedSourceIds).toEqual(['alpha', 'gamma']);
    expect(res.results).toHaveLength(1);
    expect(res.results[0]?.title).toBe('诡秘之主');

    await expect(
      searchAcrossSources({ keyword: '诡秘之主', sources: 'eta' }, { customSourcesDir: fixtureDir }),
    ).rejects.toMatchObject({ code: 'SOURCE_NOT_SEARCHABLE' });
  });
});

runDb('Book sources API, sync jobs CRUD, isolation & async worker (real PG)', () => {
  let iso: IsolatedDb;
  let app: FastifyInstance;
  let tempDataDir: string;
  let prevDataDir: string;

  let tokenA: string;
  let userAId: string;
  let tokenB: string;

  beforeAll(async () => {
    iso = connectIsolatedDb(isoCtx.schemaName!);
    tempDataDir = await mkdtemp(path.join(os.tmpdir(), 'folio-sources-test-'));
    prevDataDir = config.DATA_DIR;
    (config as { DATA_DIR: string }).DATA_DIR = tempDataDir;
    await installTestSources(tempDataDir);

    app = await buildApp({ db: iso.db });

    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `sync-a-${Date.now()}@example.com`, password: 'password1234' },
    });
    const bodyA = regA.json<{ accessToken: string; user: { id: string } }>();
    tokenA = bodyA.accessToken;
    userAId = bodyA.user.id;

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `sync-b-${Date.now()}@example.com`, password: 'password1234' },
    });
    tokenB = regB.json<{ accessToken: string }>().accessToken;
  });

  afterAll(async () => {
    await app.close();
    setDb(null);
    (config as { DATA_DIR: string }).DATA_DIR = prevDataDir;
    await rm(tempDataDir, { recursive: true, force: true });
    await closeIsolatedDb(iso);
  });

  it('returns an empty source list on a fresh installation', async () => {
    const original = config.DATA_DIR;
    config.DATA_DIR = path.join(tempDataDir, 'unconfigured');
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/sources',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ items: [] });
    } finally {
      config.DATA_DIR = original;
    }
  });

  it('lists only configured sources and discovers additional rules from DATA_DIR/sources', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/sources',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: SourceInfo[] }>();
    expect(body.items).toHaveLength(7);
    expect(body.items.filter((s) => s.enabled)).toHaveLength(7);
    expect(body.items.every((s) => !s.builtin)).toBe(true);
    expect(body.items.some((s) => s.id === 'alpha')).toBe(true);
    expect(body.items.find((s) => s.id === 'eta')?.searchable).toBe(false);

    // Adding a custom JSON rule under DATA_DIR/sources/*.json should be discovered automatically
    const customDir = path.join(tempDataDir, 'sources');
    await mkdir(customDir, { recursive: true });
    const customFile = path.join(customDir, 'custom-test.json');
    await writeFile(
      customFile,
      JSON.stringify({
        id: 'custom-demo',
        name: '自定义测试书源',
        homepage: 'https://custom-demo.example.com/',
        hosts: ['custom-demo.example.com'],
        enabled: true,
        search: {
          url: 'https://custom-demo.example.com/search?q={keyword}',
          list: 'li.item',
          name: 'a.title',
          link: 'a.title',
        },
        toc: { list: 'ul.toc li a' },
        chapter: { content: '#content' },
      }),
      'utf8',
    );

    const resWithCustom = await app.inject({
      method: 'GET',
      url: '/api/sources',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(resWithCustom.statusCode).toBe(200);
    const itemsWithCustom = resWithCustom.json<{ items: SourceInfo[] }>().items;
    expect(itemsWithCustom).toHaveLength(8);
    const custom = itemsWithCustom.find((s) => s.id === 'custom-demo');
    expect(custom).toBeDefined();
    expect(custom?.builtin).toBe(false);

    await rm(customFile, { force: true });
  });

  it('validates sync job creation, enforces multi-user isolation, processes sync & in-place re-sync, and handles cancellation, retries & recovery', async () => {
    // 1. Unsupported URL returns 400 UNSUPPORTED_SOURCE_URL
    const badUrlRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://unknown-unsupported-site.example.org/book/123/',
      },
    });
    expect(badUrlRes.statusCode).toBe(400);
    expect(badUrlRes.json<{ error: { code: string } }>().error.code).toBe(
      'UNSUPPORTED_SOURCE_URL',
    );

    // Unknown explicit sourceId returns 400 SOURCE_NOT_FOUND
    const badSourceIdRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        sourceId: 'non-existent-source',
        url: 'https://www.alpha.test/book/999/',
      },
    });
    expect(badSourceIdRes.statusCode).toBe(400);
    expect(badSourceIdRes.json<{ error: { code: string } }>().error.code).toBe('SOURCE_NOT_FOUND');

    // 2. Create valid pending sync job (auto-matched to alpha)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/1001/',
        tags: ['玄幻', '追更'],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const job1 = createRes.json<SyncJob>();
    expect(job1.status).toBe('pending');
    expect(job1.sourceId).toBe('alpha');
    expect(job1.sourceName).toBe('甲站');
    expect(job1.userId).toBe(userAId);
    expect(job1.bookId).toBeNull();
    expect(job1.tags).toEqual(['玄幻', '追更']);
    expect(job1.duplicatePolicy).toBe('upgrade_if_better');

    // Job-level dedup: same URL while pending returns existing job
    const dupCreateRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/1001/',
      },
    });
    expect(dupCreateRes.statusCode).toBe(201);
    expect(dupCreateRes.json<SyncJob>().id).toBe(job1.id);

    // 3. Multi-user isolation: User B cannot view, list, or cancel User A's sync job
    const listB = await app.inject({
      method: 'GET',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(listB.statusCode).toBe(200);
    expect(listB.json<SyncJobListResponse>().items).toHaveLength(0);
    expect(listB.json<SyncJobListResponse>().total).toBe(0);

    const getB = await app.inject({
      method: 'GET',
      url: `/api/sources/sync-jobs/${job1.id}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(getB.statusCode).toBe(404);

    const cancelB = await app.inject({
      method: 'POST',
      url: `/api/sources/sync-jobs/${job1.id}/cancel`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(cancelB.statusCode).toBe(404);

    // 4. Worker processes job1 with mocked downloadBookFn and reports progress
    let observedProgressInDb: SyncJob | null = null;
    const mockDownloadV1 = async (
      source: SourceRule,
      bookUrl: string,
      options?: DownloadBookOptions,
    ): Promise<DownloadBookResult> => {
      expect(source.id).toBe('alpha');
      expect(bookUrl).toBe('https://www.alpha.test/book/1001/');

      await options?.onProgress?.({
        totalChapters: 0,
        completedChapters: 0,
        fetchedChapters: 0,
        failedChapters: 0,
        currentChapterIndex: 0,
        currentChapterTitle: '',
        status: 'fetching-toc',
      });

      await options?.onProgress?.({
        totalChapters: 2,
        completedChapters: 1,
        fetchedChapters: 1,
        failedChapters: 0,
        currentChapterIndex: 0,
        currentChapterTitle: '第一章 启程',
        status: 'downloading',
      });

      const midRes = await app.inject({
        method: 'GET',
        url: `/api/sources/sync-jobs/${job1.id}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      observedProgressInDb = midRes.json<SyncJob>();

      await options?.onProgress?.({
        totalChapters: 2,
        completedChapters: 2,
        fetchedChapters: 2,
        failedChapters: 0,
        currentChapterIndex: 1,
        currentChapterTitle: '第二章 剑鸣',
        status: 'completed',
      });

      const txtContent = [
        '书名：问剑苍穹',
        '作者：青衫客',
        '',
        '第一章 启程',
        '',
        '少年林渊背负长剑离开青云镇，踏上寻找上古剑冢的旅途。',
        '',
        '第二章 剑鸣',
        '',
        '幽谷之中剑气纵横，林渊体内的青莲剑心首次共鸣。',
        '',
      ].join('\n');

      return {
        title: '问剑苍穹',
        author: '青衫客',
        description: '热血剑修成长史',
        category: '仙侠修真',
        rawCategory: '古典仙侠',
        serialStatus: 'ongoing',
        coverUrl: null,
        txtContent,
        totalChapters: 2,
        fetchedChapters: 2,
        failedChapters: 0,
        chapters: [],
      };
    };

    const processed1 = await processOneSyncJob({
      downloadBookFn: mockDownloadV1,
      progressThrottleChapters: 1,
    });
    expect(processed1).not.toBeNull();
    expect(processed1?.id).toBe(job1.id);
    expect(processed1?.status).toBe('completed');
    expect(processed1?.bookId).toBeTruthy();
    expect(processed1?.title).toBe('问剑苍穹');
    expect(processed1?.author).toBe('青衫客');
    expect(processed1?.totalChapters).toBe(2);
    expect(processed1?.fetchedChapters).toBe(2);
    expect(processed1?.failedChapters).toBe(0);
    expect(processed1?.startedAt).toBeTruthy();
    expect(processed1?.finishedAt).toBeTruthy();

    expect(observedProgressInDb).not.toBeNull();
    expect(observedProgressInDb!.status).toBe('running');
    expect(observedProgressInDb!.totalChapters).toBe(2);
    expect(observedProgressInDb!.fetchedChapters).toBe(1);

    const emptyPoll = await processOneSyncJob({ downloadBookFn: mockDownloadV1 });
    expect(emptyPoll).toBeNull();

    // User A can immediately inspect book detail (with sources, category, serialStatus), chapters, and search
    const syncedBookId = processed1!.bookId!;
    expect(await iso.db.select().from(bookChapters).where(eq(bookChapters.bookId, syncedBookId))).toEqual([]);
    const bookRes = await app.inject({
      method: 'GET',
      url: `/api/books/${syncedBookId}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(bookRes.statusCode).toBe(200);
    const syncedBook = bookRes.json<BookDetail>();
    expect(syncedBook.title).toBe('问剑苍穹');
    expect(syncedBook.author).toBe('青衫客');
    expect(syncedBook.description).toBe('热血剑修成长史');
    expect(syncedBook.category).toBe('仙侠修真');
    expect(syncedBook.rawCategory).toBe('古典仙侠');
    expect(syncedBook.categoryLocked).toBe(false);
    expect(syncedBook.serialStatus).toBe('ongoing');
    expect(syncedBook.missingChapterCount).toBe(0);
    expect(syncedBook.tags.sort()).toEqual(['玄幻', '追更'].sort());
    expect(syncedBook.sourceId).toBe('alpha');
    expect(syncedBook.sourceUrl).toBe('https://www.alpha.test/book/1001/');
    expect(syncedBook.sources).toHaveLength(1);
    expect(syncedBook.sources[0]?.sourceUrl).toBe('https://www.alpha.test/book/1001/');
    expect(syncedBook.sources[0]?.isPrimary).toBe(true);
    expect(syncedBook.lastSyncedAt).toBeTruthy();

    const chaptersRes = await app.inject({
      method: 'GET',
      url: `/api/books/${syncedBookId}/chapters`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(chaptersRes.statusCode).toBe(200);
    expect(chaptersRes.json<ChapterListResponse>().total).toBe(2);

    const ch1Res = await app.inject({
      method: 'GET',
      url: `/api/books/${syncedBookId}/chapters/1`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(ch1Res.statusCode).toBe(200);
    const ch1 = ch1Res.json<ChapterDetail>();
    expect(ch1.title).toBe('第二章 剑鸣');
    expect(ch1.content).toContain('青莲剑心');

    const searchRes = await app.inject({
      method: 'GET',
      url: `/api/books/${syncedBookId}/search?q=${encodeURIComponent('林渊')}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json<InBookSearchResponse>().totalMatches).toBe(2);

    // 5. Cross-user bookId on re-sync is rejected with 404
    const crossUserResync = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: {
        url: 'https://www.alpha.test/book/1001/',
        bookId: syncedBookId,
      },
    });
    expect(crossUserResync.statusCode).toBe(404);

    // 6. Re-syncing existing book with bookId updates it in-place with new chapters
    const resyncCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/1001/',
        bookId: syncedBookId,
      },
    });
    expect(resyncCreate.statusCode).toBe(201);
    const resyncJob = resyncCreate.json<SyncJob>();
    expect(resyncJob.bookId).toBe(syncedBookId);

    const processedResync = await processOneSyncJob({
      downloadBookFn: async () => ({
        title: '问剑苍穹',
        author: '青衫客',
        description: '',
        category: null,
        rawCategory: null,
        serialStatus: 'completed',
        coverUrl: null,
        txtContent: [
          '书名：问剑苍穹',
          '作者：青衫客',
          '',
          '第一章 启程',
          '',
          '少年林渊背负长剑离开青云镇，踏上寻找上古剑冢的旅途。',
          '',
          '第二章 剑鸣',
          '',
          '幽谷之中剑气纵横，林渊体内的青莲剑心首次共鸣。',
          '',
          '第三章 破境',
          '',
          '月下闭关三日，林渊一举突破筑基境，剑意直冲云霄。',
          '',
        ].join('\n'),
        totalChapters: 3,
        fetchedChapters: 3,
        failedChapters: 0,
        chapters: [],
      }),
    });
    expect(processedResync?.status).toBe('completed');
    expect(processedResync?.bookId).toBe(syncedBookId);
    expect(processedResync?.totalChapters).toBe(3);
    expect(await iso.db.select().from(bookChapters).where(eq(bookChapters.bookId, syncedBookId))).toEqual([]);

    const updatedBookRes = await app.inject({
      method: 'GET',
      url: `/api/books/${syncedBookId}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    const updatedBook = updatedBookRes.json<BookDetail>();
    expect(updatedBook.id).toBe(syncedBookId);
    expect(updatedBook.chapterCount).toBe(3);
    expect(updatedBook.tags.sort()).toEqual(['玄幻', '追更'].sort());
    expect(updatedBook.description).toBe('热血剑修成长史');
    expect(updatedBook.category).toBe('仙侠修真');
    expect(updatedBook.serialStatus).toBe('completed');

    const ch2Res = await app.inject({
      method: 'GET',
      url: `/api/books/${syncedBookId}/chapters/2`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(ch2Res.statusCode).toBe(200);
    expect(ch2Res.json<ChapterDetail>().content).toContain('突破筑基境');

    // 7. Cancelling a pending job transitions it to cancelled and worker skips it
    const pendingCancelCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/2002/',
      },
    });
    expect(pendingCancelCreate.statusCode).toBe(201);
    const pendingJob = pendingCancelCreate.json<SyncJob>();

    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/sources/sync-jobs/${pendingJob.id}/cancel`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(cancelRes.statusCode).toBe(200);
    const cancelledJob = cancelRes.json<SyncJob>();
    expect(cancelledJob.status).toBe('cancelled');
    expect(cancelledJob.finishedAt).toBeTruthy();

    const afterCancelPoll = await processOneSyncJob({ downloadBookFn: mockDownloadV1 });
    expect(afterCancelPoll).toBeNull();

    // 8. Cancelling a running job mid-download aborts signal and does NOT ingest a book
    const runningCancelCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/3003/',
      },
    });
    const runningJob = runningCancelCreate.json<SyncJob>();

    let abortObserved = false;
    const processedCancelled = await processOneSyncJob({
      progressThrottleChapters: 1,
      downloadBookFn: async (_source, _url, options) => {
        await options?.onProgress?.({
          totalChapters: 10,
          completedChapters: 1,
          fetchedChapters: 1,
          failedChapters: 0,
          currentChapterIndex: 0,
          currentChapterTitle: '第一章',
          status: 'downloading',
        });

        const midCancel = await app.inject({
          method: 'POST',
          url: `/api/sources/sync-jobs/${runningJob.id}/cancel`,
          headers: { authorization: `Bearer ${tokenA}` },
        });
        expect(midCancel.statusCode).toBe(200);

        await options?.onProgress?.({
          totalChapters: 10,
          completedChapters: 2,
          fetchedChapters: 2,
          failedChapters: 0,
          currentChapterIndex: 1,
          currentChapterTitle: '第二章',
          status: 'downloading',
        });

        abortObserved = Boolean(options?.signal?.aborted);
        if (options?.signal?.aborted) {
          throw createAbortError(options.signal);
        }

        throw new Error('Expected abort');
      },
    });

    expect(abortObserved).toBe(true);
    expect(processedCancelled?.status).toBe('cancelled');
    expect(processedCancelled?.bookId).toBeNull();

    // 9. Retryable 503 error auto-schedules retry when maxRetries > 0, and fails when exhausted
    const failCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/4004/',
        maxRetries: 1,
      },
    });
    const failJob = failCreate.json<SyncJob>();

    const firstAttempt = await processOneSyncJob({
      downloadBookFn: async () => {
        throw new SourceUnavailableError('Upstream 503 Service Unavailable', {
          statusCode: 503,
          responseSnippet: '<html>503 Service Temporarily Unavailable</html>',
        });
      },
    });
    expect(firstAttempt?.id).toBe(failJob.id);
    expect(firstAttempt?.status).toBe('pending');
    expect(firstAttempt?.attemptCount).toBe(1);
    expect(firstAttempt?.errorCode).toBe('http_5xx');
    expect(firstAttempt?.errorSnippet).toContain('503 Service Temporarily Unavailable');
    expect(firstAttempt?.nextRetryAt).toBeTruthy();

    // Force nextRetryAt into the past so worker claims it for final attempt
    await iso.db
      .update(syncJobs)
      .set({ nextRetryAt: new Date(Date.now() - 1000) })
      .where(eq(syncJobs.id, failJob.id));

    const exhaustedAttempt = await processOneSyncJob({
      downloadBookFn: async () => {
        throw new SourceUnavailableError('Upstream 503 Service Unavailable', {
          statusCode: 503,
          responseSnippet: '<html>503 again</html>',
        });
      },
    });
    expect(exhaustedAttempt?.id).toBe(failJob.id);
    expect(exhaustedAttempt?.status).toBe('failed');
    expect(exhaustedAttempt?.attemptCount).toBe(2);
    expect(exhaustedAttempt?.errorCode).toBe('http_5xx');
    expect(exhaustedAttempt?.errorMessage).toContain('Upstream 503');
    expect(exhaustedAttempt?.finishedAt).toBeTruthy();

    // 10. Stuck running job recovery (>10 min old): requeues if retries remain, fails if exhausted
    const staleCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/5005/',
        maxRetries: 1,
      },
    });
    const staleJob = staleCreate.json<SyncJob>();
    const oldTime = new Date(Date.now() - 20 * 60 * 1000);
    await iso.db
      .update(syncJobs)
      .set({
        status: 'running',
        attemptCount: 0,
        startedAt: oldTime,
        updatedAt: oldTime,
      })
      .where(eq(syncJobs.id, staleJob.id));

    expect(await recoverStuckSyncJobs()).toBe(1);

    const requeuedRes = await app.inject({
      method: 'GET',
      url: `/api/sources/sync-jobs/${staleJob.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(requeuedRes.json<SyncJob>().status).toBe('pending');
    expect(requeuedRes.json<SyncJob>().attemptCount).toBe(1);

    // Exhausted stuck job marks failed
    await iso.db
      .update(syncJobs)
      .set({
        status: 'running',
        attemptCount: 1,
        updatedAt: oldTime,
      })
      .where(eq(syncJobs.id, staleJob.id));

    expect(await recoverStuckSyncJobs()).toBe(1);

    const recoveredRes = await app.inject({
      method: 'GET',
      url: `/api/sources/sync-jobs/${staleJob.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    const recoveredJob = recoveredRes.json<SyncJob>();
    expect(recoveredJob.status).toBe('failed');
    expect(recoveredJob.errorMessage).toBe(STUCK_JOB_ERROR_MESSAGE);
    expect(recoveredJob.finishedAt).toBeTruthy();

    // 11. List sync jobs supports pagination & status filtering
    const listA = await app.inject({
      method: 'GET',
      url: '/api/sources/sync-jobs?page=1&pageSize=10',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(listA.statusCode).toBe(200);
    const listBody = listA.json<SyncJobListResponse>();
    expect(listBody.total).toBe(6);
    expect(listBody.page).toBe(1);
    expect(listBody.pageSize).toBe(10);
    expect(listBody.items[0]?.id).toBe(staleJob.id);

    const failedList = await app.inject({
      method: 'GET',
      url: '/api/sources/sync-jobs?status=failed',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(failedList.json<SyncJobListResponse>().total).toBe(2);
  });

  it('supports cross-source dedup (skip_existing, upgrade_if_better, keep_both) and records book_sources', async () => {
    const baseTxt = [
      '书名：星辰破晓',
      '作者：月下舟',
      '',
      '第一章 觉醒',
      '',
      '少年仰望星空，星辰之力涌入经脉。',
      '',
      '第二章 试炼',
      '',
      '星辉试炼塔第一层轰然开启。',
      '',
    ].join('\n');

    // Seed original book from alpha (2 chapters)
    const j1Res = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/dedup-1/' },
    });
    expect(j1Res.statusCode).toBe(201);

    const p1 = await processOneSyncJob({
      downloadBookFn: async () => ({
        title: '星辰破晓',
        author: '月下舟',
        description: '星辰大陆传奇',
        category: '玄幻奇幻',
        rawCategory: '东方玄幻',
        serialStatus: 'ongoing',
        coverUrl: null,
        txtContent: baseTxt,
        totalChapters: 2,
        fetchedChapters: 2,
        failedChapters: 0,
        chapters: [],
      }),
    });
    expect(p1?.status).toBe('completed');
    const origBookId = p1!.bookId!;

    // 1) skip_existing from alternate source gamma skips BEFORE download and records book_sources link
    const skipRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.gamma.test/1/1001/',
        duplicatePolicy: 'skip_existing',
      },
    });
    expect(skipRes.statusCode).toBe(201);

    let downloadCalledOnSkip = false;
    const pSkip = await processOneSyncJob({
      fetchBookTocFn: async (): Promise<BookTocResult> => ({
        title: '《星辰破晓》（精校版）',
        author: '作者：月下舟',
        description: '',
        category: '玄幻奇幻',
        rawCategory: '玄幻',
        serialStatus: 'ongoing',
        coverUrl: null,
        tocUrl: 'https://www.gamma.test/1/1001/index_1.html',
        chapters: [
          { title: '第一章 觉醒', url: 'https://www.gamma.test/1/1001/1.html' },
          { title: '第二章 试炼', url: 'https://www.gamma.test/1/1001/2.html' },
          { title: '第三章 进阶', url: 'https://www.gamma.test/1/1001/3.html' },
        ],
      }),
      downloadBookFn: async () => {
        downloadCalledOnSkip = true;
        throw new Error('Should not download when skipped');
      },
    });
    expect(downloadCalledOnSkip).toBe(false);
    expect(pSkip?.status).toBe('skipped');
    expect(pSkip?.bookId).toBe(origBookId);
    expect(pSkip?.skippedReason).toContain('跨源去重跳过');

    // Verify book_sources now has BOTH alpha (primary) and gamma (alternate)
    const detailAfterSkip = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${origBookId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(detailAfterSkip.sources).toHaveLength(2);
    expect(detailAfterSkip.sources.find((s) => s.sourceId === 'alpha')?.isPrimary).toBe(true);
    expect(detailAfterSkip.sources.find((s) => s.sourceId === 'gamma')?.isPrimary).toBe(false);

    // 2) upgrade_if_better with fewer/equal chapters (2 <= 2) skips
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.delta.test/2/2002/',
        duplicatePolicy: 'upgrade_if_better',
      },
    });
    const pSkipEqual = await processOneSyncJob({
      fetchBookTocFn: async (): Promise<BookTocResult> => ({
        title: '星辰破晓',
        author: '月下舟',
        description: '',
        category: '玄幻奇幻',
        rawCategory: null,
        serialStatus: 'ongoing',
        coverUrl: null,
        tocUrl: 'https://www.delta.test/2/2002/index_1.html',
        chapters: [
          { title: '第一章 觉醒', url: 'https://www.delta.test/2/2002/1.html' },
          { title: '第二章 试炼', url: 'https://www.delta.test/2/2002/2.html' },
        ],
      }),
      downloadBookFn: async () => {
        throw new Error('Should not download when existing is equally complete');
      },
    });
    expect(pSkipEqual?.status).toBe('skipped');
    expect(pSkipEqual?.skippedReason).toContain('现有版本已更完整');

    // 3) upgrade_if_better with MORE chapters (3 > 2) upgrades existing book in-place
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.gamma.test/1/1001/',
        duplicatePolicy: 'upgrade_if_better',
      },
    });
    const upgradedTxt = `${baseTxt}\n第三章 进阶\n\n星光破晓，少年正式踏入星海境。\n`;
    const pUpgrade = await processOneSyncJob({
      fetchBookTocFn: async (): Promise<BookTocResult> => ({
        title: '星辰破晓',
        author: '月下舟',
        description: '',
        category: '玄幻奇幻',
        rawCategory: '玄幻',
        serialStatus: 'completed',
        coverUrl: null,
        tocUrl: 'https://www.gamma.test/1/1001/index_1.html',
        chapters: [
          { title: '第一章 觉醒', url: 'https://www.gamma.test/1/1001/1.html' },
          { title: '第二章 试炼', url: 'https://www.gamma.test/1/1001/2.html' },
          { title: '第三章 进阶', url: 'https://www.gamma.test/1/1001/3.html' },
        ],
      }),
      downloadBookFn: async () => ({
        title: '星辰破晓',
        author: '月下舟',
        description: '',
        category: '玄幻奇幻',
        rawCategory: '玄幻',
        serialStatus: 'completed',
        coverUrl: null,
        txtContent: upgradedTxt,
        totalChapters: 3,
        fetchedChapters: 3,
        failedChapters: 0,
        chapters: [],
      }),
    });
    expect(pUpgrade?.status).toBe('completed');
    expect(pUpgrade?.bookId).toBe(origBookId);

    const detailAfterUpgrade = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${origBookId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(detailAfterUpgrade.chapterCount).toBe(3);
    expect(detailAfterUpgrade.sources.find((s) => s.sourceId === 'gamma')?.isPrimary).toBe(true);
    expect(detailAfterUpgrade.sources.find((s) => s.sourceId === 'alpha')?.isPrimary).toBe(false);

    // 4) keep_both creates a brand-new book copy even with identical content
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.epsilon.test/alpha/9_9001/',
        duplicatePolicy: 'keep_both',
      },
    });
    const pKeep = await processOneSyncJob({
      downloadBookFn: async () => ({
        title: '星辰破晓',
        author: '月下舟',
        description: '副本',
        category: '玄幻奇幻',
        rawCategory: null,
        serialStatus: 'completed',
        coverUrl: null,
        txtContent: upgradedTxt,
        totalChapters: 3,
        fetchedChapters: 3,
        failedChapters: 0,
        chapters: [],
      }),
    });
    expect(pKeep?.status).toBe('completed');
    expect(pKeep?.bookId).toBeTruthy();
    expect(pKeep?.bookId).not.toBe(origBookId);
  });

  it('enforces capacity-aware per-group concurrency (maxConcurrentJobs=2 for alpha, 1 for gamma-mirror)', async () => {
    // Queue 3 jobs on alpha (maxConcurrentJobs=2) and 2 jobs on gamma (gamma-mirror maxConcurrentJobs=1)
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/conc-1/' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/conc-2/' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/conc-3/' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.gamma.test/5/5001/' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.gamma.test/5/5002/' },
    });

    const activeBySource = new Map<string, number>();
    const maxBySource = new Map<string, number>();
    let activeTotal = 0;
    let maxTotal = 0;

    // Wait for all four claims (including idle slots) rather than assuming
    // the remote PG round trips fit within a fixed number of milliseconds.
    let release!: () => void;
    let claims = 0;
    const allClaimed = new Promise<void>((resolve) => { release = resolve; });
    const markClaim = () => { if (++claims === 4) release(); };
    const slowDownload = async (source: SourceRule, bookUrl: string): Promise<DownloadBookResult> => {
      activeTotal += 1;
      maxTotal = Math.max(maxTotal, activeTotal);
      const curSrc = (activeBySource.get(source.id) ?? 0) + 1;
      activeBySource.set(source.id, curSrc);
      maxBySource.set(source.id, Math.max(maxBySource.get(source.id) ?? 0, curSrc));

      markClaim();
      await allClaimed;

      activeTotal -= 1;
      activeBySource.set(source.id, (activeBySource.get(source.id) ?? 1) - 1);

      const suffix = bookUrl.split('/').filter(Boolean).pop() ?? 'x';
      return {
        title: `并发测试-${source.id}-${suffix}`,
        author: '并发作者',
        description: '',
        category: '科幻未来',
        rawCategory: null,
        serialStatus: 'ongoing',
        coverUrl: null,
        txtContent: `书名：并发测试-${source.id}-${suffix}\n作者：并发作者\n\n第一章 开端\n\n正文内容一二三四五。\n`,
        totalChapters: 1,
        fetchedChapters: 1,
        failedChapters: 0,
        chapters: [],
      };
    };

    // Launch 4 concurrent slots:
    // - alpha allows 2 simultaneous jobs (blocks the 3rd)
    // - gamma (gamma-mirror) allows 1 simultaneous job (blocks the 2nd)
    // - 4th slot gets null because both groups are at capacity!
    const slots = await Promise.all(Array.from({ length: 4 }, async () => {
      const result = await processOneSyncJob({ downloadBookFn: slowDownload });
      if (!result) markClaim();
      return result;
    }));

    const finishedBatch = slots.filter(Boolean);
    expect(finishedBatch).toHaveLength(3);
    expect(maxTotal).toBe(3);
    expect(maxBySource.get('alpha')).toBe(2);
    expect(maxBySource.get('gamma')).toBe(1);

    // Remaining alpha#3 and gamma#2 can now run concurrently
    const [r5, r6] = await Promise.all([
      processOneSyncJob({ downloadBookFn: slowDownload }),
      processOneSyncJob({ downloadBookFn: slowDownload }),
    ]);
    expect([r5?.sourceId, r6?.sourceId].sort()).toEqual(['alpha', 'gamma']);
    expect(r5?.status).toBe('completed');
    expect(r6?.status).toBe('completed');
  });

  it('compares the whole TOC, fetches only appended chapters and preserves old bytes on failure', async () => {
    const url = 'https://www.alpha.test/book/refresh-1234/';
    const title = '增量追更测试';
    const meta = { title, author: '张三', description: '', category: null, rawCategory: null,
      serialStatus: 'ongoing' as const, coverUrl: null };
    const chapters = ['第１章 起', '第2章 无名', '第3章 路', '第4章 归'].map((name, index) => ({
      title: name, index, url: url + index + '.html', content: '此处为正文，测试中文😀' + index,
      status: 'fetched' as const,
    }));
    const makeResult = (items: DownloadedChapter[]): DownloadBookResult => {
      const assembled = assembleTxtWithChapters(title, meta.author, items);
      return {
        ...meta, txtContent: assembled.txtContent, assembledChapters: assembled.chapters,
        chapters: items, totalChapters: items.length,
        fetchedChapters: assembled.chapters.length, failedChapters: items.length - assembled.chapters.length,
      };
    };
    const enqueue = async (bookId?: string) => {
      const response = await app.inject({
        method: 'POST', url: '/api/sources/sync-jobs', headers: { authorization: `Bearer ${tokenA}` },
        payload: { url, bookId, maxRetries: 1 },
      });
      expect(response.statusCode).toBe(201);
      return response.json<SyncJob>();
    };
    const original = makeResult(chapters.slice(0, 2));
    await enqueue();
    const seed = await processOneSyncJob({ downloadBookFn: async () => original });
    const id = seed!.bookId!;
    const row = async () => (await iso.db.select().from(books).where(eq(books.id, id)))[0]!;
    const initial = await row();
    const auth = { authorization: `Bearer ${tokenA}` };
    await app.inject({
      method: 'PUT', url: `/api/books/${id}/progress`, headers: auth,
      payload: { chapterIndex: 1, scrollRatio: 0.33 },
    });
    const toc = (items: DownloadedChapter[]) => ({
      ...meta, tocUrl: url, chapters: items.map(ch => ({
        url: ch.url, title: ch.title.normalize('NFKC').replace(' ', ''),
      })),
    });
    for (const items of [chapters.slice(0, 2), chapters.slice(0, 1), [chapters[1]!, chapters[0]!, chapters[2]!]]) {
      await enqueue(id);
      const skipped = await processOneSyncJob({
        fetchBookTocFn: async () => toc(items),
        downloadBookFn: async () => { throw new Error('must not request a chapter'); },
      });
      expect(skipped?.status).toBe('skipped');
      expect((await row()).fileRelPath).toBe(initial.fileRelPath);
    }
    const refresh = await enqueue(id);
    const retry = await processOneSyncJob({
      fetchBookTocFn: async () => toc(chapters),
      downloadBookFn: async (_source, _url, options) => {
        expect(options?.startIndex).toBe(2);
        const third = chapters[2]!;
        await options?.onChapterResult?.(third);
        return makeResult([third, { ...chapters[3]!, status: 'failed', content: '' }]);
      },
    });
    expect(retry?.status).toBe('pending');
    expect((await row()).fileRelPath).toBe(initial.fileRelPath);
    await iso.db.update(syncJobs).set({ nextRetryAt: null, autoRefresh: true }).where(eq(syncJobs.id, refresh.id));
    chapters[2]!.url = url + 'revised.html';
    const completed = await processOneSyncJob({
      fetchBookTocFn: async () => toc(chapters),
      downloadBookFn: async (_source, _url, options) => {
        expect(options?.startIndex).toBe(2);
        expect(options?.existingChapters?.has(2)).toBeFalsy();
        return makeResult(chapters.slice(2));
      },
    });
    expect(completed).toMatchObject({ status: 'completed', totalChapters: 4, fetchedChapters: 4, bookId: id });
    const detail = await app.inject({ method: 'GET', url: `/api/books/${id}`, headers: auth });
    expect(detail.json<Book>().readingProgress).toMatchObject({ chapterIndex: 1, scrollRatio: 0.33 });
    const download = await app.inject({ method: 'GET', url: `/api/books/${id}/download`, headers: auth });
    expect(download.body).toBe(makeResult(chapters).txtContent);
    const index = await app.inject({ method: 'GET', url: `/api/books/${id}/chapters`, headers: auth });
    for (const item of index.json<ChapterListResponse>().chapters) {
      const ch = chapters[item.index]!;
      const range = download.rawPayload.subarray(item.byteOffset, item.byteOffset + item.byteLength);
      expect(range.toString()).toBe(ch.title + '\n\n' + ch.content);
    }
    await enqueue(id);
    await app.inject({ method: 'DELETE', url: `/api/books/${id}`, headers: auth });
    const stale = await processOneSyncJob({ downloadBookFn: async () => original });
    expect(stale?.status).toBe('skipped');
    expect(await row()).toBeUndefined();
  });

  it('checkpoints downloaded chapters on shutdown abort and resumes from disk cache', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/checkpoint-1/' },
    });
    const job = createRes.json<SyncJob>();

    const shutdownCtrl = new AbortController();
    const interrupted = await processOneSyncJob({
      signal: shutdownCtrl.signal,
      downloadBookFn: async (_source, _url, options) => {
        await options?.onChapterResult?.({
          index: 0,
          title: '第一章 断点',
          url: 'https://www.alpha.test/book/checkpoint-1/1.html',
          content: '第一章正文已经落盘缓存。',
          status: 'fetched',
        });
        shutdownCtrl.abort(new Error('SIGTERM'));
        throw createAbortError(shutdownCtrl.signal);
      },
    });

    // Must reset to pending (NOT failed) and preserve disk cache
    expect(interrupted?.status).toBe('pending');
    const cachedAfterAbort = await loadSyncChapters(job.id);
    expect(cachedAfterAbort.size).toBe(1);
    expect(cachedAfterAbort.get(0)?.title).toBe('第一章 断点');

    // Resume: worker passes cached chapter 0 via existingChapters
    let observedCachedCount = 0;
    const resumed = await processOneSyncJob({
      downloadBookFn: async (_source, _url, options) => {
        observedCachedCount = options?.existingChapters?.size ?? 0;
        const ch0 = options?.existingChapters?.get(0);
        expect(ch0?.status).toBe('fetched');
        const ch1: DownloadedChapter = {
          index: 1,
          title: '第二章 续传',
          url: 'https://www.alpha.test/book/checkpoint-1/2.html',
          content: '第二章正文在重启后继续完成。',
          status: 'fetched',
        };
        await options?.onChapterResult?.(ch1);
        return {
          title: '断点续传测试',
          author: '续传作者',
          description: '',
          category: '都市现实',
          rawCategory: '都市',
          serialStatus: 'ongoing',
          coverUrl: null,
          txtContent: `书名：断点续传测试\n作者：续传作者\n\n${ch0!.title}\n\n${ch0!.content}\n\n${ch1.title}\n\n${ch1.content}\n`,
          totalChapters: 2,
          fetchedChapters: 2,
          failedChapters: 0,
          chapters: [ch0!, ch1],
        };
      },
    });

    expect(observedCachedCount).toBe(1);
    expect(resumed?.status).toBe('completed');
    expect(resumed?.bookId).toBeTruthy();
    // Disk cache is cleaned up on full completion
    expect((await loadSyncChapters(job.id)).size).toBe(0);
  });

  it('persists partial_completed chapter failures and resolves them via POST /retry (failed_chapters_only)', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/partial-1/' },
    });
    const job = createRes.json<SyncJob>();

    // Cannot retry a pending job -> 409 SYNC_JOB_NOT_RETRYABLE
    const badRetry = await app.inject({
      method: 'POST',
      url: `/api/sources/sync-jobs/${job.id}/retry`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { mode: 'resume' },
    });
    expect(badRetry.statusCode).toBe(409);
    expect(badRetry.json<{ error: { code: string } }>().error.code).toBe('SYNC_JOB_NOT_RETRYABLE');

    const ch0: DownloadedChapter = {
      index: 0,
      title: '第一章 正常',
      url: 'https://www.alpha.test/book/partial-1/0.html',
      content: '秋风吹过长街，少年收起折扇步入茶楼，静听众人议论江湖旧事。',
      status: 'fetched',
    };
    const ch1Failed: DownloadedChapter = {
      index: 1,
      title: '第二章 缺章',
      url: 'https://www.alpha.test/book/partial-1/1.html',
      content: '',
      status: 'failed',
      error: 'HTTP 502 Bad Gateway',
    };
    const ch2: DownloadedChapter = {
      index: 2,
      title: '第三章 正常',
      url: 'https://www.alpha.test/book/partial-1/2.html',
      content: '夜色渐深，城外竹林中剑光一闪，黑衣来客终于显露身形。',
      status: 'fetched',
    };

    const partialResult = await processOneSyncJob({
      downloadBookFn: async (_source, _url, options) => {
        await options?.onChapterResult?.(ch0);
        await options?.onChapterResult?.(ch1Failed);
        await options?.onChapterResult?.(ch2);
        return {
          title: '缺章修复记',
          author: '补全者',
          description: '',
          category: '历史军事',
          rawCategory: '架空历史',
          serialStatus: 'ongoing',
          coverUrl: null,
          txtContent: `书名：缺章修复记\n作者：补全者\n\n${ch0.title}\n\n${ch0.content}\n\n${ch2.title}\n\n${ch2.content}\n`,
          totalChapters: 3,
          fetchedChapters: 2,
          failedChapters: 1,
          chapters: [ch0, ch1Failed, ch2],
        };
      },
    });

    expect(partialResult?.status).toBe('partial_completed');
    expect(partialResult?.fetchedChapters).toBe(2);
    expect(partialResult?.failedChapters).toBe(1);
    const partialBookId = partialResult!.bookId!;

    // Disk cache must still be preserved for partial_completed jobs
    expect((await loadSyncChapters(job.id)).size).toBe(3);

    // Job failures & book missing-chapters endpoints report the missing chapter
    const failuresRes = await app.inject({
      method: 'GET',
      url: `/api/sources/sync-jobs/${job.id}/failures`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(failuresRes.statusCode).toBe(200);
    const failures = failuresRes.json<SyncJobChapterFailureListResponse>().items;
    expect(failures).toHaveLength(1);
    expect(failures[0]?.chapterIndex).toBe(1);
    expect(failures[0]?.errorMessage).toContain('HTTP 502');
    expect(failures[0]?.resolvedAt).toBeNull();

    const missingRes = await app.inject({
      method: 'GET',
      url: `/api/books/${partialBookId}/missing-chapters`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(missingRes.statusCode).toBe(200);
    expect(missingRes.json<SyncJobChapterFailureListResponse>().items).toHaveLength(1);

    // Filter books by hasMissingChapters=true
    const missingBooks = (
      await app.inject({
        method: 'GET',
        url: '/api/books?hasMissingChapters=true',
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookListResponse>();
    expect(missingBooks.items.some((b) => b.id === partialBookId)).toBe(true);

    // Retry failed chapters only
    const retryRes = await app.inject({
      method: 'POST',
      url: `/api/sources/sync-jobs/${job.id}/retry`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { mode: 'failed_chapters_only' },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json<SyncJob>().status).toBe('pending');
    expect(retryRes.json<SyncJob>().attemptCount).toBe(0);

    // Worker re-runs with cached chapters 0 & 2 intact, and now fetches chapter 1
    const healed = await processOneSyncJob({
      downloadBookFn: async (_source, _url, options) => {
        expect(options?.existingChapters?.get(0)?.status).toBe('fetched');
        expect(options?.existingChapters?.get(2)?.status).toBe('fetched');
        const ch1Fixed: DownloadedChapter = {
          index: 1,
          title: '第二章 缺章',
          url: 'https://www.alpha.test/book/partial-1/1.html',
          content: '茶楼掌柜取出泛黄的密信，上面赫然记着三十年前的秘辛。',
          status: 'fetched',
        };
        return {
          title: '缺章修复记',
          author: '补全者',
          description: '',
          category: '历史军事',
          rawCategory: '架空历史',
          serialStatus: 'ongoing',
          coverUrl: null,
          txtContent: `书名：缺章修复记\n作者：补全者\n\n${ch0.title}\n\n${ch0.content}\n\n${ch1Fixed.title}\n\n${ch1Fixed.content}\n\n${ch2.title}\n\n${ch2.content}\n`,
          totalChapters: 3,
          fetchedChapters: 3,
          failedChapters: 0,
          chapters: [ch0, ch1Fixed, ch2],
        };
      },
    });

    expect(healed?.status).toBe('completed');
    expect(healed?.failedChapters).toBe(0);

    const bookAfterHeal = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${partialBookId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(bookAfterHeal.missingChapterCount).toBe(0);
    expect(bookAfterHeal.chapterCount).toBe(3);

    const missingAfterHeal = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${partialBookId}/missing-chapters`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<SyncJobChapterFailureListResponse>();
    expect(missingAfterHeal.items).toHaveLength(0);

    const failuresAfterHeal = (
      await app.inject({
        method: 'GET',
        url: `/api/sources/sync-jobs/${job.id}/failures`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<SyncJobChapterFailureListResponse>();
    expect(failuresAfterHeal.items).toHaveLength(1);
    expect(failuresAfterHeal.items[0]?.resolvedAt).toBeTruthy();
  });

  it('creates sync batches, resolves title items via search, archives unresolved items, and enforces batch isolation', async () => {
    // 1. Service-level batch with mocked search (1 URL, 1 resolved title, 1 unresolved title)
    const batch = await createSyncBatch(
      userAId,
      {
        name: '周末补书清单',
        duplicatePolicy: 'upgrade_if_better',
        tags: ['书单'],
        items: [
          { url: 'https://www.eta.test/12345/', title: '庚站直链' },
          { title: '凡人修仙传', author: '忘语' },
          { title: '完全不存在的神秘孤本', author: '无名氏' },
        ],
      },
      {
        searchSourcesFn: async (_rules, keyword) => {
          if (keyword === '凡人修仙传') {
            return {
              keyword,
              results: [
                {
                  sourceId: 'alpha',
                  sourceName: '甲站',
                  title: '凡人修仙传',
                  author: '忘语',
                  url: 'https://www.alpha.test/book/fanren-1/',
                },
              ],
              errors: [],
            };
          }
          return { keyword, results: [], errors: [] };
        },
      },
    );

    expect(batch.name).toBe('周末补书清单');
    expect(batch.totalItems).toBe(3);
    expect(batch.queuedCount).toBe(2);
    expect(batch.pendingCount).toBe(2);
    expect(batch.jobs).toHaveLength(2);
    expect(batch.jobs[0]?.sourceId).toBe('eta');
    expect(batch.jobs[1]?.sourceId).toBe('alpha');
    expect(batch.unresolvedItems).toHaveLength(1);
    expect(batch.unresolvedItems[0]?.title).toBe('完全不存在的神秘孤本');

    // 2. HTTP endpoints for batches + User B isolation
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/sources/sync-batches',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<SyncBatchListResponse>().items.some((b) => b.id === batch.id)).toBe(true);

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/sources/sync-batches/${batch.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json<SyncBatchDetail>().jobs).toHaveLength(2);

    const userBDetail = await app.inject({
      method: 'GET',
      url: `/api/sources/sync-batches/${batch.id}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(userBDetail.statusCode).toBe(404);

    // 3. HTTP POST /api/sources/sync-batches with URL items (1 valid, 1 unsupported URL archived)
    const httpBatchRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-batches',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        name: '直链批次',
        items: [
          { url: 'https://www.zeta.test/book/8888/' },
          { url: 'https://unsupported.example.net/book/9/', title: '未知站点书' },
        ],
      },
    });
    expect(httpBatchRes.statusCode).toBe(201);
    const httpBatch = httpBatchRes.json<SyncBatchDetail>();
    expect(httpBatch.queuedCount).toBe(1);
    expect(httpBatch.unresolvedItems).toHaveLength(1);
    expect(httpBatch.unresolvedItems[0]?.title).toBe('未知站点书');

    // Cancel those queued batch jobs so they don't interfere with later tests
    for (const j of [...batch.jobs, ...httpBatch.jobs]) {
      await app.inject({
        method: 'POST',
        url: `/api/sources/sync-jobs/${j.id}/cancel`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
    }
  });

  it('preserves user-locked category on re-sync and supports category & serialStatus filtering and aggregation', async () => {
    // Create a synced book with crawler-inferred category
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/cat-lock-1/' },
    });

    const p1 = await processOneSyncJob({
      downloadBookFn: async () => ({
        title: '分类锁定测试',
        author: '分类作者',
        description: '',
        category: '仙侠修真',
        rawCategory: '修真文明',
        serialStatus: 'ongoing',
        coverUrl: null,
        txtContent: '书名：分类锁定测试\n作者：分类作者\n\n第一章 序幕\n\n修真世界初启。\n',
        totalChapters: 1,
        fetchedChapters: 1,
        failedChapters: 0,
        chapters: [],
      }),
    });
    const bookId = p1!.bookId!;

    // User manually overrides category -> categoryLocked becomes true
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/books/${bookId}`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { category: '科幻未来', serialStatus: 'completed' },
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = patchRes.json<Book>();
    expect(patched.category).toBe('科幻未来');
    expect(patched.categoryLocked).toBe(true);
    expect(patched.serialStatus).toBe('completed');

    // Re-sync from crawler claiming '都市现实' must NOT overwrite locked category
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/cat-lock-1/', bookId },
    });
    await processOneSyncJob({
      downloadBookFn: async () => ({
        title: '分类锁定测试',
        author: '分类作者',
        description: '',
        category: '都市现实',
        rawCategory: '都市生活',
        serialStatus: 'ongoing',
        coverUrl: null,
        txtContent: '书名：分类锁定测试\n作者：分类作者\n\n第一章 序幕\n\n修真世界初启。\n\n第二章 后续\n\n继续冒险。\n',
        totalChapters: 2,
        fetchedChapters: 2,
        failedChapters: 0,
        chapters: [],
      }),
    });

    const afterResync = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${bookId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(afterResync.category).toBe('科幻未来');
    expect(afterResync.categoryLocked).toBe(true);

    // Create an uncategorized book to test category=uncategorized & GET /api/books/categories
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.eta.test/99999/' },
    });
    const pUncat = await processOneSyncJob({
      downloadBookFn: async () => ({
        title: '无分类测试书',
        author: '佚名',
        description: '',
        category: null,
        rawCategory: null,
        serialStatus: 'unknown',
        coverUrl: null,
        txtContent: '书名：无分类测试书\n作者：佚名\n\n第一章 引子\n\n无分类正文内容。\n',
        totalChapters: 1,
        fetchedChapters: 1,
        failedChapters: 0,
        chapters: [],
      }),
    });
    const uncatBookId = pUncat!.bookId!;

    const categoriesRes = await app.inject({
      method: 'GET',
      url: '/api/books/categories',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(categoriesRes.statusCode).toBe(200);
    const categories = categoriesRes.json<{ items: CategoryCount[] }>().items;
    expect(categories.some((c) => c.category === '科幻未来' && c.count >= 1)).toBe(true);
    expect(categories.some((c) => c.category === 'uncategorized' && c.count >= 1)).toBe(true);

    const sciFiList = (
      await app.inject({
        method: 'GET',
        url: `/api/books?category=${encodeURIComponent('科幻未来')}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookListResponse>();
    expect(sciFiList.items.some((b) => b.id === bookId)).toBe(true);
    expect(sciFiList.items.every((b) => b.category === '科幻未来')).toBe(true);

    const uncatList = (
      await app.inject({
        method: 'GET',
        url: '/api/books?category=uncategorized',
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookListResponse>();
    expect(uncatList.items.some((b) => b.id === uncatBookId)).toBe(true);
    expect(uncatList.items.every((b) => b.category === null)).toBe(true);
  });

  it('defers jobs on SourceCircuitOpenError without incrementing attemptCount and excludes sibling mirror sources in rateLimitGroup', async () => {
    resetSourceLimiters();

    // 1) SourceCircuitOpenError must defer to pending WITHOUT incrementing attemptCount (even at maxRetries)
    const circuitCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.gamma.test/77/7701/',
        maxRetries: 2,
      },
    });
    expect(circuitCreate.statusCode).toBe(201);
    const circuitJob = circuitCreate.json<SyncJob>();

    // Pretend job already had attemptCount === maxRetries (2); hitting an open circuit must NOT exhaust it
    await iso.db
      .update(syncJobs)
      .set({ attemptCount: 2 })
      .where(eq(syncJobs.id, circuitJob.id));

    const beforeMs = Date.now();
    const deferred = await processOneSyncJob({
      fetchBookTocFn: async () => {
        throw new SourceCircuitOpenError('gamma-mirror', 120_000);
      },
    });
    expect(deferred).not.toBeNull();
    expect(deferred?.id).toBe(circuitJob.id);
    expect(deferred?.status).toBe('pending');
    expect(deferred?.attemptCount).toBe(2);
    expect(deferred?.errorCode).toBe('rate_limited');
    expect(deferred?.errorMessage).toContain('gamma-mirror');
    expect(deferred?.nextRetryAt).toBeTruthy();
    expect(new Date(deferred!.nextRetryAt!).getTime()).toBeGreaterThanOrEqual(beforeMs + 115_000);

    // Cancel circuitJob so the next sub-test starts with a clean queue
    await app.inject({
      method: 'POST',
      url: `/api/sources/sync-jobs/${circuitJob.id}/cancel`,
      headers: { authorization: `Bearer ${tokenA}` },
    });

    // 2) Mirror rateLimitGroup (gamma + delta + epsilon -> gamma-mirror):
    //    While gamma is running, claimNextPendingSyncJob must skip delta & epsilon and claim alpha instead
    const d8Create = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.gamma.test/88/8801/' },
    });
    const xalphaCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.delta.test/88/8802/' },
    });
    const epsilonCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.epsilon.test/alpha/88_8803/' },
    });
    const alphaCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.alpha.test/book/8804/' },
    });

    const d8Job = d8Create.json<SyncJob>();
    const xalphaJob = xalphaCreate.json<SyncJob>();
    const epsilonJob = epsilonCreate.json<SyncJob>();
    const alphaJob = alphaCreate.json<SyncJob>();

    // Claim #1 gets gamma
    const claimed1 = await claimNextPendingSyncJob();
    expect(claimed1?.id).toBe(d8Job.id);

    // Claim #2 must skip sibling mirrors delta & epsilon and claim alpha
    const claimed2 = await claimNextPendingSyncJob();
    expect(claimed2?.id).toBe(alphaJob.id);

    // Claim #3 gets null while gamma (in gamma-mirror) is still running
    const claimed3 = await claimNextPendingSyncJob();
    expect(claimed3).toBeNull();

    // Mark gamma and alpha completed, then trip gamma-mirror circuit breaker
    await iso.db
      .update(syncJobs)
      .set({ status: 'completed', finishedAt: new Date() })
      .where(eq(syncJobs.id, d8Job.id));
    await iso.db
      .update(syncJobs)
      .set({ status: 'completed', finishedAt: new Date() })
      .where(eq(syncJobs.id, alphaJob.id));

    const mirrorLimiter = getSourceLimiter('gamma-mirror', {
      circuitThreshold: 2,
      circuitCooldownMs: 60_000,
    });
    mirrorLimiter.recordFailure({ backoff: true });
    mirrorLimiter.recordFailure({ backoff: true });
    expect(mirrorLimiter.isCircuitOpen()).toBe(true);

    // With gamma-mirror circuit open, neither delta nor epsilon may be claimed
    expect(await claimNextPendingSyncJob()).toBeNull();

    // Once circuit resets, delta becomes claimable again
    resetSourceLimiters();
    const claimedAfterReset = await claimNextPendingSyncJob();
    expect(claimedAfterReset?.id).toBe(xalphaJob.id);

    // Clean up remaining test jobs
    await iso.db
      .update(syncJobs)
      .set({ status: 'cancelled', finishedAt: new Date() })
      .where(eq(syncJobs.id, xalphaJob.id));
    await iso.db
      .update(syncJobs)
      .set({ status: 'cancelled', finishedAt: new Date() })
      .where(eq(syncJobs.id, epsilonJob.id));
  });

  it('backfills missing category and serialStatus on existing book when TOC pre-check skips duplicate', async () => {
    // Seed an uncategorized book with serialStatus = 'unknown'
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.eta.test/77777/' },
    });
    const seed = await processOneSyncJob({
      downloadBookFn: async () => ({
        title: '补全元数据测试书',
        author: '补全作者',
        description: '',
        category: null,
        rawCategory: null,
        serialStatus: 'unknown',
        coverUrl: null,
        txtContent: '书名：补全元数据测试书\n作者：补全作者\n\n第一章 起\n\n正文一。\n\n第二章 承\n\n正文二。\n',
        totalChapters: 2,
        fetchedChapters: 2,
        failedChapters: 0,
        chapters: [],
      }),
    });
    expect(seed?.status).toBe('completed');
    const bookId = seed!.bookId!;

    // Queue duplicate from alpha with same chapter count -> TOC pre-check skips, but backfills category & serialStatus
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/backfill-77777/',
        duplicatePolicy: 'upgrade_if_better',
      },
    });
    const skipped = await processOneSyncJob({
      fetchBookTocFn: async (): Promise<BookTocResult> => ({
        title: '补全元数据测试书',
        author: '补全作者',
        description: '',
        category: '仙侠修真',
        rawCategory: '修真小说',
        serialStatus: 'completed',
        coverUrl: null,
        tocUrl: 'https://www.alpha.test/book/backfill-77777/',
        chapters: [
          { title: '第一章 起', url: 'https://www.alpha.test/book/backfill-77777/1.html' },
          { title: '第二章 承', url: 'https://www.alpha.test/book/backfill-77777/2.html' },
        ],
      }),
      downloadBookFn: async () => {
        throw new Error('Should not download skipped duplicate');
      },
    });
    expect(skipped?.status).toBe('skipped');

    const updated = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${bookId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(updated.category).toBe('仙侠修真');
    expect(updated.rawCategory).toBe('修真小说');
    expect(updated.serialStatus).toBe('completed');
  });

  it('preserves authoritative assembledChapters through sync worker without phantom chapter splits', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { url: 'https://www.zeta.test/book/authoritative-999/' },
    });

    const syncedChapters: DownloadedChapter[] = [
      {
        index: 0,
        title: '第1章 真章一',
        url: 'https://www.zeta.test/book/authoritative-999/1.html',
        content: '正文里夹杂着：\n\n第一章 故事会\n\n第二章 幻影分章\n\n依然属于第一章。',
        status: 'fetched',
      },
      {
        index: 1,
        title: '第2章 真章二',
        url: 'https://www.zeta.test/book/authoritative-999/2.html',
        content: '第二章真正内容。',
        status: 'fetched',
      },
    ];
    const assembled = assembleTxtWithChapters('权威章节测试书', '测试作者', syncedChapters);

    const processed = await processOneSyncJob({
      downloadBookFn: async () => ({
        title: '权威章节测试书',
        author: '测试作者',
        description: '',
        category: '历史军事',
        rawCategory: '历史',
        serialStatus: 'completed',
        coverUrl: null,
        txtContent: assembled.txtContent,
        assembledChapters: assembled.chapters,
        totalChapters: 2,
        fetchedChapters: 2,
        failedChapters: 0,
        chapters: syncedChapters,
      }),
    });

    expect(processed?.status).toBe('completed');
    const bookId = processed!.bookId!;

    const detail = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${bookId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(detail.chapterCount).toBe(2);

    const ch0 = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${bookId}/chapters/0`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<ChapterDetail>();
    expect(ch0.title).toBe('第1章 真章一');
    expect(ch0.content).toContain('第一章 故事会');
    expect(ch0.content).toContain('依然属于第一章。');
  });

  it('auto-patches small partial_completed jobs when autoPatchPartial is enabled and settles after maxRetries', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/autopatch-1/',
        maxRetries: 1,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdJob = createRes.json<SyncJob>();

    const partialChapters: DownloadedChapter[] = [
      {
        index: 0,
        title: '第一章 已成功',
        url: 'https://www.alpha.test/book/autopatch-1/1.html',
        content: '第一章正文内容。',
        status: 'fetched',
      },
      {
        index: 1,
        title: '第二章 暂时失败',
        url: 'https://www.alpha.test/book/autopatch-1/2.html',
        content: '',
        status: 'failed',
        error: 'HTTP 502',
      },
    ];
    const partialAssembled = assembleTxtWithChapters('自动补章书', '补章作者', partialChapters);

    // Run 1: partial failure (1 <= 30, attempt 0 < maxRetries 1) -> ingests book & requeues with cooldown
    const firstPass = await processOneSyncJob({
      autoPatchPartial: true,
      autoPatchCooldownMs: 60_000,
      downloadBookFn: async (_source, _url, options) => {
        for (const ch of partialChapters) {
          await options?.onChapterResult?.(ch);
        }
        return {
          title: '自动补章书',
          author: '补章作者',
          description: '',
          category: '玄幻奇幻',
          rawCategory: '玄幻',
          serialStatus: 'completed',
          coverUrl: null,
          txtContent: partialAssembled.txtContent,
          assembledChapters: partialAssembled.chapters,
          totalChapters: 2,
          fetchedChapters: 1,
          failedChapters: 1,
          chapters: partialChapters,
        };
      },
    });

    expect(firstPass?.id).toBe(createdJob.id);
    expect(firstPass?.status).toBe('pending');
    expect(firstPass?.attemptCount).toBe(1);
    expect(firstPass?.bookId).toBeTruthy();
    expect(firstPass?.nextRetryAt).toBeTruthy();
    expect(firstPass?.finishedAt).toBeNull();

    const bookId = firstPass!.bookId!;
    const cachedAfterPartial = await loadSyncChapters(createdJob.id);
    expect(cachedAfterPartial.size).toBe(2);

    const bookAfterPartial = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${bookId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(bookAfterPartial.chapterCount).toBe(1);
    expect(bookAfterPartial.missingChapterCount).toBe(1);

    // Cooldown prevents immediate re-claim
    expect(await claimNextPendingSyncJob()).toBeNull();

    // Advance cooldown so auto-patch can run
    await iso.db
      .update(syncJobs)
      .set({ nextRetryAt: new Date(Date.now() - 1000) })
      .where(eq(syncJobs.id, createdJob.id));

    const recoveredChapters: DownloadedChapter[] = [
      partialChapters[0]!,
      {
        index: 1,
        title: '第二章 补全成功',
        url: 'https://www.alpha.test/book/autopatch-1/2.html',
        content: '第二章已补抓成功。',
        status: 'fetched',
      },
    ];
    const recoveredAssembled = assembleTxtWithChapters('自动补章书', '补章作者', recoveredChapters);

    // Run 2: recovers missing chapter -> upgrades same book in-place to completed & clears cache
    let sawExistingCount = 0;
    const secondPass = await processOneSyncJob({
      autoPatchPartial: true,
      downloadBookFn: async (_source, _url, options) => {
        sawExistingCount = options?.existingChapters?.size ?? 0;
        return {
          title: '自动补章书',
          author: '补章作者',
          description: '',
          category: '玄幻奇幻',
          rawCategory: '玄幻',
          serialStatus: 'completed',
          coverUrl: null,
          txtContent: recoveredAssembled.txtContent,
          assembledChapters: recoveredAssembled.chapters,
          totalChapters: 2,
          fetchedChapters: 2,
          failedChapters: 0,
          chapters: recoveredChapters,
        };
      },
    });

    expect(sawExistingCount).toBe(2);
    expect(secondPass?.id).toBe(createdJob.id);
    expect(secondPass?.status).toBe('completed');
    expect(secondPass?.bookId).toBe(bookId);
    expect(secondPass?.failedChapters).toBe(0);
    expect(secondPass?.finishedAt).toBeTruthy();
    expect((await loadSyncChapters(createdJob.id)).size).toBe(0);

    const bookAfterRecovery = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${bookId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(bookAfterRecovery.chapterCount).toBe(2);
    expect(bookAfterRecovery.missingChapterCount).toBe(0);

    // Verify exhaustion: when maxRetries=0, autoPatchPartial settles immediately into partial_completed
    const exhaustedRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/autopatch-exhausted/',
        maxRetries: 0,
      },
    });
    expect(exhaustedRes.statusCode).toBe(201);

    const exhaustedPass = await processOneSyncJob({
      autoPatchPartial: true,
      downloadBookFn: async () => ({
        title: '自动补章耗尽书',
        author: '补章作者',
        description: '',
        category: null,
        rawCategory: null,
        serialStatus: 'unknown',
        coverUrl: null,
        txtContent: partialAssembled.txtContent,
        assembledChapters: partialAssembled.chapters,
        totalChapters: 2,
        fetchedChapters: 1,
        failedChapters: 1,
        chapters: partialChapters,
      }),
    });
    expect(exhaustedPass?.status).toBe('partial_completed');
    expect(exhaustedPass?.nextRetryAt).toBeNull();
    expect(exhaustedPass?.finishedAt).toBeTruthy();
  });

  it('never locks categoryLocked on automated sync and resolves multi-source category consensus', async () => {
    const title = '太荒吞天诀';
    const author = '铁马飞桥';
    const normTitle = normalizeBookTitle(title);
    const normAuthor = normalizeBookAuthor(author);

    // Seed multi-source catalog_entries: alpha says 历史军事 (w=1), eta & zeta say 玄幻奇幻 (w=2 each)
    await iso.db.insert(catalogEntries).values([
      {
        userId: userAId,
        sourceId: 'alpha',
        sourceName: '甲站',
        feedKey: 'rank',
        tier: 1,
        sourceUrl: 'https://www.alpha.test/book/taihuang-consensus/',
        title,
        author,
        normTitle,
        normAuthor,
        rawCategory: '历史军事',
        category: '历史军事',
        serialStatus: 'ongoing',
        status: 'discovered',
      },
      {
        userId: userAId,
        sourceId: 'eta',
        sourceName: '庚站',
        feedKey: 'rank',
        tier: 1,
        sourceUrl: 'https://www.eta.test/taihuang-consensus/',
        title,
        author,
        normTitle,
        normAuthor,
        rawCategory: '玄幻奇幻',
        category: '玄幻奇幻',
        serialStatus: 'ongoing',
        status: 'discovered',
      },
      {
        userId: userAId,
        sourceId: 'zeta',
        sourceName: '己站',
        feedKey: 'finished',
        tier: 1,
        sourceUrl: 'https://www.zeta.test/book/taihuang-consensus/',
        title,
        author,
        normTitle,
        normAuthor,
        rawCategory: '玄幻',
        category: '玄幻奇幻',
        serialStatus: 'ongoing',
        status: 'discovered',
      },
    ]);

    // Enqueue sync job from alpha WITH job.category = '历史军事' (as catalog crawler does)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        sourceId: 'alpha',
        url: 'https://www.alpha.test/book/taihuang-consensus/',
        title,
        author,
        category: '历史军事',
      },
    });
    expect(createRes.statusCode).toBe(201);

    const chapters: DownloadedChapter[] = [
      {
        index: 0,
        title: '第一章 太荒鼎',
        url: 'https://www.alpha.test/book/taihuang-consensus/1.html',
        content: '太荒世界灵气充沛，柳无邪开启吞天神鼎。',
        status: 'fetched',
      },
    ];
    const assembled = assembleTxtWithChapters(title, author, chapters);

    const jobResult = await processOneSyncJob({
      downloadBookFn: async () => ({
        title,
        author,
        description: '玄幻修真巨著',
        category: '历史军事',
        rawCategory: '历史军事',
        serialStatus: 'ongoing',
        coverUrl: null,
        txtContent: assembled.txtContent,
        assembledChapters: assembled.chapters,
        totalChapters: 1,
        fetchedChapters: 1,
        failedChapters: 0,
        chapters,
      }),
    });
    expect(jobResult?.status).toBe('completed');
    expect(jobResult?.bookId).toBeTruthy();

    const syncedBook = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${jobResult!.bookId!}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();

    // Multi-source consensus (玄幻奇幻 w=4 > 历史军事 w=1) won, AND categoryLocked stayed false!
    expect(syncedBook.category).toBe('玄幻奇幻');
    expect(syncedBook.categoryLocked).toBe(false);

    // Manually corrupt unlocked book category back to '历史军事' and verify reconcileAutoSyncedCategories fixes it
    await iso.db
      .update(books)
      .set({ category: '历史军事', categoryLocked: false })
      .where(eq(books.id, syncedBook.id));

    const reconcileRes = await reconcileAutoSyncedCategories(userAId);
    expect(reconcileRes.updated).toBeGreaterThanOrEqual(1);
    expect(reconcileRes.updates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bookId: syncedBook.id,
          from: '历史军事',
          to: '玄幻奇幻',
        }),
      ]),
    );
  });

  it('handles permanent ChapterMissingError in autoPatchPartial: skips pure-permanent jobs, patches mixed jobs, and skips confirmed permanent holes on retry', async () => {
    // Case 1: Book with ONLY permanent upstream missing chapters settles immediately to partial_completed
    const permOnlyCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/perm-only-holes/',
        maxRetries: 3,
      },
    });
    expect(permOnlyCreate.statusCode).toBe(201);
    const permOnlyJobId = permOnlyCreate.json<SyncJob>().id;

    const permOnlyChapters: DownloadedChapter[] = [
      {
        index: 0,
        title: '第一章 正常',
        url: 'https://www.alpha.test/book/perm-only-holes/1.html',
        content: '第一章正常内容。',
        status: 'fetched',
      },
      {
        index: 1,
        title: '第二章 永久缺失',
        url: 'https://www.alpha.test/book/perm-only-holes/2.html',
        content: '',
        status: 'failed',
        error: 'Chapter missing (章节内容缺失或章节不存在)',
        permanent: true,
      },
    ];
    const permOnlyAssembled = assembleTxtWithChapters('纯永久缺章书', '测试作者', permOnlyChapters);

    const permOnlyResult = await processOneSyncJob({
      autoPatchPartial: true,
      autoPatchCooldownMs: 0,
      downloadBookFn: async () => ({
        title: '纯永久缺章书',
        author: '测试作者',
        description: '',
        category: '玄幻奇幻',
        rawCategory: '玄幻',
        serialStatus: 'completed',
        coverUrl: null,
        txtContent: permOnlyAssembled.txtContent,
        assembledChapters: permOnlyAssembled.chapters,
        totalChapters: 2,
        fetchedChapters: 1,
        failedChapters: 1,
        chapters: permOnlyChapters,
      }),
    });

    expect(permOnlyResult?.id).toBe(permOnlyJobId);
    expect(permOnlyResult?.status).toBe('partial_completed');
    expect(permOnlyResult?.nextRetryAt).toBeNull();
    expect(permOnlyResult?.finishedAt).toBeTruthy();

    const permFailures = (
      await app.inject({
        method: 'GET',
        url: `/api/sources/sync-jobs/${permOnlyJobId}/failures`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<SyncJobChapterFailureListResponse>();
    expect(permFailures.items).toHaveLength(1);
    expect(permFailures.items[0]?.isPermanent).toBe(true);

    // Case 2: Mixed book with 25 permanent missing + 5 transient timeouts STILL triggers autoPatchPartial!
    const mixedCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/mixed-perm-transient/',
        maxRetries: 3,
      },
    });
    expect(mixedCreate.statusCode).toBe(201);
    const mixedJobId = mixedCreate.json<SyncJob>().id;

    const mixedChaptersAttempt1: DownloadedChapter[] = [
      {
        index: 0,
        title: '第1章 正常',
        url: 'https://www.alpha.test/book/mixed-perm-transient/1.html',
        content: '正常章节内容。',
        status: 'fetched',
      },
      ...Array.from({ length: 25 }, (_, i): DownloadedChapter => ({
        index: i + 1,
        title: `第${i + 2}章 永久缺失`,
        url: `https://www.alpha.test/book/mixed-perm-transient/${i + 2}.html`,
        content: '',
        status: 'failed',
        error: 'Chapter missing (章节内容缺失或章节不存在)',
        permanent: true,
      })),
      ...Array.from({ length: 5 }, (_, i): DownloadedChapter => ({
        index: 26 + i,
        title: `第${27 + i}章 临时超时`,
        url: `https://www.alpha.test/book/mixed-perm-transient/${27 + i}.html`,
        content: '',
        status: 'failed',
        error: 'Request timeout after 8000ms',
        permanent: false,
      })),
    ];
    const mixedAssembled1 = assembleTxtWithChapters('混合缺章书', '测试作者', mixedChaptersAttempt1);

    // Attempt 1: 25 permanent + 5 transient -> transientCount = 5 <= 30 -> schedules auto-patch!
    const mixedPass1 = await processOneSyncJob({
      autoPatchPartial: true,
      autoPatchCooldownMs: 0,
      downloadBookFn: async (_source, _url, options) => {
        expect(options?.skipFailedIndices).toBeUndefined();
        return {
          title: '混合缺章书',
          author: '测试作者',
          description: '',
          category: '玄幻奇幻',
          rawCategory: '玄幻',
          serialStatus: 'completed',
          coverUrl: null,
          txtContent: mixedAssembled1.txtContent,
          assembledChapters: mixedAssembled1.chapters,
          totalChapters: 31,
          fetchedChapters: 1,
          failedChapters: 30,
          chapters: mixedChaptersAttempt1,
        };
      },
    });
    expect(mixedPass1?.id).toBe(mixedJobId);
    expect(mixedPass1?.status).toBe('pending');
    expect(mixedPass1?.attemptCount).toBe(1);

    // Attempt 2: permanent holes fail a second time (attempts -> 2), 4 transient heal, 1 transient still fails
    const mixedChaptersAttempt2: DownloadedChapter[] = mixedChaptersAttempt1.map((ch) => {
      if (ch.index >= 26 && ch.index <= 29) {
        return { ...ch, status: 'fetched', content: `补抓成功 ${ch.index}`, error: undefined };
      }
      return ch;
    });
    const mixedAssembled2 = assembleTxtWithChapters('混合缺章书', '测试作者', mixedChaptersAttempt2);

    const mixedPass2 = await processOneSyncJob({
      autoPatchPartial: true,
      autoPatchCooldownMs: 0,
      downloadBookFn: async () => ({
        title: '混合缺章书',
        author: '测试作者',
        description: '',
        category: '玄幻奇幻',
        rawCategory: '玄幻',
        serialStatus: 'completed',
        coverUrl: null,
        txtContent: mixedAssembled2.txtContent,
        assembledChapters: mixedAssembled2.chapters,
        totalChapters: 31,
        fetchedChapters: 5,
        failedChapters: 26,
        chapters: mixedChaptersAttempt2,
      }),
    });
    expect(mixedPass2?.status).toBe('pending');
    expect(mixedPass2?.attemptCount).toBe(2);

    // Attempt 3: confirmed permanent chapters (attempts >= 2) are passed in skipFailedIndices!
    // Last transient chapter heals -> 0 transient left -> settles cleanly to partial_completed!
    let sawSkipCount = 0;
    const mixedChaptersAttempt3: DownloadedChapter[] = mixedChaptersAttempt2.map((ch) => {
      if (ch.index === 30) {
        return { ...ch, status: 'fetched', content: '最后一章临时超时补抓成功', error: undefined };
      }
      return ch;
    });
    const mixedAssembled3 = assembleTxtWithChapters('混合缺章书', '测试作者', mixedChaptersAttempt3);

    const mixedPass3 = await processOneSyncJob({
      autoPatchPartial: true,
      autoPatchCooldownMs: 0,
      downloadBookFn: async (_source, _url, options) => {
        sawSkipCount = options?.skipFailedIndices?.size ?? 0;
        return {
          title: '混合缺章书',
          author: '测试作者',
          description: '',
          category: '玄幻奇幻',
          rawCategory: '玄幻',
          serialStatus: 'completed',
          coverUrl: null,
          txtContent: mixedAssembled3.txtContent,
          assembledChapters: mixedAssembled3.chapters,
          totalChapters: 31,
          fetchedChapters: 6,
          failedChapters: 25,
          chapters: mixedChaptersAttempt3,
        };
      },
    });
    expect(sawSkipCount).toBe(25);
    expect(mixedPass3?.status).toBe('partial_completed');
    expect(mixedPass3?.failedChapters).toBe(25);
    expect(mixedPass3?.nextRetryAt).toBeNull();

    // Case 3: Job aborting with ChapterMissingError fails fast as non-retryable empty_content
    const abortMissingCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.alpha.test/book/all-missing-abort/',
        maxRetries: 3,
      },
    });
    expect(abortMissingCreate.statusCode).toBe(201);

    const abortMissingResult = await processOneSyncJob({
      downloadBookFn: async () => {
        throw new ChapterMissingError('甲站: aborted after 150 consecutive missing chapters');
      },
    });
    expect(abortMissingResult?.status).toBe('failed');
    expect(abortMissingResult?.errorCode).toBe('empty_content');
    expect(abortMissingResult?.attemptCount).toBe(1);
    expect(abortMissingResult?.nextRetryAt).toBeNull();
  });
});
