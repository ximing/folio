import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  bookTranslationPreferenceInputSchema, joinTranslationParts, type BookTranslationPreference,
  type BookTranslationPreferenceInput, type CachedTranslations, type translationSegments,
} from '@folio/dto';
import { getDb } from '../db/index.js';
import { bookTranslationPreferences as preferences, books } from '../db/schema.js';
import { AppError } from '../errors.js';
import { enqueueTranslationCleanup, runBlobCleanup } from '../storage/blob-cleanup.js';
import {
  createArchive, readTranslatedSegments, writeTranslatedSegments, type TranslationArchive,
} from '../storage/translation-archive.js';
import type { Secrets } from './settings.js';

type Row = typeof preferences.$inferSelect;
type Direction = Pick<BookTranslationPreferenceInput, 'sourceLanguage' | 'targetLanguage'>;
type Segments = ReturnType<typeof translationSegments>;
type Archive = TranslationArchive & { updatedAt: Date };
export type Scope = Archive & { index: number; cacheKey: string };

export function stale() {
  return new AppError(409, 'TRANSLATION_STALE', '正文或翻译配置已更新，请重新加载章节或更新离线缓存。');
}

function archive(row: Row): Archive {
  const { storageDriver } = row;
  if (storageDriver !== 's3' && storageDriver !== 'local') throw AppError.of(500, 'INTERNAL_ERROR');
  return { ...row, storageDriver };
}

export function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

export function profile(row: Row, settings: Secrets | undefined, direction: Direction): string {
  // Bump the prompt version when changing the translation instructions.
  // Parsed settings have schema-defined property order. Never include apiKey.
  return digest(JSON.stringify([
    'fiction-v1', row.cacheVersion, settings?.providerId, settings?.baseUrl, settings?.model,
    settings?.parameters, direction.sourceLanguage, direction.targetLanguage,
  ]));
}

export function publicPreference(row: Row, settings?: Secrets): BookTranslationPreference {
  const { mode, sourceLanguage, targetLanguage } = row;
  const input = bookTranslationPreferenceInputSchema.parse({ mode, sourceLanguage, targetLanguage });
  return { ...input, cacheKey: profile(row, settings, row) };
}

function owned(userId: string, bookId: string) {
  return and(eq(books.id, bookId), eq(books.userId, userId));
}

function where(userId: string, bookId: string) {
  return and(eq(preferences.bookId, bookId), eq(preferences.userId, userId));
}

export async function readPreference(userId: string, bookId: string): Promise<Row | null> {
  const [found] = await getDb().select({ id: books.id, row: preferences }).from(books)
    .leftJoin(preferences, where(userId, bookId)).where(owned(userId, bookId));
  if (!found) throw AppError.of(404, 'BOOK_NOT_FOUND');
  return found.row;
}

export async function savePreference(userId: string, bookId: string, input?: BookTranslationPreferenceInput) {
  return getDb().transaction(async tx => {
    const [book] = await tx.select({ storageDriver: books.storageDriver }).from(books)
      .where(owned(userId, bookId)).for('update');
    if (!book) throw AppError.of(404, 'BOOK_NOT_FOUND');
    const condition = where(userId, bookId);
    const [previous] = await tx.select().from(preferences).where(condition);
    if (previous) {
      if (!input) return previous;
      const [saved] = await tx.update(preferences).set({ ...input, updatedAt: new Date() })
        .where(condition).returning();
      return saved!;
    }
    // Old clients send batches without first saving a reading mode.
    const [created] = await tx.insert(preferences)
      .values({ userId, bookId, storageDriver: book.storageDriver, ...input }).returning();
    await createArchive(archive(created!));
    return created!;
  });
}

