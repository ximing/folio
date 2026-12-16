import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzipSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config, envSchema } from '../config.js';
import { evictBookCache } from './book-cache.js';
import {
  deleteBookBlobs, ensureLocalBookFile, openLocalBook, planBookBlobs, readBookChapters,
  loadGzipForConversion, readBookBodyForSync, readChaptersForSync, verifyBookBlobs, writeBookBlobs,
} from './book-store.js';
import {
  createArchive, readTranslatedSegments, removeTranslationArchive, translationIndex, writeTranslatedSegments,
} from './translation-archive.js';
import { bookRelPathFor, readChapterSlice, resolveSafeBookPath, writeBookFileAtomic } from './local-books.js';

const { send, constructor, query } = vi.hoisted(() => ({
  send: vi.fn(), constructor: vi.fn(), query: vi.fn(),
}));
vi.mock('@aws-sdk/client-s3', async (importOriginal) => ({
  ...await importOriginal<typeof import('@aws-sdk/client-s3')>(),
  S3Client: class {
    constructor(options: unknown) { constructor(options); }
    send = send;
  },
}));
vi.mock('../db/index.js', () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ orderBy: query }) }) }) }),
}));

const initial = { ...config };
const objects = new Map<string, Buffer>();
const utf8Buffer = Buffer.from('中文示例');
const chapters = [
  { chapterIndex: 0, title: '一', wordCount: 2, byteOffset: 0, byteLength: 6 },
  { chapterIndex: 1, title: '二', wordCount: 2, byteOffset: 6, byteLength: 6 },
];
const metadata = {
  contentSha256: createHash('sha256').update(utf8Buffer).digest('hex'),
  fileSizeBytes: utf8Buffer.length, chapterCount: chapters.length,
};
const userId = randomUUID();
const id = randomUUID();
const input = { userId, bookId: id, utf8Buffer, chapters };

function mockCommand(command: { constructor: { name: string }; input: { Key: string; Body?: Buffer } }) {
  const { Key, Body } = command.input;
  const data = objects.get(Key);
  switch (command.constructor.name) {
    case 'PutObjectCommand': objects.set(Key, Body!); return {};
    case 'GetObjectCommand':
      if (!data) throw Object.assign(new Error('missing'), { name: 'NoSuchKey' });
      return { Body: { transformToByteArray: async () => data } };
    case 'HeadObjectCommand': return { ContentLength: data?.length };
    case 'DeleteObjectCommand': objects.delete(Key); return {};
    default: throw new Error('Unexpected command');
  }
}

let tempDir: string | undefined;
beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), 'folio-books-'));
  Object.assign(config, {
    DATA_DIR: tempDir,
    BOOK_STORAGE_DRIVER: 'local', BOOK_S3_REGION: 'test', BOOK_S3_BUCKET: 'change-me',
    BOOK_S3_ENDPOINT: 'https://example.invalid', BOOK_S3_FORCE_PATH_STYLE: false,
    BOOK_S3_ACCESS_KEY_ID: 'change-me', BOOK_S3_SECRET_ACCESS_KEY: 'change-me',
  });
  send.mockReset().mockImplementation(mockCommand);
  query.mockReset();
  objects.clear();
});

