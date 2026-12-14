import { eq, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { bookBlobCleanup, books, users } from '../db/schema.js';
import {
  closeIsolatedDb, createIsolatedDb, dropIsolatedDb, type IsolatedDb,
} from '../testkit/isolated-db.js';
import { conversionOptions, convertGzipToZstd } from './convert-gzip-to-zstd.js';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@aws-sdk/client-s3', async (original) => ({
  ...await original<typeof import('@aws-sdk/client-s3')>(),
  S3Client: class { send = send; },
}));

it('bounds conversion options and forbids conflicting flags', () => {
  expect(conversionOptions([]).concurrency).toBe(4);
  expect(conversionOptions(['--limit', '10', '--concurrency', '2'])).toMatchObject({ limit: 10, concurrency: 2 });
  for (const args of [['--limit', '0'], ['--concurrency', '33'], ['--verify', '--dry-run'], ['--unknown']]) {
    expect(() => conversionOptions(args)).toThrow();
  }
});

describe.runIf(inject('isolatedDb').available)('gzip archive conversion', () => {
  let iso: IsolatedDb;
  let directory: string | undefined;
  const initial = { ...config };
  const userId = randomUUID();
  const id = randomUUID();
  const source = `books/${userId}/${id}/${randomUUID()}/book.txt.gz`;
  const body = Buffer.from('测试');
  const index = JSON.stringify({ v: 1, chapters: [['甲', 2, 0, 6]] });
  const objects = new Map([
    [source, gzipSync(body)],
    [source.replace('book.txt', 'chapters.json'), gzipSync(index)],
  ]);

  beforeAll(async () => {
    iso = await createIsolatedDb('folio_conversion');
    setDb(iso.db);
    directory = await mkdtemp(path.join(tmpdir(), 'folio-conversion-'));
    Object.assign(config, {
      DATA_DIR: directory, BOOK_STORAGE_DRIVER: 's3', BOOK_S3_REGION: 'test',
      BOOK_S3_ENDPOINT: 'https://example.invalid', BOOK_S3_BUCKET: 'change-me',
      BOOK_S3_ACCESS_KEY_ID: 'change-me', BOOK_S3_SECRET_ACCESS_KEY: 'change-me',
    });
    await iso.db.insert(users).values({ id: userId, email: 'conversion@example.com' });
    await iso.db.insert(books).values({
      id, userId, title: '测试', fileRelPath: source, storageDriver: 's3', storageEncoding: sql`'gzip'`,
      storedSizeBytes: [...objects.values()].reduce((sum, data) => sum + data.length, 0),
      chapterCount: 1, fileSizeBytes: body.length, contentSha256: createHash('sha256').update(body).digest('hex'),
    });
  });

  afterAll(async () => {
    setDb(null);
    Object.assign(config, initial);
    if (directory) await rm(directory, { recursive: true, force: true });
    await closeIsolatedDb(iso);
    await dropIsolatedDb(iso.schemaName);
  });

  it('round-trips both objects, rejects integrity/CAS failures, defers old deletion and resumes', async () => {
    const db = iso.db;
    let conflict = false;
    let corruptIndex = false;
    send.mockImplementation(async (cmd) => {
      const { Key, Body } = cmd.input;
      const data = objects.get(Key);
      switch (cmd.constructor.name) {
        case 'PutObjectCommand':
          objects.set(Key, Body);
          return {};
        case 'GetObjectCommand':
          if (!data) throw new Error('missing');
          if (Key.endsWith('chapters.json.zst') && corruptIndex) {
            return { Body: { transformToByteArray: async () => zstdCompressSync(index.replace('甲', '乙')) } };
          }
          if (Key.endsWith('book.txt.zst') && conflict) {
            await db.update(books).set({ chapterCount: 2 }).where(eq(books.id, id));
          }
          return { Body: { transformToByteArray: async () => data } };
        case 'HeadObjectCommand': return { ContentLength: data?.length };
        default: throw new Error('Unexpected object mutation');
      }
    });
    expect(await convertGzipToZstd(['--dry-run'])).toBe(1);
    expect(objects.size).toBe(2);
    expect(await db.select().from(bookBlobCleanup)).toHaveLength(0);
    await expect(convertGzipToZstd(['--verify'])).rejects.toThrow('Unconverted');
    corruptIndex = true;
    await expect(convertGzipToZstd([])).rejects.toThrow('1 of 1');
    corruptIndex = false;
    conflict = true;
    await expect(convertGzipToZstd([])).rejects.toThrow('1 of 1');
    expect((await db.select().from(books))[0]?.fileRelPath).toBe(source);
    expect(await db.select().from(bookBlobCleanup)).toHaveLength(2);
    conflict = false;
    await db.update(books).set({ chapterCount: 1 }).where(eq(books.id, id));
    expect(await convertGzipToZstd(['--limit', '1'])).toBe(1);
    expect(await convertGzipToZstd([])).toBe(0);
    expect(await convertGzipToZstd(['--verify'])).toBe(1);
    const [book] = await db.select().from(books);
    expect(book?.storageEncoding).toBe('zstd');
    expect(book?.fileRelPath).toMatch(/book\.txt\.zst$/);
    const archived = objects.get(book!.fileRelPath)!;
    const chapters = objects.get(book!.fileRelPath.replace('book.txt', 'chapters.json'))!;
    expect(zstdDecompressSync(archived)).toEqual(body);
    expect(zstdDecompressSync(chapters).toString()).toEqual(index);
    expect(book?.storedSizeBytes).toBe(archived.length + chapters.length);
    expect(objects.has(source)).toBe(true);
    const jobs = await db.select().from(bookBlobCleanup);
    expect(jobs.some((job) => job.fileRelPath === source && job.runAfter > new Date())).toBe(true);
    expect(jobs.some((job) => job.fileRelPath === book?.fileRelPath)).toBe(false);
    expect(await readdir(directory!)).toEqual([]);
  });
});