export async function clearTranslations(userId: string, bookId: string) {
  const job = await getDb().transaction(async tx => {
    const id = await enqueueTranslationCleanup(tx, userId, bookId);
    if (!id) {
      if (!(await tx.select({ id: books.id }).from(books).where(owned(userId, bookId))).length) {
        throw AppError.of(404, 'BOOK_NOT_FOUND');
      }
      return;
    }
    const [row] = await tx.update(preferences).set({
      mode: 'original', cacheVersion: randomUUID(), updatedAt: new Date(),
    }).where(where(userId, bookId)).returning();
    await createArchive(archive(row!));
    return id;
  });
  if (job) await runBlobCleanup(job);
}

export async function chapterScope(
  userId: string, bookId: string, index: number, settings: Secrets, expectedKey?: string,
): Promise<Scope> {
  const row = await readPreference(userId, bookId) ?? await savePreference(userId, bookId);
  const cacheKey = profile(row, settings, settings);
  if (expectedKey && expectedKey !== cacheKey) throw stale();
  return { ...archive(row), index, cacheKey };
}

export function cachedLines(
  scope: Scope, segments: Segments, items: Map<string, string>, targetLanguage: string,
): CachedTranslations {
  const lines: (string | null)[] = [];
  const parts: string[] = [];
  let missing = false;
  for (const [i, segment] of segments.entries()) {
    const translated = items.get(digest(segment.text));
    if (translated) parts.push(translated);
    else missing = true;
    if (segments[i + 1]?.paragraph !== segment.paragraph) {
      lines.push(missing ? null : joinTranslationParts(parts, targetLanguage));
      parts.length = 0;
      missing = false;
    }
  }
  return { lines, cacheKey: scope.cacheKey };
}

// Each hot chapter is immutable until the merged file has been published.
// updatedAt is also checked on reads to observe writes by other API instances.
export function createTranslationStore() {
  type Entry = { revision: number; items: Map<string, string>; bytes: number };
  const cache = new Map<string, Entry>();
  let size = 0;
  function drop(key: string) {
    size -= cache.get(key)?.bytes ?? 0;
    cache.delete(key);
  }
  function keyOf(s: Scope) {
    return [s.userId, s.bookId, s.cacheKey, s.index].join(':');
  }
  function put(s: Scope, items: Map<string, string>) {
    const key = keyOf(s);
    drop(key);
    let bytes = 0;
    for (const text of items.values()) bytes += Buffer.byteLength(text) + 160;
    size += bytes;
    cache.set(key, { revision: s.updatedAt.getTime(), bytes, items });
    while (size > 32 * 1024 * 1024 || cache.size > 256) drop(cache.keys().next().value!);
    return items;
  }
  async function read(scope: Scope) {
    const key = keyOf(scope);
    const hit = cache.get(key);
    if (hit?.revision === scope.updatedAt.getTime()) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.items;
    }
    return put(scope, await readTranslatedSegments(scope, scope.index, scope.cacheKey));
  }
  async function merge(scope: Scope, additions: Map<string, string>, signal: AbortSignal) {
    // Do not hold a DB transaction or a row lock during a paid model call.
    const result = await getDb().transaction(async tx => {
      const condition = where(scope.userId, scope.bookId);
      const [current] = await tx.select().from(preferences).where(condition).for('update');
      if (!current || current.cacheVersion !== scope.cacheVersion || signal.aborted) throw stale();
      const latest = { ...scope, updatedAt: current.updatedAt };
      const previous = await read(latest);
      const items = new Map(previous);
      for (const [hash, value] of additions) if (!items.has(hash)) items.set(hash, value);
      await writeTranslatedSegments(scope, scope.index, scope.cacheKey, items, previous.size > 0);
      const updatedAt = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1));
      await tx.update(preferences).set({ updatedAt }).where(condition);
      return { updatedAt, items };
    });
    return put({ ...scope, updatedAt: result.updatedAt }, result.items);
  }
  function clear(prefix: string) {
    for (const key of cache.keys()) if (key.startsWith(prefix)) drop(key);
  }
  return { keyOf, read, merge, clear };
}
