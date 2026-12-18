import {
  acknowledgeReadingQueue,
  mergeReadingQueue,
  readingSessionBatchSchema,
  readingSessionInputSchema,
  splitReadingSpan,
  type ReadingCalendar,
  type ReadingDay,
  type ReadingSessionBatchResult,
  type ReadingSessionInput,
  type ReadingSummary,
  type ReadingYear,
  type TextPosition,
} from '@folio/dto';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function memoryStore(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function browserStore(): KeyValueStore {
  return localStorage;
}

const QUEUE = 'folio.web.reading.queue.v1:';
const TITLES = 'folio.web.reading.titles.v1:';
const CACHE = 'folio.web.reading.cache.v1:';
const PLACE = 'folio.web.reading.place.v1:';

export interface ReadingCache {
  timeZone: string;
  fetchedAt: string;
  summary?: ReadingSummary;
  calendars: Record<string, ReadingCalendar>;
  days: Record<string, ReadingDay>;
  years: Record<string, ReadingYear>;
}

function readJson<T>(store: KeyValueStore, key: string): T | null {
  const raw = store.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(store: KeyValueStore, key: string, value: unknown): void {
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // The browser can refuse the write when storage is full. Keep the in-memory queue.
  }
}

function validSession(value: unknown): value is ReadingSessionInput {
  return readingSessionInputSchema.safeParse(value).success;
}

export function rememberReadingPlace(
  userId: string,
  bookId: string,
  place: TextPosition,
  store: KeyValueStore = browserStore(),
): void {
  const current = readJson<Record<string, TextPosition>>(store, PLACE + userId) ?? {};
  current[bookId] = {
    chapterIndex: Math.max(0, Math.floor(place.chapterIndex)),
    paragraphIndex: Math.max(0, Math.floor(place.paragraphIndex)),
  };
  writeJson(store, PLACE + userId, current);
}

export function readingPlace(
  userId: string,
  bookId: string,
  store: KeyValueStore = browserStore(),
): TextPosition | null {
  const saved = readJson<Record<string, unknown>>(store, PLACE + userId)?.[bookId];
  if (typeof saved !== 'object' || saved === null) return null;
  const chapterIndex = (saved as { chapterIndex?: unknown }).chapterIndex;
  const paragraphIndex = (saved as { paragraphIndex?: unknown }).paragraphIndex;
  if (!Number.isInteger(chapterIndex) || (chapterIndex as number) < 0) return null;
  if (!Number.isInteger(paragraphIndex) || (paragraphIndex as number) < 0) return null;
  return { chapterIndex: chapterIndex as number, paragraphIndex: paragraphIndex as number };
}

export function readReadingQueue(userId: string, store: KeyValueStore = browserStore()): ReadingSessionInput[] {
  const parsed = readJson<unknown>(store, QUEUE + userId);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(validSession);
}

export function enqueueReadingSessions(
  userId: string,
  sessions: readonly ReadingSessionInput[],
  store: KeyValueStore = browserStore(),
): ReadingSessionInput[] {
  const incoming = sessions.filter(validSession);
  const next = mergeReadingQueue(readReadingQueue(userId, store), incoming);
  writeJson(store, QUEUE + userId, next);
  return next;
}

export function rememberBookTitle(
  userId: string,
  bookId: string,
  title: string,
  store: KeyValueStore = browserStore(),
): void {
  const cleaned = title.trim();
  if (!cleaned) return;
  const current = readJson<Record<string, string>>(store, TITLES + userId) ?? {};
  if (current[bookId] === cleaned) return;
  current[bookId] = cleaned;
  writeJson(store, TITLES + userId, current);
}

export function bookTitles(userId: string, store: KeyValueStore = browserStore()): Record<string, string> {
  const parsed = readJson<unknown>(store, TITLES + userId);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const titles: Record<string, string> = {};
  for (const [id, title] of Object.entries(parsed)) {
    if (typeof title === 'string' && title.trim()) titles[id] = title.trim();
  }
  return titles;
}

export function emptyReadingCache(timeZone: string): ReadingCache {
  return { timeZone, fetchedAt: new Date(0).toISOString(), calendars: {}, days: {}, years: {} };
}

export function readReadingCache(
  userId: string,
  timeZone: string,
  store: KeyValueStore = browserStore(),
): ReadingCache | null {
  const parsed = readJson<ReadingCache>(store, CACHE + userId);
  if (!parsed || parsed.timeZone !== timeZone || !parsed.calendars || !parsed.days || !parsed.years) return null;
  return parsed;
}

export function writeReadingCache(userId: string, cache: ReadingCache, store: KeyValueStore = browserStore()): void {
  writeJson(store, CACHE + userId, cache);
}

export function updateReadingCache(
  userId: string,
  timeZone: string,
  patch: Partial<Pick<ReadingCache, 'summary' | 'calendars' | 'days' | 'years'>>,
  store: KeyValueStore = browserStore(),
): ReadingCache {
  const current = readReadingCache(userId, timeZone, store) ?? emptyReadingCache(timeZone);
  const next: ReadingCache = {
    timeZone,
    fetchedAt: new Date().toISOString(),
    summary: patch.summary ?? current.summary,
    calendars: { ...current.calendars, ...patch.calendars },
    days: { ...current.days, ...patch.days },
    years: { ...current.years, ...patch.years },
  };
  writeReadingCache(userId, next, store);
  return next;
}

export interface PendingReading {
  activeSeconds: number;
  sessionCount: number;
  days: { date: string; activeSeconds: number }[];
}

/** Totals come only from spans the tracker actually closed. Missing days stay absent. */
export function pendingReading(sessions: readonly ReadingSessionInput[]): PendingReading {
  const days = new Map<string, number>();
  let activeSeconds = 0;
  let sessionCount = 0;
  for (const session of sessions) {
    const pieces = splitReadingSpan(session);
    if (pieces.length === 0) continue;
    sessionCount += 1;
    for (const piece of pieces) {
      activeSeconds += piece.activeSeconds;
      days.set(piece.localDate, (days.get(piece.localDate) ?? 0) + piece.activeSeconds);
    }
  }
  return {
    activeSeconds,
    sessionCount,
    days: [...days.entries()]
      .map(([date, seconds]) => ({ date, activeSeconds: seconds }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export interface ReadingSyncResult {
  pending: number;
  accepted: number;
  offline: boolean;
  message?: string;
}

export async function syncReadingQueue(
  userId: string,
  post: (sessions: ReadingSessionInput[]) => Promise<ReadingSessionBatchResult>,
  store: KeyValueStore = browserStore(),
): Promise<ReadingSyncResult> {
  const queued = readReadingQueue(userId, store);
  const sessions = queued.filter(validSession);
  if (sessions.length === 0) return { pending: 0, accepted: 0, offline: false };

  let accepted = 0;
  try {
    for (let offset = 0; offset < sessions.length; offset += 50) {
      const batch = sessions.slice(offset, offset + 50);
      const parsed = readingSessionBatchSchema.parse({ sessions: batch });
      const result = await post(parsed.sessions);
      accepted += result.acceptedIds.length;
      const latest = readReadingQueue(userId, store);
      writeJson(store, QUEUE + userId, acknowledgeReadingQueue(latest, result));
    }
  } catch (error) {
    const pending = readReadingQueue(userId, store).length;
    const offline = error instanceof TypeError
      || (typeof navigator !== 'undefined' && navigator.onLine === false);
    return {
      pending,
      accepted,
      offline,
      message: error instanceof Error ? error.message : '阅读记录暂时无法同步',
    };
  }
  return { pending: readReadingQueue(userId, store).length, accepted, offline: false };
}

const syncTails = new Map<string, Promise<ReadingSyncResult>>();

export function syncReadingQueueOnce(
  userId: string,
  post: (sessions: ReadingSessionInput[]) => Promise<ReadingSessionBatchResult>,
  store?: KeyValueStore,
): Promise<ReadingSyncResult> {
  const previous = syncTails.get(userId) ?? Promise.resolve();
  const run = previous.then(() => syncReadingQueue(userId, post, store), () => syncReadingQueue(userId, post, store));
  syncTails.set(userId, run);
  void run.then(() => {
    if (syncTails.get(userId) === run) syncTails.delete(userId);
  });
  return run;
}
