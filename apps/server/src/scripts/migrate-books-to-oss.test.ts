import { eq } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { bookBlobCleanup, bookChapters, books, users } from '../db/schema.js';
import * as store from '../storage/book-store.js';
import { bookRelPathFor, resolveSafeBookPath, writeBookFileAtomic } from '../storage/local-books.js';
import {
  closeIsolatedDb, createIsolatedDb, dropIsolatedDb, type IsolatedDb,
} from '../testkit/isolated-db.js';
import { migrateBooks, migrationOptions } from './migrate-books-to-oss.js';
import { restorePgChapters } from './restore-pg-chapters.js';

it('parses bounded migration concurrency and prevents unsafe option combinations', () => {
  expect(migrationOptions([]).concurrency).toBe(4);
  expect(migrationOptions(['--limit', '1', '--concurrency', '2'])).toMatchObject({ limit: 1, concurrency: 2 });
  for (const flags of [
    ['--dry-run', '--delete-local'], ['--dry-run', '--cleanup-local'],
    ['--limit', '1', '--truncate-pg-chapters'], ['--verify', '--truncate-pg-chapters'],
    ['--limit', '0'], ['--concurrency', '2.5'], ['--concurrency', '33'], ['--unknown'],
  ]) expect(() => migrationOptions(flags)).toThrow();
});

describe.runIf(inject('isolatedDb').available)('book maintenance with isolated PG', () => {
  let iso: IsolatedDb;
  const initial = { ...config };
  const userId = randomUUID();
  const utf8Buffer = Buffer.from('测试');
  const chapter = { chapterIndex: 0, title: '第一章', wordCount: 2, byteOffset: 0, byteLength: 6 };
  const contentSha256 = createHash('sha256').update(utf8Buffer).digest('hex');
  const meta = { userId, title: '测试', chapterCount: 1, fileSizeBytes: utf8Buffer.length, contentSha256 };

  beforeAll(async () => {
    iso = await createIsolatedDb('folio_migration');
    setDb(iso.db);
    await iso.db.insert(users).values({ id: userId, email: 'migration@example.com' });
    config.DATA_DIR = await mkdtemp(path.join(tmpdir(), 'folio-migration-'));
    config.BOOK_STORAGE_DRIVER = 'local';
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    setDb(null);
    const root = config.DATA_DIR;
    Object.assign(config, initial);
    if (root !== initial.DATA_DIR) await rm(root, { recursive: true, force: true });
    await closeIsolatedDb(iso);
    await dropIsolatedDb(iso.schemaName);
  });

  it('retains originals until verified, handles conflicts, resumes and restores local indexes', async () => {
    const db = iso.db;
    const id = randomUUID();
    const fileRelPath = bookRelPathFor(userId, id);
    await writeBookFileAtomic(fileRelPath, utf8Buffer);
    await db.insert(books).values({ ...meta, id, fileRelPath });
    await db.insert(bookChapters).values({ bookId: id, ...chapter });
    const id2 = randomUUID();
    const local = await store.writeBookBlobs({
      userId, bookId: id2, utf8Buffer, chapters: [chapter], driver: 'local',
    });
    await db.insert(books).values({ ...meta, id: id2, ...local });
    expect(await migrateBooks(['--dry-run'])).toBe(2);
    expect(await db.select().from(bookChapters)).toHaveLength(1);
    expect(await db.select().from(bookBlobCleanup)).toHaveLength(0);
    expect(await restorePgChapters([])).toBe(2);
    expect(await db.select().from(bookChapters)).toHaveLength(2);

    config.BOOK_STORAGE_DRIVER = 's3';
    vi.spyOn(store, 'writeBookBlobs').mockImplementation(async (input) => ({
      fileRelPath: store.planBookBlobs(input.userId, input.bookId, 's3', input.revision).fileRelPath,
      storageDriver: 's3', storageEncoding: 'gzip', storedSizeBytes: 85,
    }));
    const verify = vi.spyOn(store, 'verifyBookBlobs').mockResolvedValue(undefined);
    verify.mockImplementationOnce(async (book) => {
      await db.update(books).set({ contentSha256: 'e'.repeat(64) }).where(eq(books.id, book.id));
    });
    await expect(migrateBooks(['--limit', '1'])).rejects.toThrow('1 of 1');
    expect(await db.select().from(bookChapters)).toHaveLength(2);
    await db.update(books).set({ contentSha256 });
    verify.mockRejectedValueOnce(new Error('corrupt archive'));
    await expect(migrateBooks(['--limit', '1'])).rejects.toThrow('1 of 1');
    expect(await db.select().from(bookChapters)).toHaveLength(2);
    expect(await migrateBooks(['--limit', '1'])).toBe(1);
    expect(await db.select().from(bookChapters)).toHaveLength(1);
    expect(await migrateBooks([])).toBe(1);
    expect(await migrateBooks([])).toBe(0);
    expect(await migrateBooks(['--verify'])).toBe(2);
    expect(await db.select().from(bookChapters)).toHaveLength(0);
    expect(await readFile(resolveSafeBookPath(fileRelPath))).toEqual(utf8Buffer);
    await expect(restorePgChapters([])).rejects.toThrow('fully local');
    verify.mockRejectedValueOnce(new Error('missing object'));
    await expect(migrateBooks(['--cleanup-local', '--limit', '1'])).rejects.toThrow('1 of 1');
    expect(await migrateBooks(['--cleanup-local'])).toBe(2);
    expect(await migrateBooks(['--cleanup-local'])).toBe(0);
    await expect(readFile(resolveSafeBookPath(fileRelPath))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(resolveSafeBookPath(local.fileRelPath))).rejects.toMatchObject({ code: 'ENOENT' });

    await db.insert(bookChapters).values({ bookId: id, ...chapter });
    verify.mockImplementationOnce(async (book) => {
      await db.update(books).set({ storedSizeBytes: 100 }).where(eq(books.id, book.id));
    });
    await expect(migrateBooks(['--truncate-pg-chapters'])).rejects.toThrow('changed during verification');
    expect(await db.select().from(bookChapters)).toHaveLength(1);
    await migrateBooks(['--truncate-pg-chapters']);
    expect(await db.select().from(bookChapters)).toHaveLength(0);
  });
});