afterEach(async () => {
  Object.assign(config, initial);
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

async function save(driver: 's3' | 'local' = 's3') {
  const stored = await writeBookBlobs({ ...input, driver });
  return { id, userId, ...metadata, ...stored };
}

describe('book revisions', () => {
  it('uses independent defaults and parses blank optional budget', () => {
    const env = envSchema.parse({
      ...process.env, BOOK_STORAGE_DRIVER: undefined, BOOK_S3_FORCE_PATH_STYLE: undefined,
      BOOK_CACHE_MAX_GB: undefined, CATALOG_MAX_STORAGE_GB: '',
    });
    expect(env.BOOK_STORAGE_DRIVER).toBe('local');
    expect(env.BOOK_S3_FORCE_PATH_STYLE).toBe(false);
    expect(env.BOOK_CACHE_MAX_GB).toBe(30);
    expect(env.CATALOG_MAX_STORAGE_GB).toBeUndefined();
    expect(envSchema.safeParse({
      ...process.env, BOOK_STORAGE_DRIVER: 's3', BOOK_S3_BUCKET: '',
    }).success).toBe(false);
  });

  it('stores plain local files and invalidates the index even for identical body SHA', async () => {
    const old = await save('local');
    expect(old.storedSizeBytes).toBe(utf8Buffer.length);
    expect(await readBookBodyForSync(old)).toEqual(utf8Buffer);
    await expect(readBookBodyForSync({ ...old, contentSha256: 'invalid' })).rejects.toThrow('checksum');
    expect(await readChapterSlice(await openLocalBook(old), 6, 6)).toBe('示例');
    expect(await readBookChapters(old)).toEqual(chapters);
    const renamed = chapters.map((ch) => ({ ...ch, title: '修订' }));
    const plan = planBookBlobs(userId, id);
    const current = { ...old, ...await writeBookBlobs({ ...input, chapters: renamed, revision: plan.revision }) };
    expect(current.fileRelPath).toBe(plan.fileRelPath);
    expect(await readBookChapters(current)).toEqual(renamed);
    await deleteBookBlobs(old);
    await expect(openLocalBook(old)).rejects.toMatchObject({ status: 404 });
    expect(await readFile(await ensureLocalBookFile(current))).toEqual(utf8Buffer);
    await expect(deleteBookBlobs({ ...current, userId: randomUUID() })).rejects.toThrow();
    expect(() => planBookBlobs(userId, id, 'local', '..')).toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('reads only legacy indexes from PG, without writing during dry runs', async () => {
    const book = { ...metadata, id, userId, storageDriver: 'local', fileRelPath: bookRelPathFor(userId, id) };
    await writeBookFileAtomic(book.fileRelPath, utf8Buffer);
    query.mockResolvedValue(chapters);
    expect(await readBookChapters(book)).toEqual(chapters);
    expect(query).toHaveBeenCalledTimes(1);
    await expect(stat(resolveSafeBookPath(book.fileRelPath.replace('book.txt', 'chapters.json'))))
      .rejects.toMatchObject({ code: 'ENOENT' });
    const newer = await save('local');
    await deleteBookBlobs(book);
    expect(await readBookChapters(newer)).toEqual(chapters);
  });

  it('keeps cold uploads off disk, fetches each object once and verifies without cache', async () => {
    const book = await save();
    expect(constructor).toHaveBeenCalledWith(expect.objectContaining({
      forcePathStyle: false, requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    }));
    expect(book.storageEncoding).toBe('zstd');
    expect(book.fileRelPath.endsWith('/book.txt.zst')).toBe(true);
    const body = objects.get(book.fileRelPath)!;
    const key = book.fileRelPath.replace('book.txt.zst', 'chapters.json.zst');
    const index = objects.get(key)!;
    expect(zstdDecompressSync(body)).toEqual(utf8Buffer);
    expect(JSON.parse(zstdDecompressSync(index).toString())).toEqual({
      v: 1, chapters: [['一', 2, 0, 6], ['二', 2, 6, 6]],
    });
    expect(book.storedSizeBytes).toBe(body.length + index.length);
    await verifyBookBlobs(book, true, chapters);
    expect(await readBookBodyForSync(book)).toEqual(utf8Buffer);
    expect(await readChaptersForSync(book)).toEqual(chapters);
    await expect(stat(resolveSafeBookPath('book-cache'))).rejects.toMatchObject({ code: 'ENOENT' });
    send.mockClear();
    const files = await Promise.all(Array.from({ length: 12 }, () => ensureLocalBookFile(book)));
    expect(await readFile(files[0]!)).toEqual(utf8Buffer);
    expect(send).toHaveBeenCalledTimes(1);
    const indexes = await Promise.all(Array.from({ length: 12 }, () => readBookChapters(book)));
    expect(indexes[0]).toEqual(chapters);
    expect(send).toHaveBeenCalledTimes(2);
    await rm(path.join(path.dirname(files[0]!), 'chapters.json'));
    expect(await readBookChapters(book)).toEqual(chapters);
    expect(send).toHaveBeenCalledTimes(2);
    objects.delete(key);
    await expect(verifyBookBlobs(book, false)).rejects.toThrow('size mismatch');
    await deleteBookBlobs(book);
    expect(objects.size).toBe(0);
    await expect(stat(files[0]!)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readBookChapters(book)).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it('handles gzip archives for conversion and cleans only the old revision', async () => {
    const book = await save();
    const fileRelPath = `books/${userId}/${id}/${randomUUID()}/book.txt.gz`;
    const old = { ...book, storageEncoding: 'gzip', fileRelPath };
    objects.set(fileRelPath, gzipSync(utf8Buffer));
    objects.set(fileRelPath.replace('book.txt', 'chapters.json'), gzipSync(JSON.stringify({
      v: 1, chapters: [['一', 2, 0, 6], ['二', 2, 6, 6]],
    })));
    expect(await loadGzipForConversion(old, promisify(gunzip))).toEqual({ utf8Buffer, chapters });
    await expect(stat(resolveSafeBookPath('book-cache'))).rejects.toMatchObject({ code: 'ENOENT' });
    // Even old plaintext left by the transition release must never be served.
    const cachedBody = fileRelPath.replace('books/', 'book-cache/').slice(0, -3);
    await writeBookFileAtomic(cachedBody, utf8Buffer);
    await writeBookFileAtomic(cachedBody.replace('book.txt', 'chapters.json'), Buffer.from(JSON.stringify({
      v: 1, chapters: [['一', 2, 0, 6], ['二', 2, 6, 6]],
    })));
    send.mockClear();
    await expect(readBookChapters(old)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(readBookBodyForSync(old)).rejects.toThrow();
    await expect(readChaptersForSync(old)).rejects.toThrow();
    await expect(ensureLocalBookFile(old)).rejects.toThrow();
    await expect(openLocalBook({ ...old, storageEncoding: 'zstd' })).rejects.toThrow();
    await expect(verifyBookBlobs(old, true)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await deleteBookBlobs(old);
    await expect(stat(resolveSafeBookPath(cachedBody))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(objects.size).toBe(2);
    await verifyBookBlobs(book, true, chapters);
  });

  it('cleans partial writes and retries after a bad checksum', async () => {
    send.mockRejectedValueOnce(new Error('failed put'));
    await expect(save()).rejects.toThrow('failed put');
    expect(objects.size).toBe(0);
    const book = await save();
    const original = objects.get(book.fileRelPath)!;
    objects.set(book.fileRelPath, zstdCompressSync(Buffer.alloc(utf8Buffer.length)));
    await expect(ensureLocalBookFile(book)).rejects.toThrow('checksum mismatch');
    objects.set(book.fileRelPath, original);
    expect(await readFile(await ensureLocalBookFile(book))).toEqual(utf8Buffer);
  });

  it('evicts oldest revisions down to 85% and keeps open downloads readable', async () => {
    const books = await Promise.all([save(), save(), save()]);
    const files = await Promise.all(books.map(ensureLocalBookFile));
    const handle = await openLocalBook(books[0]!);
    try {
      for (const [i, file] of files.entries()) await utimes(path.dirname(file), i + 1, i + 1);
      await evictBookCache(utf8Buffer.length * 2);
      await expect(stat(files[0]!)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(files[1]!)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(files[2]!)).toEqual(utf8Buffer);
      expect(await handle.readFile()).toEqual(utf8Buffer);
    } finally {
      await handle.close();
    }
  });
});

describe('per-book translation archives', () => {
  const scope = { userId, bookId: id, cacheVersion: randomUUID(), storageDriver: 's3' as const };
  const profile = 'f'.repeat(64);
  const items = new Map([['c'.repeat(64), 'The rain stopped.']]);

  it('persists Zstd objects across book revisions, with a manifest scoped to one generation', async () => {
    const book = await save();
    await createArchive(scope);
    expect(await readTranslatedSegments(scope, 0, profile)).toEqual(new Map());
    await writeTranslatedSegments(scope, 0, profile, items);
    await deleteBookBlobs(book);
    expect(objects.size).toBe(2);
    const index = translationIndex(scope);
    const file = '0-' + profile + '.json.zst';
    expect(JSON.parse(zstdDecompressSync(objects.get(index)!).toString())).toEqual({ v: 1, files: [file] });
    expect(JSON.parse(zstdDecompressSync(objects.get(index.replace('index.json.zst', file))!).toString()))
      .toEqual({ v: 1, items: [...items] });
    expect(await readTranslatedSegments(scope, 0, profile)).toEqual(items);
    expect(await readTranslatedSegments(scope, 1, profile)).toEqual(new Map());
    expect(await readTranslatedSegments(scope, 0, 'b'.repeat(64))).toEqual(new Map());
    const next = { ...scope, cacheVersion: randomUUID() };
    await createArchive(next);
    expect(await removeTranslationArchive(scope)).toBe(true);
    expect([...objects.keys()]).toEqual([translationIndex(next)]);
    expect(await removeTranslationArchive(scope)).toBe(true);
  });

  it('bounds cleanup passes, rejects invalid file names and never lists bucket contents', async () => {
    await createArchive(scope);
    for (let i = 0; i < 34; i++) await writeTranslatedSegments(scope, i, profile, items);
    expect(await removeTranslationArchive(scope)).toBe(false);
    expect(objects.size).toBe(3);
    expect(await removeTranslationArchive(scope)).toBe(true);
    expect(objects.size).toBe(0);
    expect(() => translationIndex({ ...scope, cacheVersion: '../' })).toThrow();
    await expect(writeTranslatedSegments(scope, 0, '../', items)).rejects.toThrow();
    objects.set(translationIndex(scope), zstdCompressSync(JSON.stringify({ v: 1, files: ['../../index.json.zst'] })));
    await expect(removeTranslationArchive(scope)).rejects.toThrow();
    expect(objects.size).toBe(1);
  });
});
