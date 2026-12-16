import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { readFile, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';
import { z } from 'zod';
import { bookStorage, compressBookData } from './book-store.js';
import { assertSafeSegment, resolveSafeBookPath, writeBookFileAtomic } from './local-books.js';

const unpack = promisify(zstdDecompress);
const objectLimit = 64 * 1024 * 1024;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const file = z.string().regex(/^[0-9]{1,10}-[0-9a-f]{64}\.json\.zst$/);
const indexSchema = z.object({ v: z.literal(1), files: z.array(file) });
const chapterSchema = z.object({
  v: z.literal(1),
  items: z.array(z.tuple([hash, z.string().min(1).max(20_000)])),
});

export type TranslationArchive = {
  userId: string; bookId: string; cacheVersion: string; storageDriver: 'local' | 's3';
};

function root(archive: TranslationArchive): string {
  const { userId, bookId, cacheVersion } = archive;
  assertSafeSegment(userId, 'userId');
  assertSafeSegment(bookId, 'bookId');
  assertSafeSegment(cacheVersion, 'cacheVersion');
  return `books/${userId}/${bookId}/translations/${cacheVersion}`;
}

export function translationIndex(archive: TranslationArchive) {
  return root(archive) + '/index.json.zst';
}

async function read(archive: TranslationArchive, Key: string): Promise<unknown> {
  let bytes: Uint8Array;
  if (archive.storageDriver === 's3') {
    const { client, Bucket } = bookStorage();
    const { Body } = await client.send(new GetObjectCommand({ Bucket, Key }));
    if (!Body) throw new Error('Empty translation object');
    bytes = await Body.transformToByteArray();
  } else {
    bytes = await readFile(resolveSafeBookPath(Key));
  }
  return JSON.parse((await unpack(bytes, { maxOutputLength: objectLimit })).toString('utf8'));
}

async function write(archive: TranslationArchive, Key: string, value: unknown) {
  const data = Buffer.from(JSON.stringify(value));
  if (data.byteLength > objectLimit) throw new Error('Translation object too large');
  const Body = await compressBookData(data);
  if (archive.storageDriver === 'local') return writeBookFileAtomic(Key, Body);
  const { client, Bucket } = bookStorage();
  await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentType: 'application/zstd' }));
}

// Explicitly record existing keys: deployments only need Get/Put/Delete on books/,
// not ListBucket permission or access to any other user's objects.
export function createArchive(archive: TranslationArchive) {
  return write(archive, translationIndex(archive), { v: 1, files: [] });
}

async function indexFiles(archive: TranslationArchive) {
  return indexSchema.parse(await read(archive, translationIndex(archive))).files;
}

export async function readTranslatedSegments(
  archive: TranslationArchive, chapter: number, cacheKey: string,
): Promise<Map<string, string>> {
  const name = file.parse(chapter + '-' + cacheKey + '.json.zst');
  if (!(await indexFiles(archive)).includes(name)) return new Map();
  const { items } = chapterSchema.parse(await read(archive, root(archive) + '/' + name));
  return new Map(items);
}

// Caller serializes read/merge/write with the preference row lock. Reserve an
// empty object before publishing a new name, so an interrupted write remains readable.
export async function writeTranslatedSegments(
  archive: TranslationArchive, chapter: number, cacheKey: string, items: Map<string, string>, published = false,
) {
  const name = file.parse(chapter + '-' + cacheKey + '.json.zst');
  const key = root(archive) + '/' + name;
  // A non-empty chapter was already indexed. Later batches only replace its body.
  const files = published ? null : await indexFiles(archive);
  if (files && !files.includes(name)) {
    await write(archive, key, { v: 1, items: [] });
    await write(archive, translationIndex(archive), { v: 1, files: [...files, name] });
  }
  await write(archive, key, { v: 1, items: Array.from(items) });
}

// Return false for large archives so a worker can continue in bounded transactions.
export async function removeTranslationArchive(archive: TranslationArchive): Promise<boolean> {
  const prefix = root(archive);
  if (archive.storageDriver === 'local') {
    await rm(resolveSafeBookPath(prefix), { force: true, recursive: true });
    return true;
  }
  const { client, Bucket } = bookStorage();
  const Key = translationIndex(archive);
  const files = await indexFiles(archive).catch((err: unknown) => {
    if (err instanceof Error && err.name === 'NoSuchKey') return [];
    throw err;
  });
  const batch = files.splice(0, 32);
  for (let i = 0; i < batch.length; i += 8) {
    await Promise.all(batch.slice(i, i + 8).map(name =>
      client.send(new DeleteObjectCommand({ Bucket, Key: prefix + '/' + name }))));
  }
  if (files.length) {
    await write(archive, Key, { v: 1, files });
    return false;
  }
  await client.send(new DeleteObjectCommand({ Bucket, Key }));
  return true;
}
