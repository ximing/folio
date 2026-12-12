import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolioApiClient, FolioApiError } from '../api-client.js';
import { runCli } from '../cli.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'folio-cli-api-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

describe('FolioApiClient', () => {
  it('sends Bearer token on whoami and parses User response', async () => {
    const userPayload = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'reader@example.com',
      displayName: 'Reader',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(userPayload));
    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com/',
      apiKey: 'flo_test_key_1234',
      fetchImpl: fetchMock,
    });

    const user = await client.whoami();
    expect(user).toEqual(userPayload);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://folio.example.com/api/auth/me');
    expect(init?.method).toBe('GET');
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer flo_test_key_1234',
    });
  });

  it('parses structured API error responses into FolioApiError', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          error: {
            code: 'INVALID_API_KEY',
            message: 'The provided APP key is invalid or revoked.',
          },
        },
        401,
      ),
    );
    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_bad',
      fetchImpl: fetchMock,
    });

    await expect(client.whoami()).rejects.toMatchObject({
      name: 'FolioApiError',
      status: 401,
      code: 'INVALID_API_KEY',
      message: 'The provided APP key is invalid or revoked.',
    });
  });

  it('uploads book with multipart FormData including cover, metadata, tags, and handles 409 duplicate', async () => {
    const dir = makeTempDir();
    const bookPath = path.join(dir, 'dune.txt');
    const coverPath = path.join(dir, 'cover.png');
    writeFileSync(bookPath, 'Chapter 1\nArrakis...', 'utf8');
    writeFileSync(coverPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const uploadedBook = {
      id: '22222222-2222-4222-8222-222222222222',
      userId: '11111111-1111-4111-8111-111111111111',
      title: 'Dune',
      author: 'Frank Herbert',
      description: 'Sci-fi classic',
      format: 'txt' as const,
      visibility: 'private' as const,
      fileSizeBytes: 20,
      wordCount: 3,
      chapterCount: 1,
      contentSha256: 'abc',
      originalFilename: 'dune.txt',
      coverKey: 'covers/1.png',
      coverUrl: 'https://cdn.example.com/1.png',
      tags: ['sci-fi', 'classic'],
      sourceId: null,
      sourceUrl: null,
      lastSyncedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(uploadedBook, 201));
    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_upload_key',
      fetchImpl: fetchMock,
    });

    const result = await client.uploadBook({
      filePath: bookPath,
      title: 'Dune',
      author: 'Frank Herbert',
      description: 'Sci-fi classic',
      tags: ['sci-fi', 'classic'],
      coverPath,
      onDuplicate: 'replace',
    });

    expect(result.id).toBe(uploadedBook.id);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://folio.example.com/api/books/upload');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeInstanceOf(FormData);

    const form = init?.body as FormData;
    expect(form.get('title')).toBe('Dune');
    expect(form.get('author')).toBe('Frank Herbert');
    expect(form.get('description')).toBe('Sci-fi classic');
    expect(form.get('onDuplicate')).toBe('replace');
    expect(form.getAll('tags')).toEqual(['sci-fi', 'classic']);

    const fileEntry = form.get('file') as File;
    expect(fileEntry.name).toBe('dune.txt');
    expect(await fileEntry.text()).toBe('Chapter 1\nArrakis...');

    const coverEntry = form.get('cover') as File;
    expect(coverEntry.name).toBe('cover.png');
    expect(coverEntry.type).toBe('image/png');

    // Duplicate 409 conflict
    const duplicateFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        { error: { code: 'DUPLICATE_BOOK', message: 'Book already exists' } },
        409,
      ),
    );
    const dupClient = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_upload_key',
      fetchImpl: duplicateFetch,
    });

    try {
      await dupClient.uploadBook({ filePath: bookPath, onDuplicate: 'error' });
      expect.unreachable('Expected 409 FolioApiError');
    } catch (err) {
      expect(err).toBeInstanceOf(FolioApiError);
      expect((err as FolioApiError).status).toBe(409);
      expect((err as FolioApiError).code).toBe('DUPLICATE_BOOK');
    }
  });

  it('builds query params cleanly for listBooks', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ items: [], total: 0, limit: 10, offset: 20 }),
    );
    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_key',
      fetchImpl: fetchMock,
    });

    await client.listBooks({
      q: 'sword',
      author: 'Jin Yong',
      tag: 'wuxia',
      sort: 'title_asc',
      limit: 10,
      offset: 20,
    });

    const [urlStr] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(urlStr));
    expect(parsed.pathname).toBe('/api/books');
    expect(parsed.searchParams.get('q')).toBe('sword');
    expect(parsed.searchParams.get('author')).toBe('Jin Yong');
    expect(parsed.searchParams.get('tag')).toBe('wuxia');
    expect(parsed.searchParams.get('sort')).toBe('title_asc');
    expect(parsed.searchParams.get('limit')).toBe('10');
    expect(parsed.searchParams.get('offset')).toBe('20');
  });

  it('downloads book honoring Content-Disposition filename when saving into a directory', async () => {
    const dir = makeTempDir();
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response('Chapter 1\nHello Folio!', {
          status: 200,
          headers: {
            'Content-Disposition': "attachment; filename*=UTF-8''%E4%B8%89%E4%BD%93.txt",
          },
        }),
    );
    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_key',
      fetchImpl: fetchMock,
    });

    const result = await client.downloadBook('book-uuid-1', dir);
    expect(result.filename).toBe('三体.txt');
    expect(result.filePath).toBe(path.join(dir, '三体.txt'));
    expect(readFileSync(result.filePath, 'utf8')).toBe('Chapter 1\nHello Folio!');
    expect(result.bytesWritten).toBe(Buffer.byteLength('Chapter 1\nHello Folio!'));

    const explicitFile = path.join(dir, 'custom.txt');
    const result2 = await client.downloadBook('book-uuid-1', explicitFile);
    expect(result2.filePath).toBe(explicitFile);
    expect(readFileSync(explicitFile, 'utf8')).toBe('Chapter 1\nHello Folio!');
  });

  it('deletes book via DELETE /api/books/:id', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_key',
      fetchImpl: fetchMock,
    });

    const res = await client.deleteBook('book-123');
    expect(res).toEqual({ deleted: true, id: 'book-123' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://folio.example.com/api/books/book-123');
    expect(init?.method).toBe('DELETE');
  });

  it('searches sources and creates/polls sync jobs', async () => {
    const searchPayload = {
      keyword: '诡秘',
      results: [
        {
          sourceId: 'biquge',
          sourceName: '笔趣阁',
          title: '诡秘之主',
          author: '爱潜水的乌贼',
          url: 'https://source.example.com/book/1',
          latestChapter: '第100章',
        },
      ],
      errors: [],
    };
    const jobPayload = {
      id: '33333333-3333-4333-8333-333333333333',
      userId: '11111111-1111-4111-8111-111111111111',
      bookId: null,
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      sourceUrl: 'https://source.example.com/book/1',
      title: '诡秘之主',
      author: '爱潜水的乌贼',
      tags: ['fantasy'],
      status: 'pending' as const,
      totalChapters: 0,
      fetchedChapters: 0,
      failedChapters: 0,
      errorMessage: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      finishedAt: null,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(searchPayload))
      .mockResolvedValueOnce(jsonResponse(jobPayload, 201))
      .mockResolvedValueOnce(
        jsonResponse({ ...jobPayload, status: 'completed', totalChapters: 10, fetchedChapters: 10 }),
      );

    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_key',
      fetchImpl: fetchMock,
    });

    const searched = await client.searchSources('诡秘', { sources: ['biquge', 'qidian'] });
    expect(searched).toEqual(searchPayload);
    const searchUrl = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(searchUrl.pathname).toBe('/api/sources/search');
    expect(searchUrl.searchParams.get('keyword')).toBe('诡秘');
    expect(searchUrl.searchParams.getAll('sources')).toEqual(['biquge', 'qidian']);

    const created = await client.createSyncJob({
      url: 'https://source.example.com/book/1',
      sourceId: 'biquge',
      tags: ['fantasy'],
    });
    expect(created.status).toBe('pending');
    expect(fetchMock.mock.calls[1]![0]).toBe('https://folio.example.com/api/sources/sync-jobs');
    expect(fetchMock.mock.calls[1]![1]?.method).toBe('POST');

    const polled = await client.getSyncJob(jobPayload.id);
    expect(polled.status).toBe('completed');
    expect(fetchMock.mock.calls[2]![0]).toBe(
      `https://folio.example.com/api/sources/sync-jobs/${jobPayload.id}`,
    );
  });

  it('supports category/serialStatus listBooks filters, listCategories, paginated sync jobs, retry, failures, and batches', async () => {
    const jobItem = {
      id: '33333333-3333-4333-8333-333333333333',
      userId: '11111111-1111-4111-8111-111111111111',
      bookId: '22222222-2222-4222-8222-222222222222',
      batchId: '66666666-6666-4666-8666-666666666666',
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      sourceUrl: 'https://source.example.com/book/1',
      title: '诡秘之主',
      author: '爱潜水的乌贼',
      tags: [],
      status: 'partial_completed' as const,
      duplicatePolicy: 'upgrade_if_better' as const,
      maxChapters: null,
      totalChapters: 50,
      fetchedChapters: 48,
      failedChapters: 2,
      attemptCount: 1,
      maxRetries: 3,
      nextRetryAt: null,
      errorCode: 'http_5xx' as const,
      errorMessage: 'partial failure',
      errorSnippet: null,
      skippedReason: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      finishedAt: null,
    };

    const batchDetail = {
      id: '66666666-6666-4666-8666-666666666666',
      userId: '11111111-1111-4111-8111-111111111111',
      name: 'batch',
      totalItems: 1,
      queuedCount: 1,
      pendingCount: 1,
      runningCount: 0,
      completedCount: 0,
      partialCount: 0,
      failedCount: 0,
      skippedCount: 0,
      unresolvedItems: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      jobs: [jobItem],
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [], total: 0, limit: 24, offset: 0 }))
      .mockResolvedValueOnce(jsonResponse({ items: [{ category: '玄幻奇幻', count: 3 }] }))
      .mockResolvedValueOnce(jsonResponse({ items: [jobItem], total: 15, page: 2, pageSize: 10 }))
      .mockResolvedValueOnce(jsonResponse({ items: [] }))
      .mockResolvedValueOnce(jsonResponse({ ...jobItem, status: 'pending' }))
      .mockResolvedValueOnce(jsonResponse(batchDetail, 201))
      .mockResolvedValueOnce(jsonResponse({ items: [batchDetail] }))
      .mockResolvedValueOnce(jsonResponse(batchDetail));

    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_key',
      fetchImpl: fetchMock,
    });

    await client.listBooks({
      category: '玄幻奇幻',
      serialStatus: 'ongoing',
      hasMissingChapters: true,
    });
    const booksUrl = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(booksUrl.searchParams.get('category')).toBe('玄幻奇幻');
    expect(booksUrl.searchParams.get('serialStatus')).toBe('ongoing');
    expect(booksUrl.searchParams.get('hasMissingChapters')).toBe('true');

    const cats = await client.listCategories();
    expect(cats).toEqual([{ category: '玄幻奇幻', count: 3 }]);

    const jobsPage = await client.listSyncJobs({ status: 'partial_completed', page: 2, pageSize: 10 });
    expect(jobsPage.total).toBe(15);
    expect(jobsPage.items).toHaveLength(1);
    const jobsUrl = new URL(String(fetchMock.mock.calls[2]![0]));
    expect(jobsUrl.searchParams.get('status')).toBe('partial_completed');
    expect(jobsUrl.searchParams.get('page')).toBe('2');
    expect(jobsUrl.searchParams.get('pageSize')).toBe('10');

    const failures = await client.listSyncJobFailures(jobItem.id);
    expect(failures).toEqual([]);

    const retried = await client.retrySyncJob(jobItem.id, {
      mode: 'failed_chapters_only',
      url: 'https://source.example.com/book/1',
    });
    expect(retried.status).toBe('pending');
    expect(JSON.parse(String(fetchMock.mock.calls[4]![1]?.body))).toEqual({
      mode: 'failed_chapters_only',
      url: 'https://source.example.com/book/1',
    });

    const createdBatch = await client.createSyncBatch({
      items: [{ url: 'https://source.example.com/book/1' }],
    });
    expect(createdBatch.id).toBe(batchDetail.id);

    const batches = await client.listSyncBatches();
    expect(batches).toHaveLength(1);

    const fetchedBatch = await client.getSyncBatch(batchDetail.id);
    expect(fetchedBatch.jobs).toHaveLength(1);
  });

  it('supports catalog feeds, summary, crawl start/pause/update, and catalog entries API methods', async () => {
    const sampleFeed = {
      key: 'biquge:top-completed',
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      label: '热门完本榜',
      tier: 1 as const,
      startUrl: 'https://source.example.com/top/completed',
      defaultCategory: '玄幻奇幻' as const,
      defaultStatus: 'completed' as const,
    };

    const sampleState = {
      id: '77777777-7777-4777-8777-777777777777',
      userId: '11111111-1111-4111-8111-111111111111',
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      feedKey: 'biquge:top-completed',
      label: '热门完本榜',
      tier: 1,
      startUrl: 'https://source.example.com/top/completed',
      currentUrl: 'https://source.example.com/top/completed?page=2',
      pagesCrawled: 2,
      entriesDiscovered: 80,
      newEntriesCount: 60,
      status: 'active' as const,
      autoEnqueue: true,
      lastError: null,
      lastCrawledAt: '2026-01-01T00:00:00.000Z',
      nextCrawlAt: '2026-01-01T00:05:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const sampleSummary = {
      totalEntries: 80,
      uniqueBooks: 65,
      discoveredCount: 10,
      queuedCount: 15,
      syncedCount: 30,
      duplicateSkippedCount: 10,
      failedCount: 0,
      diskFreeBytes: 42 * 1024 * 1024 * 1024,
      diskMinFreeBytes: 5 * 1024 * 1024 * 1024,
      diskSafetyPaused: false,
      activeFeeds: 1,
      feeds: [sampleState],
    };

    const sampleEntry = {
      id: 42,
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      feedKey: 'biquge:top-completed',
      tier: 1,
      sourceUrl: 'https://source.example.com/book/42',
      title: '凡人修仙传',
      author: '忘语',
      normTitle: '凡人修仙传',
      normAuthor: '忘语',
      rawCategory: '仙侠',
      category: '仙侠修真' as const,
      serialStatus: 'completed' as const,
      latestChapter: '大结局',
      rankPosition: 1,
      status: 'synced' as const,
      linkedBookId: '22222222-2222-4222-8222-222222222222',
      lastJobId: '33333333-3333-4333-8333-333333333333',
      discoveredAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [sampleFeed] }))
      .mockResolvedValueOnce(jsonResponse(sampleSummary))
      .mockResolvedValueOnce(jsonResponse(sampleSummary))
      .mockResolvedValueOnce(
        jsonResponse({
          ...sampleSummary,
          activeFeeds: 0,
          feeds: [{ ...sampleState, status: 'paused' }],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ...sampleState, status: 'paused' }))
      .mockResolvedValueOnce(
        jsonResponse({ items: [sampleEntry], total: 1, page: 1, pageSize: 20 }),
      );

    const client = new FolioApiClient({
      baseUrl: 'https://folio.example.com',
      apiKey: 'flo_catalog_key',
      fetchImpl: fetchMock,
    });

    const feeds = await client.listCatalogFeeds();
    expect(feeds).toEqual([sampleFeed]);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://folio.example.com/api/sources/catalog/feeds');

    const summary = await client.getCatalogSummary();
    expect(summary.uniqueBooks).toBe(65);
    expect(fetchMock.mock.calls[1]![0]).toBe('https://folio.example.com/api/sources/catalog/summary');

    const started = await client.startCatalogCrawls({
      maxTier: 3,
      sourceIds: ['biquge'],
      autoEnqueue: false,
    });
    expect(started.activeFeeds).toBe(1);
    expect(fetchMock.mock.calls[2]![0]).toBe('https://folio.example.com/api/sources/catalog/crawls');
    expect(fetchMock.mock.calls[2]![1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]?.body))).toEqual({
      maxTier: 3,
      sourceIds: ['biquge'],
      autoEnqueue: false,
    });

    const pausedAll = await client.pauseAllCatalogCrawls();
    expect(pausedAll.activeFeeds).toBe(0);
    expect(fetchMock.mock.calls[3]![0]).toBe(
      'https://folio.example.com/api/sources/catalog/crawls/pause-all',
    );
    expect(fetchMock.mock.calls[3]![1]?.method).toBe('POST');

    const updated = await client.updateCatalogCrawl(sampleState.id, {
      status: 'paused',
      autoEnqueue: false,
      resetCursor: true,
    });
    expect(updated.status).toBe('paused');
    expect(fetchMock.mock.calls[4]![0]).toBe(
      `https://folio.example.com/api/sources/catalog/crawls/${sampleState.id}`,
    );
    expect(fetchMock.mock.calls[4]![1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchMock.mock.calls[4]![1]?.body))).toEqual({
      status: 'paused',
      autoEnqueue: false,
      resetCursor: true,
    });

    const entries = await client.listCatalogEntries({
      q: '凡人',
      sourceId: 'biquge',
      category: '仙侠修真',
      status: 'synced',
      page: 1,
      pageSize: 20,
    });
    expect(entries.total).toBe(1);
    expect(entries.items[0]!.title).toBe('凡人修仙传');
    const entriesUrl = new URL(String(fetchMock.mock.calls[5]![0]));
    expect(entriesUrl.pathname).toBe('/api/sources/catalog/entries');
    expect(entriesUrl.searchParams.get('q')).toBe('凡人');
    expect(entriesUrl.searchParams.get('sourceId')).toBe('biquge');
    expect(entriesUrl.searchParams.get('category')).toBe('仙侠修真');
    expect(entriesUrl.searchParams.get('status')).toBe('synced');
    expect(entriesUrl.searchParams.get('page')).toBe('1');
    expect(entriesUrl.searchParams.get('pageSize')).toBe('20');
  });

  it('runs folio source catalog status, start, and pause commands', async () => {
    const activeFeed = {
      id: '77777777-7777-4777-8777-777777777777',
      userId: '11111111-1111-4111-8111-111111111111',
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      feedKey: 'biquge:top-completed',
      label: '热门完本榜',
      tier: 1,
      startUrl: 'https://source.example.com/top/completed',
      currentUrl: 'https://source.example.com/top/completed?page=4',
      pagesCrawled: 4,
      entriesDiscovered: 160,
      newEntriesCount: 120,
      status: 'active' as const,
      autoEnqueue: true,
      lastError: null,
      lastCrawledAt: '2026-01-01T00:00:00.000Z',
      nextCrawlAt: '2026-01-01T00:05:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const statusSummary = {
      totalEntries: 160,
      uniqueBooks: 120,
      discoveredCount: 25,
      queuedCount: 20,
      syncedCount: 55,
      duplicateSkippedCount: 18,
      failedCount: 2,
      diskFreeBytes: 3 * 1024 * 1024 * 1024,
      diskMinFreeBytes: 5 * 1024 * 1024 * 1024,
      diskSafetyPaused: true,
      activeFeeds: 1,
      feeds: [activeFeed],
    };

    const pausedSummary = {
      ...statusSummary,
      diskSafetyPaused: false,
      activeFeeds: 0,
      feeds: [{ ...activeFeed, status: 'paused' as const }],
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(statusSummary))
      .mockResolvedValueOnce(jsonResponse(statusSummary))
      .mockResolvedValueOnce(jsonResponse(pausedSummary));

    const baseArgs = ['node', 'folio', '--url', 'https://folio.example.com', '--key', 'flo_test'];

    // 1. status
    const statusOut: string[] = [];
    await runCli([...baseArgs, 'source', 'catalog', 'status'], {
      fetchImpl: fetchMock,
      stdout: (l) => statusOut.push(l),
      stderr: () => {},
    });
    const statusText = statusOut.join('\n');
    expect(statusText).toContain('total=160, unique=120');
    expect(statusText).toContain('synced=55, queued=20, duplicate_skipped=18');
    expect(statusText).toContain('3.00 GB');
    expect(statusText).toContain('[DISK SAFETY PAUSED]');
    expect(statusText).toContain('[T1] [active] 笔趣阁 / 热门完本榜 — 4 pages, 160 entries');

    // 2. start --tier 3 --source biquge,qidian --no-auto-enqueue
    const startOut: string[] = [];
    await runCli(
      [
        ...baseArgs,
        'source',
        'catalog',
        'start',
        '--tier',
        '3',
        '--source',
        'biquge,qidian',
        '--no-auto-enqueue',
      ],
      {
        fetchImpl: fetchMock,
        stdout: (l) => startOut.push(l),
        stderr: () => {},
      },
    );
    expect(startOut.join('\n')).toContain('Catalog crawl started (maxTier=3, autoEnqueue=false).');
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({
      maxTier: 3,
      sourceIds: ['biquge', 'qidian'],
      autoEnqueue: false,
    });

    // 3. pause --json
    const pauseOut: string[] = [];
    await runCli([...baseArgs, '--json', 'source', 'catalog', 'pause'], {
      fetchImpl: fetchMock,
      stdout: (l) => pauseOut.push(l),
      stderr: () => {},
    });
    const parsedPause = JSON.parse(pauseOut.join('\n')) as { activeFeeds: number };
    expect(parsedPause.activeFeeds).toBe(0);
    expect(fetchMock.mock.calls[2]![0]).toBe(
      'https://folio.example.com/api/sources/catalog/crawls/pause-all',
    );
  });
});
