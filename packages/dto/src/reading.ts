import { z } from 'zod';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const READING_IDLE_MS = 45_000;
export const READING_SLICE_MS = 60_000;
export const READING_MAX_WALL_MS = 4 * 60 * 60 * 1000;
export const READING_MAX_AGE_MS = 120 * 24 * 60 * 60 * 1000;
export const READING_MAX_FUTURE_MS = 5 * 60 * 1000;

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64 || /\s/.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z.string().trim().min(1).max(64).refine(isValidTimeZone, '无效时区');

const zonedFormatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let cached = zonedFormatters.get(timeZone);
  if (!cached) {
    cached = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    zonedFormatters.set(timeZone, cached);
  }
  return cached;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  date: string;
}

export function zonedParts(epochMs: number, timeZone: string): ZonedParts {
  const parts = formatter(timeZone).formatToParts(new Date(epochMs));
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  const hourText = pick('hour') === '24' ? '00' : pick('hour');
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hourText),
    minute: Number(pick('minute')),
    second: Number(pick('second')),
    date: `${year}-${month}-${day}`,
  };
}

function addCalendarDays(year: number, month: number, day: number, days: number) {
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/** UTC milliseconds of a wall-clock time in an IANA time zone. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const desired = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = desired;
  for (let i = 0; i < 4; i += 1) {
    const parts = zonedParts(utc, timeZone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const diff = desired - asUtc;
    utc += diff;
    if (diff === 0) break;
  }
  return utc;
}

/** Next local midnight strictly after `epochMs`. An exact midnight moves forward one day. */
export function nextLocalMidnight(epochMs: number, timeZone: string): number {
  const parts = zonedParts(epochMs, timeZone);
  const next = addCalendarDays(parts.year, parts.month, parts.day, 1);
  return zonedTimeToUtc(next.year, next.month, next.day, 0, 0, 0, timeZone);
}

export function localToday(epochMs: number, timeZone: string): string {
  return zonedParts(epochMs, timeZone).date;
}

export function isDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export function monthRange(year: number, month: number): { start: string; end: string } {
  const start = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  const next = shiftMonth(year, month, 1);
  const end = `${String(next.year).padStart(4, '0')}-${String(next.month).padStart(2, '0')}-01`;
  return { start, end };
}

export function yearRange(year: number): { start: string; end: string } {
  return { start: `${String(year).padStart(4, '0')}-01-01`, end: `${String(year + 1).padStart(4, '0')}-01-01` };
}

export interface CalendarCell {
  date: string;
  day: number;
  activeSeconds: number;
}

/** Sunday-first month grid. Days without a stored session are zero, never estimated. */
export function calendarCells(
  year: number,
  month: number,
  days: readonly { date: string; activeSeconds: number }[],
): Array<CalendarCell | null> {
  const blanks = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const amounts = new Map(days.map((day) => [day.date, day.activeSeconds]));
  const cells: Array<CalendarCell | null> = Array.from({ length: blanks }, () => null);
  for (let day = 1; day <= count; day += 1) {
    const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    cells.push({ date, day, activeSeconds: amounts.get(date) ?? 0 });
  }
  return cells;
}

export function formatActiveDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0 && minutes > 0) return `${hours} 小时 ${minutes} 分钟`;
  if (hours > 0) return `${hours} 小时`;
  if (minutes > 0) return `${minutes} 分钟`;
  return `${total} 秒`;
}

export type PanelStatus = 'loading' | 'ready' | 'error' | 'offline';

export function panelStatus(input: {
  loading: boolean;
  error: boolean;
  offline: boolean;
  hasCache: boolean;
}): { status: PanelStatus; stale: boolean } {
  if (input.loading && !input.hasCache) return { status: 'loading', stale: false };
  if (input.error && !input.hasCache) return { status: input.offline ? 'offline' : 'error', stale: false };
  return { status: 'ready', stale: Boolean(input.error && input.hasCache) };
}

export const readingSessionInputSchema = z.object({
  clientEventId: z.string().uuid(),
  bookId: z.string().uuid(),
  startedAt: z.string().datetime({ offset: true }),
  endedAt: z.string().datetime({ offset: true }),
  timeZone: timeZoneSchema,
  activeSeconds: z.number().int().min(1).max(4 * 60 * 60),
  chapterIndex: z.number().int().min(0).max(1_000_000),
  paragraphIndex: z.number().int().min(0).max(2_147_483_647).optional(),
});
export type ReadingSessionInput = z.infer<typeof readingSessionInputSchema>;

export const readingSessionBatchSchema = z.object({
  sessions: z.array(readingSessionInputSchema).min(1).max(50),
});
export type ReadingSessionBatch = z.infer<typeof readingSessionBatchSchema>;

export const readingSessionBatchResultSchema = z.object({
  acceptedIds: z.array(z.string().uuid()),
  rejectedIds: z.array(z.string().uuid()),
  retryableIds: z.array(z.string().uuid()),
});
export type ReadingSessionBatchResult = z.infer<typeof readingSessionBatchResultSchema>;

export interface ReadingSpanPiece {
  dedupKey: string;
  clientEventId: string;
  bookId: string;
  startedAt: string;
  endedAt: string;
  timeZone: string;
  localDate: string;
  activeSeconds: number;
  chapterIndex: number;
  paragraphIndex?: number;
}

