import { catalogSummarySchema, type CatalogSummary, type SyncJob } from '@folio/dto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { LibraryStorage } from '../../components/LibraryStorage.js';
import { createApiClient } from '../api.js';
import { isJobActive, jobKind, jobLabel, jobMessage, repairRequest } from '../sync-view.js';

function renderUsage(patch: Partial<CatalogSummary>) {
  const summary = catalogSummarySchema.parse({
    totalEntries: 0, uniqueBooks: 0, discoveredCount: 0, queuedCount: 0,
    syncedCount: 0, duplicateSkippedCount: 0, failedCount: 0, activeFeeds: 0, feeds: [],
    diskFreeBytes: null, diskMinFreeBytes: 1024 ** 3, diskSafetyPaused: false,
    ...patch,
  });
  return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(LibraryStorage, { summary })));
}

describe('library usage', () => {
  it('separates my compressed bytes from the global threshold in a mixed library', () => {
    const gib = 1024 ** 3;
    const html = renderUsage({
      storageDriver: 's3', s3BookCount: 50, libraryLogicalBytes: 9 * gib,
      s3LogicalBytes: 8 * gib, storageUsedBytes: 2 * gib, storageLimitBytes: 20 * gib,
      storageBudgetPaused: true, cacheMaxBytes: 30 * gib, autoRefreshEnabled: true,
      activeRefreshes: 3, activeRepairs: 1, missingBooks: 5, missingChapters: 14,
    });
    for (const label of [
      '我的 OSS 用量', 'Zstd 9', '2 GiB', '50 本', '原文 8 GiB', '节省 6 GiB（75.0%）',
      '另有本地正文 1 GiB', '全站 OSS 上限 20 GiB', '暂停自动入库', '热缓存上限 30 GiB',
      '3 项排队或执行中', '1 项排队或执行中', '5 本书共缺 14 章', 'href="/?missing=1"',
    ]) expect(html).toContain(label);
    expect(html).not.toContain('10%');
  });

  it('supports local and empty libraries, unknown disk space and archive overhead', () => {
    const local = renderUsage({ libraryLogicalBytes: 1024 ** 2 });
    expect(local).toContain('我的本地正文');
    expect(local).toContain('1.0 MiB');
    expect(local).toContain('本地磁盘剩余 未知');
    expect(local).not.toContain('OSS');
    const empty = renderUsage({ storageDriver: 's3' });
    expect(empty).toContain('未设置');
    expect(empty).not.toContain('NaN');
    expect(renderUsage({ storageDriver: 's3', storageUsedBytes: 5, s3LogicalBytes: 4 }))
      .toContain('增加 1 B（25.0%）');
  });
});

describe('repair and refresh actions', () => {
  it('submits only a targeted repair and refuses a missing or unrelated source', async () => {
    const book = { id: 'book', sourceId: 'original', sourceUrl: 'https://example.com/1', missingChapterCount: 2 };
    expect(repairRequest({ ...book, sourceId: null })).toBeNull();
    expect(repairRequest({ ...book, sourceUrl: null })).toBeNull();
    expect(repairRequest({ ...book, missingChapterCount: 0 })).toBeNull();
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ job: { id: 'repair', repairMissing: true } }));
    const job = await createApiClient({ fetchImpl }).createSyncJob(repairRequest(book)!);
    expect(job.repairMissing).toBe(true);
    expect(fetchImpl.mock.calls[0]![0]).toBe('/api/sources/sync-jobs');
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body))).toEqual({
      bookId: book.id, sourceId: book.sourceId, url: book.sourceUrl, repairMissing: true,
    });
  });

  it('labels automatic repair before automatic refresh, partial results and deferred retries', () => {
    const job = {
      status: 'partial_completed', autoRefresh: true, repairMissing: true, failedChapters: 2,
      fetchedChapters: 4, totalChapters: 6, nextRetryAt: null,
    } as SyncJob;
    expect(isJobActive(job)).toBe(false);
    expect(jobKind({ ...job, repairMissing: false })).toBe('自动追更');
    expect(jobKind({ ...job, autoRefresh: false })).toBe('智能补章');
    expect(jobMessage(job)).toBe('自动补章 · 仍有缺章 · 已补 4 章 · 剩余 2 章');
    const retry = { ...job, status: 'pending' as const, nextRetryAt: '2026-01-01T00:00:00Z' };
    expect(jobLabel(retry)).toBe('待重试');
    expect(isJobActive(retry)).toBe(true);
    expect(jobMessage(retry)).toContain('自动重试');
    expect(jobLabel({ ...job, status: 'skipped' })).toBe('已跳过');
  });
});
