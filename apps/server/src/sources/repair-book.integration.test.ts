import { installTestSources } from '../testkit/sources.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DownloadedChapter } from '@folio/source-engine';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  getBookChapter, getBookDetail, ingestNormalizedBook, upsertReadingProgress,
} from '../books/books.service.js';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { books, syncJobChapterFailures as holes, syncJobs, users } from '../db/schema.js';
import { readBookBodyForSync } from '../storage/book-store.js';
import { closeIsolatedDb, createIsolatedDb, dropIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';
import { cancelSyncJob, createSyncJob } from './sync-jobs.service.js';
import { processOneSyncJob } from './sync-worker.js';

describe.runIf(inject('isolatedDb').available)('missing chapter repair (real PG)', () => {
  const originalDir = config.DATA_DIR;
  const userId = randomUUID();
  const sourceId = 'alpha';
  const kept = ['第一章\n\n  保留空白 😀 \t', '第三章\n\n原文\n\n中间换行  '];
  let dir: string;
  let iso: IsolatedDb;

  beforeAll(async () => {
    iso = await createIsolatedDb('folio_repair');
    setDb(iso.db);
    dir = await mkdtemp(path.join(os.tmpdir(), 'folio-repair-'));
    config.DATA_DIR = dir;
    await installTestSources(dir);
    await iso.db.insert(users).values({ id: userId, email: 'repair@example.com' });
  });

  afterAll(async () => {
    setDb(null);
    config.DATA_DIR = originalDir;
    await rm(dir, { recursive: true, force: true });
    await closeIsolatedDb(iso);
    await dropIsolatedDb(iso.schemaName);
  });

  async function fixture() {
    const url = 'https://www.alpha.test/book/' + randomUUID() + '/';
    const header = '书名：缺章测试\n作者：笔者\n\n';
    const text = header + kept.join('\n\n') + '\n';
    const book = await ingestNormalizedBook({
      userId, title: '缺章测试', author: '笔者', tags: ['保留标签'],
      sourceId, sourceUrl: url, serialStatus: 'completed', missingChapterCount: 4,
      utf8Content: text, onDuplicate: 'keep',
      explicitChapters: kept.map((section, chapterIndex) => ({
        chapterIndex, title: section.split('\n')[0]!, wordCount: 100,
        byteOffset: Buffer.byteLength(text.slice(0, text.indexOf(section))),
        byteLength: Buffer.byteLength(section),
      })),
    });
    const bookId = book.id;
    const [original] = await iso.db.insert(syncJobs).values({
      userId, sourceId, sourceUrl: url, bookId, status: 'partial_completed',
    }).returning();
    await iso.db.insert(holes).values([0, 2, 4, 5].map(chapterIndex => ({
      jobId: original!.id, bookId, userId, chapterIndex, chapterTitle: '章' + chapterIndex,
      chapterUrl: url + chapterIndex, errorMessage: 'missing',
    })));
    const enqueue = () => createSyncJob(userId, { bookId, sourceId, url, repairMissing: true });
    const row = async () => (await iso.db.select().from(books).where(eq(books.id, bookId)))[0]!;
    const unresolved = () => iso.db.select().from(holes)
      .where(and(eq(holes.bookId, bookId), isNull(holes.resolvedAt))).orderBy(holes.chapterIndex);
    return { bookId, enqueue, row, unresolved };
  }

  function repairs(...indexes: number[]) {
    return new Map<number, DownloadedChapter>(indexes.map(index => [index, {
      index, title: '章' + index, content: '补到的文字 ' + index, status: 'fetched', url: 'https://example.com/' + index,
    }]));
  }

  it('merges sparse positions over multiple rounds without touching the original sections or metadata', async () => {
    const { bookId, enqueue, row, unresolved } = await fixture();
    await upsertReadingProgress(userId, bookId, { chapterIndex: 1, scrollRatio: 0.41 });
    const before = await row();
    const job = await enqueue();
    await iso.db.update(syncJobs).set({ autoRefresh: true }).where(eq(syncJobs.id, job.id));
    const partial = await processOneSyncJob({
      fetchRepairsFn: async ({ failures, onProgress }) => {
        expect(failures.map(f => f.chapterIndex)).toEqual([0, 2, 4, 5]);
        await onProgress?.(2, 4);
        await iso.db.update(holes).set({ updatedAt: new Date() }).where(eq(holes.bookId, bookId));
        return repairs(0, 4);
      },
    });
    expect(partial).toMatchObject({
      status: 'partial_completed', repairMissing: true, autoRefresh: true,
      totalChapters: 4, fetchedChapters: 2, failedChapters: 2,
    });
    expect((await unresolved()).map(f => f.chapterIndex)).toEqual([2, 5]);
    expect((await row()).fileRelPath).not.toBe(before.fileRelPath);
    expect((await getBookDetail(userId, bookId)).readingProgress).toMatchObject({ chapterIndex: 2, scrollRatio: 0.41 });

    await enqueue();
    const completed = await processOneSyncJob({ fetchRepairsFn: async () => repairs(2, 5) });
    expect(completed).toMatchObject({ status: 'completed', fetchedChapters: 2, failedChapters: 0 });
    expect(await unresolved()).toHaveLength(0);
    expect(await getBookDetail(userId, bookId)).toMatchObject({
      title: '缺章测试', author: '笔者', tags: ['保留标签'], sourceUrl: before.sourceUrl,
      serialStatus: 'completed', chapterCount: 6, missingChapterCount: 0,
      readingProgress: { chapterIndex: 3, scrollRatio: 0.41 },
    });
    for (let i = 0; i < 6; i++) {
      const expected = i === 1 ? kept[0] : i === 3 ? kept[1] : '章' + i + '\n\n补到的文字 ' + i;
      expect((await getBookChapter(userId, bookId, i)).content).toBe(expected);
    }
    const final = await row();
    const data = await readBookBodyForSync(final);
    expect(final.contentSha256).toBe(createHash('sha256').update(data).digest('hex'));
    expect(final.fileSizeBytes).toBe(data.length);
  });

  it('does not publish when nothing matches, cancellation wins or the failure snapshot changes', async () => {
    const { bookId, enqueue, row, unresolved } = await fixture();
    const previous = await row();
    await enqueue();
    const empty = await processOneSyncJob({ fetchRepairsFn: async () => repairs() });
    expect(empty).toMatchObject({ status: 'partial_completed', fetchedChapters: 0, failedChapters: 4 });
    const job = await enqueue();
    const cancelled = await processOneSyncJob({ fetchRepairsFn: async () => {
      await cancelSyncJob(userId, job.id);
      return repairs(0);
    } });
    expect(cancelled?.status).toBe('cancelled');
    const stale = await enqueue();
    await iso.db.update(syncJobs).set({ autoRefresh: true }).where(eq(syncJobs.id, stale.id));
    const result = await processOneSyncJob({ fetchRepairsFn: async () => {
      await iso.db.update(holes).set({ chapterTitle: '新标题' })
        .where(and(eq(holes.bookId, bookId), eq(holes.chapterIndex, 0)));
      return repairs(0);
    } });
    expect(result?.status).toBe('skipped');
    expect((await row()).fileRelPath).toBe(previous.fileRelPath);
    expect(await unresolved()).toHaveLength(4);
  });
});