/**
 * Split one reported span at the reader’s local midnights and cap active time to the wall clock.
 * Dedup keys stay stable so an offline retry of the same clientEventId is stored once.
 */
export function splitReadingSpan(input: ReadingSessionInput): ReadingSpanPiece[] {
  if (!isValidTimeZone(input.timeZone)) return [];
  const start = Date.parse(input.startedAt);
  const end = Date.parse(input.endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  if (end - start > READING_MAX_WALL_MS) return [];
  const wallSeconds = Math.floor((end - start) / 1000);
  const active = Math.min(input.activeSeconds, wallSeconds);
  if (active < 1) return [];

  const slices: { start: number; end: number; localDate: string }[] = [];
  let cursor = start;
  while (cursor < end && slices.length < 8) {
    const boundary = Math.min(end, nextLocalMidnight(cursor, input.timeZone));
    if (boundary <= cursor) break;
    slices.push({ start: cursor, end: boundary, localDate: zonedParts(cursor, input.timeZone).date });
    cursor = boundary;
  }
  if (slices.length === 0) return [];

  const durations = slices.map((slice) => slice.end - slice.start);
  const total = durations.reduce((sum, value) => sum + value, 0);
  const exact = durations.map((duration) => (active * duration) / total);
  const seconds = exact.map((value) => Math.floor(value));
  let leftover = active - seconds.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const item of order) {
    if (leftover <= 0) break;
    seconds[item.index] = (seconds[item.index] ?? 0) + 1;
    leftover -= 1;
  }

  return slices.flatMap((slice, index) => {
    const activeSeconds = seconds[index] ?? 0;
    if (activeSeconds < 1) return [];
    const piece: ReadingSpanPiece = {
      dedupKey: slices.length === 1 ? input.clientEventId : `${input.clientEventId}#${slice.localDate}`,
      clientEventId: input.clientEventId,
      bookId: input.bookId,
      startedAt: new Date(slice.start).toISOString(),
      endedAt: new Date(slice.end).toISOString(),
      timeZone: input.timeZone,
      localDate: slice.localDate,
      activeSeconds,
      chapterIndex: input.chapterIndex,
    };
    if (input.paragraphIndex !== undefined) piece.paragraphIndex = input.paragraphIndex;
    return [piece];
  });
}

export function mergeReadingQueue<T extends { clientEventId: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  const map = new Map<string, T>();
  for (const item of existing) map.set(item.clientEventId, item);
  for (const item of incoming) map.set(item.clientEventId, item);
  return [...map.values()];
}

/** Drop stored and permanently rejected events. Keep retryable ids in the offline queue. */
export function acknowledgeReadingQueue<T extends { clientEventId: string }>(
  queue: readonly T[],
  result: { acceptedIds: readonly string[]; rejectedIds: readonly string[] },
): T[] {
  const drop = new Set([...result.acceptedIds, ...result.rejectedIds]);
  return queue.filter((item) => !drop.has(item.clientEventId));
}

export const readingSummarySchema = z.object({
  timeZone: z.string(),
  today: z.string(),
  totalActiveSeconds: z.number().int().nonnegative(),
  readingDays: z.number().int().nonnegative(),
  bookCount: z.number().int().nonnegative(),
  todayActiveSeconds: z.number().int().nonnegative(),
  monthActiveSeconds: z.number().int().nonnegative(),
  yearActiveSeconds: z.number().int().nonnegative(),
  year: z.number().int(),
  month: z.number().int(),
});
export type ReadingSummary = z.infer<typeof readingSummarySchema>;

export const readingCalendarQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  timeZone: timeZoneSchema,
});

export const readingCalendarSchema = z.object({
  year: z.number().int(),
  month: z.number().int(),
  timeZone: z.string(),
  days: z.array(z.object({
    date: z.string(),
    activeSeconds: z.number().int().nonnegative(),
    bookCount: z.number().int().nonnegative(),
  })),
});
export type ReadingCalendar = z.infer<typeof readingCalendarSchema>;

export const readingDaySchema = z.object({
  date: z.string(),
  timeZone: z.string(),
  activeSeconds: z.number().int().nonnegative(),
  books: z.array(z.object({
    bookId: z.string().uuid(),
    title: z.string(),
    author: z.string(),
    activeSeconds: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative(),
  })),
});
export type ReadingDay = z.infer<typeof readingDaySchema>;

export const readingYearSchema = z.object({
  year: z.number().int(),
  timeZone: z.string(),
  totalActiveSeconds: z.number().int().nonnegative(),
  readingDays: z.number().int().nonnegative(),
  bookCount: z.number().int().nonnegative(),
  months: z.array(z.object({
    month: z.number().int().min(1).max(12),
    activeSeconds: z.number().int().nonnegative(),
    readingDays: z.number().int().nonnegative(),
    bookCount: z.number().int().nonnegative(),
  })).length(12),
  books: z.array(z.object({
    bookId: z.string().uuid(),
    title: z.string(),
    author: z.string(),
    activeSeconds: z.number().int().nonnegative(),
    readingDays: z.number().int().nonnegative(),
    lastReadOn: z.string(),
  })),
});
export type ReadingYear = z.infer<typeof readingYearSchema>;
