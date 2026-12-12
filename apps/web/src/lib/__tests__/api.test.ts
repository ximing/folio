import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../api';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Web API client', () => {
  it('always uses credentials include and never sets an Authorization header', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        id: 'u-1',
        email: 'reader@example.com',
        displayName: '席铭',
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    );

    const client = createApiClient({ fetchImpl: fetchMock });
    const me = await client.getMe();

    expect(me.email).toBe('reader@example.com');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/auth/me');
    expect(init?.credentials).toBe('include');
    const headers = new Headers(init?.headers);
    expect(headers.has('Authorization')).toBe(false);
  });

  it('unwraps both direct User and wrapped { user } responses', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        user: {
          id: 'u-2',
          email: 'wrapped@example.com',
          displayName: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      }),
    );

    const client = createApiClient({ fetchImpl: fetchMock });
    const me = await client.getMe();
    expect(me.id).toBe('u-2');
  });

  it('parses structured backend error envelopes into ApiError', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        { error: { code: 'DUPLICATE_BOOK', message: '书架中已存在相同内容的书籍' } },
        409,
      ),
    );

    const client = createApiClient({ fetchImpl: fetchMock });
    await expect(client.getBook('00000000-0000-0000-0000-000000000001')).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'DUPLICATE_BOOK',
      message: '书架中已存在相同内容的书籍',
    } satisfies Partial<ApiError>);
  });

  it('attempts a single cookie refresh and retries when receiving 401', async () => {
    let booksCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === '/api/auth/refresh') {
        return jsonResponse({ user: { id: 'u-1', email: 'a@b.com', displayName: null, createdAt: '' } });
      }
      if (url.startsWith('/api/books')) {
        booksCalls += 1;
        if (booksCalls === 1) {
          return jsonResponse({ error: { code: 'INVALID_TOKEN', message: '登录已过期' } }, 401);
        }
        return jsonResponse({ items: [], total: 0, limit: 24, offset: 0 });
      }
      return new Response(null, { status: 404 });
    });

    const client = createApiClient({ fetchImpl: fetchMock });
    const result = await client.listBooks({ q: '三体', tags: ['科幻', '经典'], sort: 'last_read_desc' });

    expect(result.total).toBe(0);
    expect(booksCalls).toBe(2);
    const firstUrl = String(fetchMock.mock.calls[0]![0]);
    expect(firstUrl).toContain('q=%E4%B8%89%E4%BD%93');
    expect(firstUrl).toContain('tags=%E7%A7%91%E5%B9%BB');
    expect(firstUrl).toContain('tags=%E7%BB%8F%E5%85%B8');
    expect(firstUrl).toContain('sort=last_read_desc');
  });

  it('defensively unwraps SyncJob from both { job } and direct SyncJob payloads', async () => {
    const sampleJob = {
      id: 'j-1',
      userId: 'u-1',
      bookId: null,
      batchId: null,
      sourceId: 'src-1',
      sourceName: '测试书源',
      sourceUrl: 'https://example.com/book/1',
      title: '测试小说',
      author: '作者',
      tags: [],
      status: 'pending',
      duplicatePolicy: 'upgrade_if_better',
      maxChapters: null,
      totalChapters: 0,
      fetchedChapters: 0,
      failedChapters: 0,
      attemptCount: 0,
      maxRetries: 3,
      nextRetryAt: null,
      errorCode: null,
      errorMessage: null,
      errorSnippet: null,
      skippedReason: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      finishedAt: null,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ job: sampleJob }, 201))
      .mockResolvedValueOnce(jsonResponse(sampleJob, 200));

    const client = createApiClient({ fetchImpl: fetchMock });
    const created = await client.createSyncJob({ url: 'https://example.com/book/1' });
    const fetched = await client.getSyncJob('j-1');

    expect(created.id).toBe('j-1');
    expect(fetched.id).toBe('j-1');
  });

  it('passes category, serialStatus, and hasMissingChapters in listBooks and fetches categories & missing chapters', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [], total: 0, limit: 24, offset: 0 }))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            { category: '玄幻奇幻', count: 5 },
            { category: 'uncategorized', count: 2 },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            {
              id: 1,
              jobId: 'j-1',
              bookId: 'b-1',
              chapterIndex: 4,
              chapterTitle: '第五章',
              chapterUrl: 'https://example.com/c/5',
              errorMessage: 'HTTP 503',
              attempts: 3,
              resolvedAt: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        }),
      );

    const client = createApiClient({ fetchImpl: fetchMock });
    await client.listBooks({
      category: '玄幻奇幻',
      serialStatus: 'ongoing',
      hasMissingChapters: true,
    });
    const categories = await client.listCategories();
    const missing = await client.listBookMissingChapters('b-1');

    const booksUrl = String(fetchMock.mock.calls[0]![0]);
    expect(booksUrl).toContain('category=%E7%8E%84%E5%B9%BB%E5%A5%87%E5%B9%BB');
    expect(booksUrl).toContain('serialStatus=ongoing');
    expect(booksUrl).toContain('hasMissingChapters=true');

    expect(fetchMock.mock.calls[1]![0]).toBe('/api/books/categories');
    expect(categories).toHaveLength(2);

    expect(fetchMock.mock.calls[2]![0]).toBe('/api/books/b-1/missing-chapters');
    expect(missing).toHaveLength(1);
    expect(missing[0]!.chapterTitle).toBe('第五章');
  });

  it('supports paginated listSyncJobs, listSyncJobFailures, retrySyncJob, and sync batches', async () => {
    const sampleJob = {
      id: 'j-2',
      userId: 'u-1',
      bookId: 'b-1',
      batchId: 'batch-1',
      sourceId: 'src-1',
      sourceName: '测试书源',
      sourceUrl: 'https://example.com/book/2',
      title: '测试小说',
      author: '作者',
      tags: [],
      status: 'partial_completed',
      duplicatePolicy: 'upgrade_if_better',
      maxChapters: null,
      totalChapters: 100,
      fetchedChapters: 98,
      failedChapters: 2,
      attemptCount: 1,
      maxRetries: 3,
      nextRetryAt: null,
      errorCode: 'http_5xx',
      errorMessage: '2 chapters failed',
      errorSnippet: null,
      skippedReason: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      finishedAt: null,
    };

    const sampleBatch = {
      id: 'batch-1',
      userId: 'u-1',
      name: '周末书单',
      totalItems: 2,
      queuedCount: 1,
      pendingCount: 1,
      runningCount: 0,
      completedCount: 0,
      partialCount: 0,
      failedCount: 0,
      skippedCount: 0,
      unresolvedItems: [{ title: '不存在的书', reason: '未找到匹配书源' }],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      jobs: [sampleJob],
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ items: [sampleJob], total: 42, page: 2, pageSize: 20 }),
      )
      .mockResolvedValueOnce(jsonResponse({ items: [] }))
      .mockResolvedValueOnce(jsonResponse({ ...sampleJob, status: 'pending' }))
      .mockResolvedValueOnce(jsonResponse(sampleBatch, 201))
      .mockResolvedValueOnce(jsonResponse({ items: [sampleBatch] }))
      .mockResolvedValueOnce(jsonResponse(sampleBatch));

    const client = createApiClient({ fetchImpl: fetchMock });

    const jobsPage = await client.listSyncJobs({
      status: 'partial_completed',
      sourceId: 'src-1',
      batchId: 'batch-1',
      page: 2,
      pageSize: 20,
    });
    expect(jobsPage.total).toBe(42);
    expect(jobsPage.page).toBe(2);
    expect(jobsPage.items).toHaveLength(1);
    const jobsUrl = String(fetchMock.mock.calls[0]![0]);
    expect(jobsUrl).toContain('status=partial_completed');
    expect(jobsUrl).toContain('sourceId=src-1');
    expect(jobsUrl).toContain('batchId=batch-1');
    expect(jobsUrl).toContain('page=2');
    expect(jobsUrl).toContain('pageSize=20');

    const failures = await client.listSyncJobFailures('j-2');
    expect(failures).toEqual([]);
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/sources/sync-jobs/j-2/failures');

    const retried = await client.retrySyncJob('j-2', { mode: 'failed_chapters_only' });
    expect(retried.status).toBe('pending');
    expect(fetchMock.mock.calls[2]![0]).toBe('/api/sources/sync-jobs/j-2/retry');
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]?.body))).toEqual({
      mode: 'failed_chapters_only',
    });

    const createdBatch = await client.createSyncBatch({
      name: '周末书单',
      items: [{ url: 'https://example.com/book/2' }, { title: '不存在的书' }],
    });
    expect(createdBatch.queuedCount).toBe(1);
    expect(fetchMock.mock.calls[3]![0]).toBe('/api/sources/sync-batches');
    expect(JSON.parse(String(fetchMock.mock.calls[3]![1]?.body))).toMatchObject({
      duplicatePolicy: 'upgrade_if_better',
    });

    const batches = await client.listSyncBatches();
    expect(batches).toHaveLength(1);
    expect(fetchMock.mock.calls[4]![0]).toBe('/api/sources/sync-batches');

    const fetchedBatch = await client.getSyncBatch('batch-1');
    expect(fetchedBatch.id).toBe('batch-1');
    expect(fetchMock.mock.calls[5]![0]).toBe('/api/sources/sync-batches/batch-1');
  });

  it('supports catalog feeds, summary, crawl start/pause/update, and catalog entries', async () => {
    const sampleFeedInfo = {
      key: 'biquge:top-completed',
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      label: '热门完本榜',
      tier: 1 as const,
      startUrl: 'https://example.com/top/completed',
      defaultCategory: '玄幻奇幻' as const,
      defaultStatus: 'completed' as const,
    };

    const sampleCrawlState = {
      id: 'c-1',
      userId: 'u-1',
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      feedKey: 'biquge:top-completed',
      label: '热门完本榜',
      tier: 1,
      startUrl: 'https://example.com/top/completed',
      currentUrl: 'https://example.com/top/completed?page=3',
      pagesCrawled: 3,
      entriesDiscovered: 120,
      newEntriesCount: 95,
      status: 'active' as const,
      autoEnqueue: true,
      lastError: null,
      lastCrawledAt: '2026-01-01T00:00:00.000Z',
      nextCrawlAt: '2026-01-01T00:05:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const sampleSummary = {
      totalEntries: 120,
      uniqueBooks: 90,
      discoveredCount: 30,
      queuedCount: 20,
      syncedCount: 25,
      duplicateSkippedCount: 15,
      failedCount: 0,
      diskFreeBytes: 50 * 1024 * 1024 * 1024,
      diskMinFreeBytes: 5 * 1024 * 1024 * 1024,
      diskSafetyPaused: false,
      activeFeeds: 1,
      feeds: [sampleCrawlState],
    };

    const sampleEntry = {
      id: 101,
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      feedKey: 'biquge:top-completed',
      tier: 1,
      sourceUrl: 'https://example.com/book/101',
      title: '诡秘之主',
      author: '爱潜水的乌贼',
      normTitle: '诡秘之主',
      normAuthor: '爱潜水的乌贼',
      rawCategory: '玄幻',
      category: '玄幻奇幻' as const,
      serialStatus: 'completed' as const,
      latestChapter: '终章',
      rankPosition: 1,
      status: 'synced' as const,
      linkedBookId: 'b-1',
      lastJobId: 'j-1',
      discoveredAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [sampleFeedInfo] }))
      .mockResolvedValueOnce(jsonResponse(sampleSummary))
      .mockResolvedValueOnce(jsonResponse(sampleSummary))
      .mockResolvedValueOnce(
        jsonResponse({
          ...sampleSummary,
          activeFeeds: 0,
          feeds: [{ ...sampleCrawlState, status: 'paused' }],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ...sampleCrawlState, status: 'paused' }))
      .mockResolvedValueOnce(
        jsonResponse({ items: [sampleEntry], total: 1, page: 2, pageSize: 25 }),
      );

    const client = createApiClient({ fetchImpl: fetchMock });

    const feeds = await client.listCatalogFeeds();
    expect(feeds).toHaveLength(1);
    expect(feeds[0]!.key).toBe('biquge:top-completed');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/sources/catalog/feeds');
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('GET');

    const summary = await client.getCatalogSummary();
    expect(summary.uniqueBooks).toBe(90);
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/sources/catalog/summary');

    const started = await client.startCatalogCrawls({
      maxTier: 2,
      sourceIds: ['biquge'],
      autoEnqueue: true,
    });
    expect(started.activeFeeds).toBe(1);
    expect(fetchMock.mock.calls[2]![0]).toBe('/api/sources/catalog/crawls');
    expect(fetchMock.mock.calls[2]![1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]?.body))).toEqual({
      maxTier: 2,
      sourceIds: ['biquge'],
      autoEnqueue: true,
    });

    const pausedAll = await client.pauseAllCatalogCrawls();
    expect(pausedAll.activeFeeds).toBe(0);
    expect(fetchMock.mock.calls[3]![0]).toBe('/api/sources/catalog/crawls/pause-all');
    expect(fetchMock.mock.calls[3]![1]?.method).toBe('POST');

    const updated = await client.updateCatalogCrawl('c-1', {
      status: 'paused',
      resetCursor: false,
    });
    expect(updated.status).toBe('paused');
    expect(fetchMock.mock.calls[4]![0]).toBe('/api/sources/catalog/crawls/c-1');
    expect(fetchMock.mock.calls[4]![1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchMock.mock.calls[4]![1]?.body))).toEqual({
      status: 'paused',
      resetCursor: false,
    });

    const entries = await client.listCatalogEntries({
      q: '诡秘',
      sourceId: 'biquge',
      category: '玄幻奇幻',
      status: 'synced',
      page: 2,
      pageSize: 25,
    });
    expect(entries.total).toBe(1);
    expect(entries.items[0]!.title).toBe('诡秘之主');
    const entriesUrl = String(fetchMock.mock.calls[5]![0]);
    expect(entriesUrl).toContain('/api/sources/catalog/entries?');
    expect(entriesUrl).toContain('q=%E8%AF%A1%E7%A7%98');
    expect(entriesUrl).toContain('sourceId=biquge');
    expect(entriesUrl).toContain('category=%E7%8E%84%E5%B9%BB%E5%A5%87%E5%B9%BB');
    expect(entriesUrl).toContain('status=synced');
    expect(entriesUrl).toContain('page=2');
    expect(entriesUrl).toContain('pageSize=25');
  });
});
