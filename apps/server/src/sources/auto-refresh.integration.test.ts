import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { books, readingProgress, syncJobs, users, type NewBookRow } from '../db/schema.js';
import { closeIsolatedDb, createIsolatedDb, dropIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';
import { claimNextPendingSyncJob } from './sync-worker.js';
import { runAutoRefreshTick } from './auto-refresh.js';
import { createSyncJob, retrySyncJob } from './sync-jobs.service.js';

const now = new Date('2026-01-01T00:00:00.000Z');
const ago = (hours: number) => new Date(now.getTime() - hours * 3600_000);
const tick = {
  now,
  diskCheckFn: async () => ({ freeBytes: 500, minFreeBytes: 100, lowSpace: false }),
};

describe.runIf(inject('isolatedDb').available)('automatic source updates', () => {
  const initial = { ...config };
  const userId = randomUUID();
  let iso: IsolatedDb;

  beforeAll(async () => {
    iso = await createIsolatedDb('folio_refresh');
    setDb(iso.db);
    await iso.db.insert(users).values({ id: userId, email: 'refresh@example.com' });
  });

  beforeEach(async () => {
    config.SYNC_AUTO_REFRESH_ENABLED = true;
    config.SYNC_AUTO_REFRESH_BATCH_SIZE = 4;
    config.CATALOG_MAX_STORAGE_GB = undefined;
    await iso.db.delete(syncJobs);
    await iso.db.delete(books);
  });

  afterAll(async () => {
    Object.assign(config, initial);
    config.CATALOG_MAX_STORAGE_GB = initial.CATALOG_MAX_STORAGE_GB;
    setDb(null);
    await closeIsolatedDb(iso);
    await dropIsolatedDb(iso.schemaName);
  });

  async function addBook(values: Partial<NewBookRow> = {}) {
    const id = randomUUID();
    await iso.db.insert(books).values({
      id, userId, title: id, fileRelPath: id, contentSha256: 'f'.repeat(64),
      sourceId: 'bqg-info', sourceUrl: `https://www.bqg.info/book/${id}/`,
      serialStatus: 'ongoing', lastSyncedAt: ago(24), ...values,
    });
    return id;
  }

  it('claims a fresh TOC check before an older bulk import, then lets the import run', async () => {
    const queued = await createSyncJob(userId, {
      sourceId: 'bqg-info', url: 'https://www.bqg.info/book/10001/',
    });
    await iso.db.update(syncJobs).set({ createdAt: ago(48) });
    const id = await addBook();
    expect(await runAutoRefreshTick(tick)).toBe(1);
    expect(await claimNextPendingSyncJob()).toMatchObject({ bookId: id, autoRefresh: true });
    expect(await claimNextPendingSyncJob()).toMatchObject({ id: queued.id });
  });

  it('prioritizes recent readers, dispatches once per source group, and throttles unchanged checks', async () => {
    const regular = await addBook();
    const recent = await addBook({ lastSyncedAt: ago(24 * 60), lastRefreshQueuedAt: ago(2) });
    await iso.db.insert(readingProgress).values({ userId, bookId: recent, updatedAt: ago(2) });
    await Promise.all([runAutoRefreshTick(tick), runAutoRefreshTick(tick)]);
    expect(await iso.db.select().from(syncJobs)).toMatchObject([
      { bookId: recent, userId, targeted: true, autoRefresh: true, status: 'pending' },
    ]);
    expect(await runAutoRefreshTick(tick)).toBe(0);
    await iso.db.update(syncJobs).set({ status: 'skipped' });
    expect(await runAutoRefreshTick(tick)).toBe(1);
    expect(await iso.db.select().from(syncJobs).where(eq(syncJobs.status, 'pending')))
      .toMatchObject([{ bookId: regular }]);
    await iso.db.update(syncJobs).set({ status: 'skipped' });
    expect(await runAutoRefreshTick(tick)).toBe(0);
    expect(await runAutoRefreshTick({ ...tick, now: ago(-2) })).toBe(1);
  });

  it('respects 12h, stale 72h, unknown 7d and excludes completed, missing, disabled and sourceless books', async () => {
    await addBook({ lastSyncedAt: ago(11) });
    await addBook({ lastSyncedAt: ago(800), lastRefreshQueuedAt: ago(71) });
    await addBook({ serialStatus: 'unknown', lastSyncedAt: ago(167) });
    await addBook({ serialStatus: 'completed' });
    await addBook({ missingChapterCount: 1 });
    await addBook({ sourceId: 'disabled' });
    await addBook({ sourceUrl: null });
    expect(await runAutoRefreshTick(tick)).toBe(0);
    const later = { ...tick, now: ago(-1) };
    for (let i = 0; i < 3; i++) {
      expect(await runAutoRefreshTick(later)).toBe(1);
      await iso.db.update(syncJobs).set({ status: 'skipped' });
    }
    expect(await runAutoRefreshTick(later)).toBe(0);
  });

  it('checks switch, disk and budget before dispatch, and limits each batch', async () => {
    await addBook({ storageDriver: 's3', storedSizeBytes: 200 });
    await addBook({ sourceId: 'shuhaige', sourceUrl: 'https://www.shuhaige.net/12345/' });
    config.SYNC_AUTO_REFRESH_ENABLED = false;
    expect(await runAutoRefreshTick(tick)).toBe(0);
    config.SYNC_AUTO_REFRESH_ENABLED = true;
    expect(await runAutoRefreshTick({ ...tick, diskCheckFn: async () => ({
      freeBytes: 1, minFreeBytes: 10, lowSpace: true,
    }) })).toBe(0);
    config.CATALOG_MAX_STORAGE_GB = 200 / 1024 ** 3;
    expect(await runAutoRefreshTick(tick)).toBe(0);
    config.CATALOG_MAX_STORAGE_GB = undefined;
    config.SYNC_AUTO_REFRESH_BATCH_SIZE = 1;
    expect(await runAutoRefreshTick(tick)).toBe(1);
    expect(await runAutoRefreshTick(tick)).toBe(1);
    expect(await runAutoRefreshTick(tick)).toBe(0);
  });

  it('avoids concurrent manual duplicates, retains targeting on deletion, and guards explicit retries', async () => {
    const bookId = await addBook();
    const input = { bookId, sourceId: 'bqg-info', url: `https://www.bqg.info/book/${bookId}/` };
    const [job] = await Promise.all([createSyncJob(userId, input), runAutoRefreshTick(tick)]);
    expect(await iso.db.select().from(syncJobs)).toHaveLength(1);
    await iso.db.update(syncJobs).set({ status: 'failed' });
    await retrySyncJob(userId, job.id, { mode: 'resume' });
    await iso.db.delete(books).where(eq(books.id, bookId));
    expect(await iso.db.select().from(syncJobs)).toMatchObject([
      { targeted: true, autoRefresh: false, status: 'pending', bookId: null },
    ]);
    await iso.db.update(syncJobs).set({ status: 'skipped' });
    await expect(retrySyncJob(userId, job.id, { mode: 'resume' })).rejects.toMatchObject({ status: 409 });
  });
});
