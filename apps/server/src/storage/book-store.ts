import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { asc, eq } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rm, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { constants, zstdCompress, zstdDecompress } from 'node:zlib';
import type { ParsedChapter } from '../books/txt-parser.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { bookChapters } from '../db/schema.js';
import { AppError } from '../errors.js';
import { scheduleEviction, touchCache, withCachePin } from './book-cache.js';
import {
  assertSafeSegment, bookRelPathFor, resolveSafeBookPath, writeBookFileAtomic,
} from './local-books.js';

const zstd = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

export function compressBookData(data: Buffer) {
  return zstd(data, { params: { [constants.ZSTD_c_compressionLevel]: 9 } });
}

type Location = {
  userId: string; id: string; storageDriver: string; fileRelPath: string; storageEncoding?: string;
};
type Book = Location & {
  contentSha256: string;
  fileSizeBytes: number;
  chapterCount: number;
};
type Manifest = {
  fileRelPath: string;
  storedSizeBytes: number;
  storageDriver: 'local' | 's3';
  storageEncoding: 'plain' | 'zstd';
};

let client: S3Client | undefined;

export function bookStorage() {
  const {
    BOOK_S3_BUCKET: Bucket, BOOK_S3_REGION: region, BOOK_S3_ENDPOINT: endpoint,
    BOOK_S3_ACCESS_KEY_ID: accessKeyId, BOOK_S3_SECRET_ACCESS_KEY: secretAccessKey,
  } = config;
  if (!Bucket || !region || !endpoint || !accessKeyId || !secretAccessKey) {
    throw AppError.of(503, 'STORAGE_NOT_CONFIGURED');
  }
  client ??= new S3Client({
    region, endpoint, credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: config.BOOK_S3_FORCE_PATH_STYLE ?? false,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client, Bucket };
}

// Validate the entire pointer, including ownership, before any filesystem or OSS operation.
function paths(book: Location, maintenance = false) {
  const legacyPath = bookRelPathFor(book.userId, book.id);
  const root = path.posix.dirname(legacyPath);
  const remote = book.storageDriver === 's3';
  const legacy = !remote && book.fileRelPath === legacyPath;
  const revision = book.fileRelPath.split('/')[3]!;
  if (!legacy) assertSafeSegment(revision, 'revision');
  const prefix = legacy ? root : `${root}/${revision}`;
  if (remote && !maintenance && book.storageEncoding !== undefined && book.storageEncoding !== 'zstd') {
    throw AppError.of(400, 'VALIDATION_ERROR');
  }
  const gzip = maintenance && book.fileRelPath.endsWith('.gz');
  const suffix = remote ? (gzip ? '.gz' : '.zst') : '';
  if ((!remote && book.storageDriver !== 'local') || book.fileRelPath !== `${prefix}/book.txt${suffix}`) {
    throw AppError.of(400, 'VALIDATION_ERROR');
  }
  const dir = remote ? prefix.replace(/^books\//, 'book-cache/') : prefix;
  return {
    remote, legacy, dir, body: `${dir}/book.txt`, index: `${dir}/chapters.json`,
    bodyKey: book.fileRelPath, indexKey: `${prefix}/chapters.json${suffix}`,
  };
}

function validate(chapters: readonly ParsedChapter[], bytes: number, count = chapters.length): void {
  if (!count || chapters.length !== count) throw new Error('Invalid chapter count');
  for (const [i, ch] of chapters.entries()) {
    if (ch.chapterIndex !== i || typeof ch.title !== 'string' ||
        ![ch.wordCount, ch.byteOffset, ch.byteLength].every((n) => Number.isSafeInteger(n) && n >= 0) ||
        ch.byteOffset + ch.byteLength > bytes) {
      throw new Error(`Invalid chapter at index ${i}`);
    }
  }
}

function encode(chapters: readonly ParsedChapter[]): Buffer {
  return Buffer.from(JSON.stringify({
    v: 1, chapters: chapters.map((ch) => [ch.title, ch.wordCount, ch.byteOffset, ch.byteLength]),
  }));
}

function decode(book: Book, data: Buffer): ParsedChapter[] {
  const raw = JSON.parse(data.toString('utf8'));
  if (raw?.v !== 1 || !Array.isArray(raw.chapters)) throw new Error('Invalid chapter manifest');
  const chapters = raw.chapters.map((tuple: unknown, chapterIndex: number) => {
    if (!Array.isArray(tuple) || tuple.length !== 4) throw new Error('Invalid chapter tuple');
    const [title, wordCount, byteOffset, byteLength] = tuple;
    return { chapterIndex, title, wordCount, byteOffset, byteLength };
  });
  validate(chapters, book.fileSizeBytes, book.chapterCount);
  return chapters;
}

// Don't race cleanup against the other write if just one request fails.
async function both(a: Promise<unknown>, b: Promise<unknown>) {
  for (const result of await Promise.allSettled([a, b])) {
    if (result.status === 'rejected') throw result.reason;
  }
}

export function planBookBlobs(
  userId: string, bookId: string, driver = config.BOOK_STORAGE_DRIVER, revision: string = randomUUID(),
) {
  assertSafeSegment(revision, 'revision');
  const root = path.posix.dirname(bookRelPathFor(userId, bookId));
  const fileRelPath = `${root}/${revision}/book.txt${driver === 's3' ? '.zst' : ''}`;
  return { storageDriver: driver, fileRelPath, revision };
}

export async function writeBookBlobs(input: {
  userId: string; bookId: string; utf8Buffer: Buffer; chapters: readonly ParsedChapter[];
  driver?: 'local' | 's3'; revision?: string;
}): Promise<Manifest> {
  const { userId, bookId: id, utf8Buffer, chapters, driver = config.BOOK_STORAGE_DRIVER } = input;
  validate(chapters, utf8Buffer.length);
  const { fileRelPath } = planBookBlobs(userId, id, driver, input.revision);
  const location = { userId, id, storageDriver: driver, fileRelPath };
  const p = paths(location);
  const index = encode(chapters);
  try {
    if (driver === 'local') {
      await both(writeBookFileAtomic(p.body, utf8Buffer), writeBookFileAtomic(p.index, index));
      return { fileRelPath, storageDriver: driver, storageEncoding: 'plain', storedSizeBytes: utf8Buffer.length };
    }
    const { client, Bucket } = bookStorage();
    const [bodyZstd, indexZstd] = await Promise.all([compressBookData(utf8Buffer), compressBookData(index)]);
    await both(
      client.send(new PutObjectCommand({
        Bucket, Key: p.bodyKey, Body: bodyZstd, ContentType: 'text/plain; charset=utf-8',
      })),
      client.send(new PutObjectCommand({
        Bucket, Key: p.indexKey, Body: indexZstd, ContentType: 'application/json; charset=utf-8',
      })),
    );
    return {
      fileRelPath, storageDriver: driver, storageEncoding: 'zstd',
      storedSizeBytes: bodyZstd.length + indexZstd.length,
    };
  } catch (error) {
    await deleteBookBlobs(location).catch(() => undefined);
    throw error;
  }
}

type Unpack = (data: Uint8Array, options: { maxOutputLength: number }) => Promise<Buffer>;

async function fetchBlob(Key: string, maxOutputLength: number, unpack: Unpack = decompress): Promise<Buffer> {
  const { client, Bucket } = bookStorage();
  const { Body } = await client.send(new GetObjectCommand({ Bucket, Key }));
  if (!Body) throw new Error('Empty book object');
  return unpack(await Body.transformToByteArray(), { maxOutputLength });
}

function validateBody(book: Book, data: Buffer): Buffer {
  if (data.length !== book.fileSizeBytes ||
      createHash('sha256').update(data).digest('hex') !== book.contentSha256) {
    throw new Error('Book checksum mismatch');
  }
  return data;
}

async function fetchBody(book: Book): Promise<Buffer> {
  return validateBody(book, await fetchBlob(book.fileRelPath, book.fileSizeBytes));
}

// Background sync must not displace books being read.
export async function readBookBodyForSync(book: Book): Promise<Buffer> {
  const p = paths(book);
  if (p.remote) return fetchBody(book);
  return validateBody(book, await readFile(resolveSafeBookPath(p.body)));
}

function indexLimit(book: Book): number {
  // Each title has at most 255 characters. Allow JSON escapes and numeric fields.
  return 1024 + book.chapterCount * 2048;
}

function fetchIndex(book: Book, key: string) {
  return fetchBlob(key, indexLimit(book));
}

// Offline conversion only. Neither the filesystem cache nor the in-memory LRU participates.
export async function loadGzipForConversion(book: Book, legacyDecompress: Unpack) {
  const p = paths(book, true);
  if (!p.remote || !p.bodyKey.endsWith('.gz')) throw new Error('Expected a gzip revision');
  const [body, index] = await Promise.all([
    fetchBlob(p.bodyKey, book.fileSizeBytes, legacyDecompress),
    fetchBlob(p.indexKey, indexLimit(book), legacyDecompress),
  ]);
  return { utf8Buffer: validateBody(book, body), chapters: decode(book, index) };
}

export async function verifyBookBlobs(
  book: Book & { storedSizeBytes: number },
  deep: boolean,
  expectedChapters?: readonly ParsedChapter[],
): Promise<void> {
  const p = paths(book);
  if (!p.remote) throw new Error('Expected an S3 revision');
  const { client, Bucket } = bookStorage();
  const [body, index] = await Promise.all(
    [p.bodyKey, p.indexKey].map((Key) => client.send(new HeadObjectCommand({ Bucket, Key }))),
  );
  const a = body?.ContentLength ?? 0;
  const b = index?.ContentLength ?? 0;
  if (a <= 0 || b <= 0 || a + b !== book.storedSizeBytes) throw new Error('Book object size mismatch');
  if (deep) {
    const [, data] = await Promise.all([fetchBody(book), fetchIndex(book, p.indexKey)]);
    const actual = decode(book, data);
    if (expectedChapters && !encode(actual).equals(encode(expectedChapters))) {
      throw new Error('Book chapter index mismatch');
    }
  }
}

const bodyFlights = new Map<string, Promise<string>>();
const indexFlights = new Map<string, Promise<ParsedChapter[]>>();
const memory = new Map<string, ParsedChapter[]>();

function singleflight<T>(map: Map<string, Promise<T>>, key: string, work: () => Promise<T>): Promise<T> {
  const running = map.get(key);
  if (running) return running;
  const task = work().finally(() => map.delete(key));
  map.set(key, task);
  return task;
}

function missing(error: unknown) {
  const e = error as NodeJS.ErrnoException;
  return e?.code === 'ENOENT' || e?.name === 'NoSuchKey';
}

export async function ensureLocalBookFile(book: Book): Promise<string> {
  const p = paths(book);
  const file = resolveSafeBookPath(p.body);
  if (!p.remote) return file;
  return singleflight(bodyFlights, p.bodyKey, () => withCachePin(path.dirname(file), async () => {
    try {
      if ((await stat(file)).size === book.fileSizeBytes) {
        touchCache(file);
        return file;
      }
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const data = await fetchBody(book);
    await writeBookFileAtomic(p.body, data);
    scheduleEviction();
    return file;
  }));
}

// Acquire a descriptor before releasing the pin. An open file remains readable after unlink.
export async function openLocalBook(book: Book): Promise<FileHandle> {
  const p = paths(book);
  return withCachePin(resolveSafeBookPath(p.dir), async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await open(await ensureLocalBookFile(book), 'r');
      } catch (error) {
        if (!missing(error)) throw error;
        if (!p.remote || attempt > 0) throw AppError.of(404, 'BOOK_FILE_NOT_FOUND');
      }
    }
  });
}

