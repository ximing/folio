import {
  panelStatus,
  readingCalendarSchema,
  readingDaySchema,
  readingSummarySchema,
  readingYearSchema,
  type PanelStatus,
  type ReadingCalendar,
  type ReadingDay,
  type ReadingSummary,
  type ReadingYear,
} from '@folio/dto';
import { humanError, isOfflineError } from '../../lib/errors.js';
import type { KeyValueStore } from './queue.js';

export function readingCacheKey(userId: string): string {
  return `folio.reading.panels.v1.${userId}`;
}

export interface ReadingPanelCache {
  summary: ReadingSummary | null;
  calendars: Record<string, ReadingCalendar>;
  days: Record<string, ReadingDay>;
  years: Record<string, ReadingYear>;
}

export interface PanelLoad<T> {
  value: T | null;
  status: PanelStatus;
  stale: boolean;
  offline: boolean;
  error: string | null;
}

export function emptyReadingCache(): ReadingPanelCache {
  return { summary: null, calendars: {}, days: {}, years: {} };
}

export function calendarCacheKey(year: number, month: number): string {
  return `${year}-${month}`;
}

/** A panel response belongs on screen only while the same reader is still signed in. */
export function isCurrentReader(ownerId: string, currentUserId: string | null): boolean {
  return currentUserId === ownerId;
}

function checked<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, value: unknown): T | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseReadingCache(raw: string | null): ReadingPanelCache {
  if (!raw) return emptyReadingCache();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return emptyReadingCache();
    const record = parsed as Record<string, unknown>;
    const calendars: Record<string, ReadingCalendar> = {};
    const days: Record<string, ReadingDay> = {};
    const years: Record<string, ReadingYear> = {};
    if (typeof record.calendars === 'object' && record.calendars) {
      for (const [key, value] of Object.entries(record.calendars)) {
        const item = checked(readingCalendarSchema, value);
        if (item) calendars[key] = item;
      }
    }
    if (typeof record.days === 'object' && record.days) {
      for (const [key, value] of Object.entries(record.days)) {
        const item = checked(readingDaySchema, value);
        if (item) days[key] = item;
      }
    }
    if (typeof record.years === 'object' && record.years) {
      for (const [key, value] of Object.entries(record.years)) {
        const item = checked(readingYearSchema, value);
        if (item) years[key] = item;
      }
    }
    return {
      summary: checked(readingSummarySchema, record.summary),
      calendars,
      days,
      years,
    };
  } catch {
    return emptyReadingCache();
  }
}

export async function loadPanel<T>(
  cached: T | null,
  load: () => Promise<unknown>,
  check: (value: unknown) => T | null,
): Promise<PanelLoad<T>> {
  try {
    const value = check(await load());
    if (!value) {
      const state = panelStatus({ loading: false, error: true, offline: false, hasCache: cached !== null });
      return {
        value: cached,
        status: state.status,
        stale: state.stale,
        offline: false,
        error: '阅读统计格式无法识别',
      };
    }
    return { value, status: 'ready', stale: false, offline: false, error: null };
  } catch (error) {
    const offline = isOfflineError(error);
    const state = panelStatus({ loading: false, error: true, offline, hasCache: cached !== null });
    return {
      value: cached,
      status: state.status,
      stale: state.stale,
      offline,
      error: humanError(error, '无法读取阅读统计'),
    };
  }
}

export function createReadingPanels(
  store: KeyValueStore,
  api: {
    summary(timeZone: string): Promise<unknown>;
    calendar(year: number, month: number, timeZone: string): Promise<unknown>;
    day(date: string, timeZone: string): Promise<unknown>;
    year(year: number, timeZone: string): Promise<unknown>;
  },
) {
  const chains = new Map<string, Promise<unknown>>();
  const exclusive = <T>(userId: string, task: () => Promise<T>): Promise<T> => {
    const previous = chains.get(userId) ?? Promise.resolve();
    const run = previous.then(task, task);
    chains.set(userId, run.then(() => undefined, () => undefined));
    return run;
  };
  const read = async (userId: string) => parseReadingCache(await store.getItem(readingCacheKey(userId)));
  const write = (userId: string, cache: ReadingPanelCache) => (
    store.setItem(readingCacheKey(userId), JSON.stringify(cache))
  );

  return {
    summary(userId: string, timeZone: string): Promise<PanelLoad<ReadingSummary>> {
      return exclusive(userId, async () => {
        const cache = await read(userId);
        const loaded = await loadPanel(cache.summary, () => api.summary(timeZone), (value) => checked(readingSummarySchema, value));
        if (loaded.value && !loaded.error) await write(userId, { ...(await read(userId)), summary: loaded.value });
        return loaded;
      });
    },
    calendar(userId: string, year: number, month: number, timeZone: string): Promise<PanelLoad<ReadingCalendar>> {
      return exclusive(userId, async () => {
        const key = calendarCacheKey(year, month);
        const cache = await read(userId);
        const loaded = await loadPanel(
          cache.calendars[key] ?? null,
          () => api.calendar(year, month, timeZone),
          (value) => checked(readingCalendarSchema, value),
        );
        if (loaded.value && !loaded.error) {
          const latest = await read(userId);
          latest.calendars[key] = loaded.value;
          await write(userId, latest);
        }
        return loaded;
      });
    },
    day(userId: string, date: string, timeZone: string): Promise<PanelLoad<ReadingDay>> {
      return exclusive(userId, async () => {
        const cache = await read(userId);
        const loaded = await loadPanel(
          cache.days[date] ?? null,
          () => api.day(date, timeZone),
          (value) => checked(readingDaySchema, value),
        );
        if (loaded.value && !loaded.error) {
          const latest = await read(userId);
          latest.days[date] = loaded.value;
          await write(userId, latest);
        }
        return loaded;
      });
    },
    year(userId: string, year: number, timeZone: string): Promise<PanelLoad<ReadingYear>> {
      return exclusive(userId, async () => {
        const key = String(year);
        const cache = await read(userId);
        const loaded = await loadPanel(
          cache.years[key] ?? null,
          () => api.year(year, timeZone),
          (value) => checked(readingYearSchema, value),
        );
        if (loaded.value && !loaded.error) {
          const latest = await read(userId);
          latest.years[key] = loaded.value;
          await write(userId, latest);
        }
        return loaded;
      });
    },
  };
}
