import type {
  Book,
  ChapterDetail,
  ChapterListResponse,
  InBookSearchResponse,
  SourceInfo,
  SyncJob,
  SyncJobListResponse,
} from '@folio/dto';
import {
  createAbortError,
  type DownloadBookOptions,
  type DownloadBookResult,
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
import { syncJobs } from '../db/schema.js';
import { closeIsolatedDb, connectIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';
import { parseSourceIdsFilter, searchAcrossSources } from './sources.service.js';
import {
  processOneSyncJob,
  recoverStuckSyncJobs,
  STUCK_JOB_ERROR_MESSAGE,
} from './sync-worker.js';

const isoCtx = inject('isolatedDb');
const runDb = isoCtx.available ? describe : describe.skip;

describe('sources service helpers (unit)', () => {
  it('parses comma-separated and array source filters and forwards options to searchSourcesFn', async () => {
    expect(parseSourceIdsFilter('bqg-info, d8zw , bqg-info')).toEqual(['bqg-info', 'd8zw']);
    expect(parseSourceIdsFilter(['bqg-info', 'd8zw,biquge365'])).toEqual([
      'bqg-info',
      'd8zw',
      'biquge365',
    ]);
    expect(parseSourceIdsFilter('   ')).toBeUndefined();

    let capturedSourceIds: string[] | undefined;
    let capturedKeyword = '';
    const res = await searchAcrossSources(
      {
        keyword: '诡秘之主',
        sources: 'bqg-info,d8zw',
        timeout: 5,
        retries: 1,
        budget: 10,
      },
      {
        searchSourcesFn: async (_rules, keyword, opts) => {
          capturedKeyword = keyword;
          capturedSourceIds = opts?.sourceIds;
          return {
            keyword,
            results: [
              {
                sourceId: 'bqg-info',
                sourceName: '笔趣阁info',
                title: '诡秘之主',
                author: '爱潜水的乌贼',
                url: 'https://www.bqg.info/book/123/',
              },
            ],
            errors: [],
          };
        },
      },
    );

    expect(capturedKeyword).toBe('诡秘之主');
    expect(capturedSourceIds).toEqual(['bqg-info', 'd8zw']);
    expect(res.results).toHaveLength(1);
    expect(res.results[0]?.title).toBe('诡秘之主');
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

  it('lists 9 builtin sources and loads custom rules from DATA_DIR/sources', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/sources',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: SourceInfo[] }>();
    expect(body.items).toHaveLength(9);
    expect(body.items.every((s) => s.builtin)).toBe(true);
    expect(body.items.some((s) => s.id === 'bqg-info')).toBe(true);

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
    expect(itemsWithCustom).toHaveLength(10);
    const custom = itemsWithCustom.find((s) => s.id === 'custom-demo');
    expect(custom).toBeDefined();
    expect(custom?.builtin).toBe(false);

    // Clean up custom rule file so subsequent tests see clean builtin list
    await rm(customFile, { force: true });
  });

  it('validates sync job creation, enforces multi-user isolation, processes sync & in-place re-sync, and handles cancellation & failure', async () => {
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
        url: 'https://www.bqg.info/book/999/',
      },
    });
    expect(badSourceIdRes.statusCode).toBe(400);
    expect(badSourceIdRes.json<{ error: { code: string } }>().error.code).toBe('SOURCE_NOT_FOUND');

    // 2. Create valid pending sync job (auto-matched to bqg-info)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.bqg.info/book/1001/',
        tags: ['玄幻', '追更'],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const job1 = createRes.json<SyncJob>();
    expect(job1.status).toBe('pending');
    expect(job1.sourceId).toBe('bqg-info');
    expect(job1.sourceName).toBe('笔趣阁info');
    expect(job1.userId).toBe(userAId);
    expect(job1.bookId).toBeNull();
    expect(job1.tags).toEqual(['玄幻', '追更']);

    // 3. Multi-user isolation: User B cannot view, list, or cancel User A's sync job
    const listB = await app.inject({
      method: 'GET',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(listB.statusCode).toBe(200);
    expect(listB.json<SyncJobListResponse>().items).toHaveLength(0);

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
      expect(source.id).toBe('bqg-info');
      expect(bookUrl).toBe('https://www.bqg.info/book/1001/');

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

      // Verify progress was persisted in DB while running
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

    // Queue is now empty
    const emptyPoll = await processOneSyncJob({ downloadBookFn: mockDownloadV1 });
    expect(emptyPoll).toBeNull();

    // User A can immediately inspect the book, read chapters, and search inside it!
    const syncedBookId = processed1!.bookId!;
    const bookRes = await app.inject({
      method: 'GET',
      url: `/api/books/${syncedBookId}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(bookRes.statusCode).toBe(200);
    const syncedBook = bookRes.json<Book>();
    expect(syncedBook.title).toBe('问剑苍穹');
    expect(syncedBook.author).toBe('青衫客');
    expect(syncedBook.description).toBe('热血剑修成长史');
    expect(syncedBook.tags.sort()).toEqual(['玄幻', '追更'].sort());
    expect(syncedBook.sourceId).toBe('bqg-info');
    expect(syncedBook.sourceUrl).toBe('https://www.bqg.info/book/1001/');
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
        url: 'https://www.bqg.info/book/1001/',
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
        url: 'https://www.bqg.info/book/1001/',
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

    const updatedBookRes = await app.inject({
      method: 'GET',
      url: `/api/books/${syncedBookId}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    const updatedBook = updatedBookRes.json<Book>();
    expect(updatedBook.id).toBe(syncedBookId);
    expect(updatedBook.chapterCount).toBe(3);
    // Existing tags & description preserved when re-sync didn't override them
    expect(updatedBook.tags.sort()).toEqual(['玄幻', '追更'].sort());
    expect(updatedBook.description).toBe('热血剑修成长史');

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
        url: 'https://www.bqg.info/book/2002/',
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

    // Cancelled job is not claimed by worker
    const afterCancelPoll = await processOneSyncJob({ downloadBookFn: mockDownloadV1 });
    expect(afterCancelPoll).toBeNull();

    // 8. Cancelling a running job mid-download aborts signal and does NOT ingest a book
    const runningCancelCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.bqg.info/book/3003/',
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

        // Simulate user clicking Cancel while job is running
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

    // 9. Download failure marks job failed with safe errorMessage
    const failCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.bqg.info/book/4004/',
      },
    });
    const failJob = failCreate.json<SyncJob>();

    const processedFailed = await processOneSyncJob({
      downloadBookFn: async () => {
        throw new Error('Upstream 503 Service Unavailable');
      },
    });
    expect(processedFailed?.id).toBe(failJob.id);
    expect(processedFailed?.status).toBe('failed');
    expect(processedFailed?.errorMessage).toContain('Upstream 503');
    expect(processedFailed?.finishedAt).toBeTruthy();

    // 10. Stuck running job recovery (>30 min old) marks job failed with timeout message
    const staleCreate = await app.inject({
      method: 'POST',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        url: 'https://www.bqg.info/book/5005/',
      },
    });
    const staleJob = staleCreate.json<SyncJob>();
    const oldTime = new Date(Date.now() - 45 * 60 * 1000);
    await iso.db
      .update(syncJobs)
      .set({
        status: 'running',
        startedAt: oldTime,
        updatedAt: oldTime,
      })
      .where(eq(syncJobs.id, staleJob.id));

    const recoveredCount = await recoverStuckSyncJobs();
    expect(recoveredCount).toBe(1);

    const recoveredRes = await app.inject({
      method: 'GET',
      url: `/api/sources/sync-jobs/${staleJob.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    const recoveredJob = recoveredRes.json<SyncJob>();
    expect(recoveredJob.status).toBe('failed');
    expect(recoveredJob.errorMessage).toBe(STUCK_JOB_ERROR_MESSAGE);
    expect(recoveredJob.finishedAt).toBeTruthy();

    // 11. List sync jobs for User A returns jobs ordered by createdAt desc
    const listA = await app.inject({
      method: 'GET',
      url: '/api/sources/sync-jobs',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(listA.statusCode).toBe(200);
    const itemsA = listA.json<SyncJobListResponse>().items;
    expect(itemsA.length).toBe(6);
    expect(itemsA[0]?.id).toBe(staleJob.id);
  });
});