export async function readChaptersForSync(book: Book): Promise<ParsedChapter[]> {
  const p = paths(book);
  if (p.remote) return decode(book, await fetchIndex(book, p.indexKey));
  try {
    return decode(book, await readFile(resolveSafeBookPath(p.index)));
  } catch (error) {
    if (!p.legacy || !missing(error)) throw error;
    const rows = await getDb().select().from(bookChapters)
      .where(eq(bookChapters.bookId, book.id)).orderBy(asc(bookChapters.chapterIndex));
    validate(rows, book.fileSizeBytes, book.chapterCount);
    return rows.map(({ chapterIndex, title, byteOffset, byteLength, wordCount }) =>
      ({ chapterIndex, title, byteOffset, byteLength, wordCount }));
  }
}

async function readCachedIndex(book: Book, p: ReturnType<typeof paths>) {
  if (!p.remote) return readChaptersForSync(book);
  const file = resolveSafeBookPath(p.index);
  try {
    const chapters = decode(book, await readFile(file));
    touchCache(file);
    return chapters;
  } catch {
    const data = await fetchIndex(book, p.indexKey);
    const chapters = decode(book, data);
    await writeBookFileAtomic(p.index, data);
    scheduleEviction();
    return chapters;
  }
}

export async function readBookChapters(book: Book): Promise<ParsedChapter[]> {
  const p = paths(book);
  const key = `${book.id}:${book.contentSha256}:${p.bodyKey}`;
  const cached = memory.get(key);
  if (cached) {
    memory.delete(key);
    memory.set(key, cached);
    if (p.remote) touchCache(resolveSafeBookPath(p.index));
    return cached;
  }
  return singleflight(indexFlights, p.bodyKey, () => withCachePin(resolveSafeBookPath(p.dir), async () => {
    const chapters = await readCachedIndex(book, p);
    memory.set(key, chapters);
    if (memory.size > 200) memory.delete(memory.keys().next().value!);
    return chapters;
  }));
}

export async function deleteBookBlobs(book: Location): Promise<void> {
  const p = paths(book, true);
  await Promise.allSettled([bodyFlights.get(p.bodyKey), indexFlights.get(p.bodyKey)]);
  for (const key of memory.keys()) {
    if (key.endsWith(`:${p.bodyKey}`)) memory.delete(key);
  }
  if (p.legacy) {
    await both(rm(resolveSafeBookPath(p.body), { force: true }), rm(resolveSafeBookPath(p.index), { force: true }));
    return;
  }
  if (p.remote) {
    const { client, Bucket } = bookStorage();
    await both(
      client.send(new DeleteObjectCommand({ Bucket, Key: p.bodyKey })),
      client.send(new DeleteObjectCommand({ Bucket, Key: p.indexKey })),
    );
  }
  await rm(resolveSafeBookPath(p.dir), { force: true, recursive: true });
}
