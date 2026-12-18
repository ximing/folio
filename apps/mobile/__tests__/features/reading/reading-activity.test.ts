import { ApiError, ReadingTracker, type ReadingClock } from '@folio/api-client';
import {
  readingSessionInputSchema,
  zonedParts,
  zonedTimeToUtc,
  type ReadingCalendar,
  type ReadingDay,
  type ReadingSessionInput,
  type ReadingSummary,
  type ReadingYear,
} from '@folio/dto';
import { describe, expect, it, vi } from 'vitest';
import { createReadingCapture } from '../../../src/features/reading/capture.js';
import {
  calendarCacheKey,
  createReadingPanels,
  isCurrentReader,
  parseReadingCache,
  readingCacheKey,
} from '../../../src/features/reading/panels.js';
import {
  createEventId,
  createReadingQueue,
  parseReadingQueue,
  readingQueueKey,
  unsyncedSeconds,
  type KeyValueStore,
} from '../../../src/features/reading/queue.js';

const BOOK = '11111111-1111-4111-8111-111111111111';
const ZONE = 'Asia/Shanghai';

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function noon(): number {
  return zonedTimeToUtc(2026, 6, 1, 12, 0, 0, ZONE);
}

function clockAt(start: number): ReadingClock & { advance(ms: number): void } {
  let now = start;
  let next = 1;
  return {
    now: () => now,
    timeZone: () => ZONE,
    newId: () => uuid(next++),
    advance(ms: number) {
      now += ms;
    },
  };
}

function session(id: string, activeSeconds = 30, startedAt = '2026-06-01T04:00:00.000Z'): ReadingSessionInput {
  const start = Date.parse(startedAt);
  return {
    clientEventId: id,
    bookId: BOOK,
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(start + activeSeconds * 1000).toISOString(),
    timeZone: ZONE,
    activeSeconds,
    chapterIndex: 2,
    paragraphIndex: 4,
  };
}

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(key) {
      return data.get(key) ?? null;
    },
    async setItem(key, value) {
      data.set(key, value);
    },
  };
}

function summary(total = 120): ReadingSummary {
  return {
    timeZone: ZONE,
    today: '2026-06-01',
    totalActiveSeconds: total,
    readingDays: total > 0 ? 2 : 0,
    bookCount: total > 0 ? 1 : 0,
    todayActiveSeconds: total > 0 ? 30 : 0,
    monthActiveSeconds: total,
    yearActiveSeconds: total,
    year: 2026,
    month: 6,
  };
}

function calendar(): ReadingCalendar {
  return {
    year: 2026,
    month: 6,
    timeZone: ZONE,
    days: [{ date: '2026-06-01', activeSeconds: 30, bookCount: 1 }],
  };
}

function day(): ReadingDay {
  return {
    date: '2026-06-01',
    timeZone: ZONE,
    activeSeconds: 30,
    books: [{ bookId: BOOK, title: '甲', author: '乙', activeSeconds: 30, sessions: 1 }],
  };
}

function year(): ReadingYear {
  return {
    year: 2026,
    timeZone: ZONE,
    totalActiveSeconds: 30,
    readingDays: 1,
    bookCount: 1,
    months: Array.from({ length: 12 }, (_, index) => ({
      month: index + 1,
      activeSeconds: index === 5 ? 30 : 0,
      readingDays: index === 5 ? 1 : 0,
      bookCount: index === 5 ? 1 : 0,
    })),
    books: [{ bookId: BOOK, title: '甲', author: '乙', activeSeconds: 30, readingDays: 1, lastReadOn: '2026-06-01' }],
  };
}

describe('reading capture', () => {
  function open(start = noon()) {
    const clock = clockAt(start);
    const sessions: ReadingSessionInput[] = [];
    const capture = createReadingCapture(new ReadingTracker(clock), (batch) => {
      sessions.push(...batch);
    });
    capture.setAppActive(true);
    capture.setFocused(true);
    return { clock, sessions, capture };
  }

  it('counts 45 idle seconds and leaves the following gap out', () => {
    const { clock, sessions, capture } = open();
    capture.note(BOOK, 0, 1);
    clock.advance(80_000);
    capture.tick();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ activeSeconds: 45, chapterIndex: 0, paragraphIndex: 1, timeZone: ZONE });
    const wall = Date.parse(sessions[0]!.endedAt) - Date.parse(sessions[0]!.startedAt);
    expect(wall).toBe(45_000);
    expect(readingSessionInputSchema.safeParse(sessions[0]).success).toBe(true);
  });

  it('drops time spent in the background', () => {
    const { clock, sessions, capture } = open();
    capture.note(BOOK, 1, 0);
    clock.advance(10_000);
    capture.setAppActive(false);
    clock.advance(60_000);
    capture.setAppActive(true);
    clock.advance(8_000);
    capture.setFocused(false);
    expect(sessions.map((item) => item.activeSeconds)).toEqual([10, 8]);
    const gap = Date.parse(sessions[1]!.startedAt) - Date.parse(sessions[0]!.endedAt);
    expect(gap).toBe(60_000);
  });

  it('splits a slice at Shanghai midnight and keeps the two local dates apart', () => {
    const midnight = zonedTimeToUtc(2026, 6, 2, 0, 0, 0, ZONE);
    const { clock, sessions, capture } = open(midnight - 20_000);
    capture.note(BOOK, 3, 1);
    clock.advance(30_000);
    capture.tick();
    capture.setFocused(false);
    expect(sessions.map((item) => item.activeSeconds)).toEqual([20, 10]);
    expect(sessions.map((item) => zonedParts(Date.parse(item.startedAt), ZONE).date)).toEqual([
      '2026-06-01',
      '2026-06-02',
    ]);
  });

  it('closes the slice when the chapter changes and keeps one slice across paragraphs', () => {
    const moved = open();
    moved.capture.note(BOOK, 1, 0);
    moved.clock.advance(15_000);
    moved.capture.note(BOOK, 4, 2);
    moved.clock.advance(6_000);
    moved.capture.setFocused(false);
    expect(moved.sessions.map((item) => [item.chapterIndex, item.activeSeconds])).toEqual([[1, 15], [4, 6]]);

    const same = open();
    same.capture.note(BOOK, 1, 0);
    same.clock.advance(10_000);
    same.capture.note(BOOK, 1, 7);
    same.clock.advance(10_000);
    same.capture.setFocused(false);
    expect(same.sessions).toHaveLength(1);
    expect(same.sessions[0]).toMatchObject({ chapterIndex: 1, activeSeconds: 20, paragraphIndex: 7 });
  });

  it('does not accrue before the reader is in the foreground', () => {
    const clock = clockAt(noon());
    const sessions: ReadingSessionInput[] = [];
    const capture = createReadingCapture(new ReadingTracker(clock), (batch) => sessions.push(...batch));
    capture.note(BOOK, 1, 0);
    clock.advance(30_000);
    capture.tick();
    expect(sessions).toHaveLength(0);
    capture.setAppActive(true);
    capture.setFocused(true);
    clock.advance(5_000);
    capture.setFocused(false);
    expect(sessions.map((item) => item.activeSeconds)).toEqual([5]);
  });
});

describe('reading queue', () => {
  it('issues ids the session schema accepts', () => {
    const real = globalThis.crypto;
    for (let index = 0; index < 5; index += 1) {
      expect(readingSessionInputSchema.shape.clientEventId.safeParse(createEventId()).success).toBe(true);
    }
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    expect(readingSessionInputSchema.shape.clientEventId.safeParse(createEventId()).success).toBe(true);
    vi.unstubAllGlobals();
  });

  it('dedupes by clientEventId, isolates users, and ignores an empty enqueue', async () => {
    const store = memory();
    const queue = createReadingQueue(store, vi.fn());
    const first = session(uuid(1), 10);
    const replacement = session(uuid(1), 40);
    await Promise.all([
      queue.enqueue('user-a', [first]),
      queue.enqueue('user-a', [replacement, session(uuid(2))]),
      queue.enqueue('user-b', [session(uuid(3))]),
      queue.enqueue('user-a', []),
    ]);
    const pendingA = await queue.pending('user-a');
    const pendingB = await queue.pending('user-b');
    expect(pendingA.map((item) => [item.clientEventId, item.activeSeconds])).toEqual([
      [uuid(1), 40],
      [uuid(2), 30],
    ]);
    expect(pendingB.map((item) => item.clientEventId)).toEqual([uuid(3)]);
    expect(store.data.has(readingQueueKey('user-a'))).toBe(true);
    expect(store.data.has(readingQueueKey('user-b'))).toBe(true);
    expect(unsyncedSeconds(pendingA)).toBe(70);
  });

  it('keeps a failed or retryable id and drops accepted or rejected ids', async () => {
    const store = memory();
    const seen: string[][] = [];
    let attempt = 0;
    const queue = createReadingQueue(store, async (batch) => {
      seen.push(batch.sessions.map((item) => item.clientEventId));
      attempt += 1;
      if (attempt === 1) throw new ApiError(0, 'NETWORK_ERROR', 'offline');
      if (attempt === 2) throw new Error('暂时失败');
      return {
        acceptedIds: [uuid(1)],
        rejectedIds: [uuid(2)],
        retryableIds: [uuid(3)],
      };
    });
    await queue.enqueue('user-a', [session(uuid(1)), session(uuid(2)), session(uuid(3))]);

    const offline = await queue.flush('user-a');
    expect(offline.offline).toBe(true);
    expect(offline.error).toContain('无法连接服务器');
    expect(await queue.pending('user-a')).toHaveLength(3);

    const failed = await queue.flush('user-a');
    expect(failed.offline).toBe(false);
    expect(failed.error).toBe('暂时失败');
    expect(await queue.pending('user-a')).toHaveLength(3);

    const partial = await queue.flush('user-a');
    expect(partial).toMatchObject({ accepted: 1, rejected: 1, retryable: 1, pending: 1, error: null });
    expect((await queue.pending('user-a')).map((item) => item.clientEventId)).toEqual([uuid(3)]);

    await queue.flush('user-a');
    expect(seen[3]).toEqual([uuid(3)]);
  });

  it('does not call submit when the queue is empty and continues past a full batch', async () => {
    const store = memory();
    const submit = vi.fn(async (batch: { sessions: ReadingSessionInput[] }) => ({
      acceptedIds: batch.sessions.map((item) => item.clientEventId),
      rejectedIds: [],
      retryableIds: [],
    }));
    const queue = createReadingQueue(store, submit);
    await expect(queue.flush('user-a')).resolves.toMatchObject({ pending: 0, accepted: 0 });
    expect(submit).not.toHaveBeenCalled();

    await queue.enqueue('user-a', Array.from({ length: 51 }, (_, index) => session(uuid(10 + index))));
    const flushed = await queue.flush('user-a');
    expect(flushed).toMatchObject({ accepted: 51, pending: 0 });
    expect(submit.mock.calls.map((call) => call[0].sessions.length)).toEqual([50, 1]);
    expect(await queue.pending('user-a')).toEqual([]);
  });

  it('counts only valid unsynced spans and drops malformed queued rows', () => {
    const valid = session(uuid(1), 30);
    const backwards = session(uuid(2), 30);
    backwards.endedAt = backwards.startedAt;
    expect(unsyncedSeconds([valid, backwards])).toBe(30);
    const raw = JSON.stringify([valid, { clientEventId: 'not-a-uuid' }, null]);
    expect(parseReadingQueue(raw).map((item) => item.clientEventId)).toEqual([uuid(1)]);
    expect(parseReadingQueue('not-json')).toEqual([]);
  });
});

describe('reading panels', () => {
  it('keeps a panel only for the reader who requested it', () => {
    expect(isCurrentReader('user-a', 'user-a')).toBe(true);
    expect(isCurrentReader('user-a', 'user-b')).toBe(false);
    expect(isCurrentReader('user-a', null)).toBe(false);
  });

  it('shows an empty server payload as empty and keeps the last good copy when offline', async () => {
    const store = memory();
    let mode: 'empty' | 'value' | 'offline' | 'invalid' = 'empty';
    const api = {
      summary: vi.fn(async () => {
        if (mode === 'offline') throw new ApiError(0, 'NETWORK_ERROR', 'offline');
        if (mode === 'invalid') return { totalActiveSeconds: '很多' };
        return summary(mode === 'empty' ? 0 : 120);
      }),
      calendar: vi.fn(async () => calendar()),
      day: vi.fn(async () => day()),
      year: vi.fn(async () => year()),
    };
    const panels = createReadingPanels(store, api);

    const empty = await panels.summary('user-a', ZONE);
    expect(empty.value).toMatchObject({ totalActiveSeconds: 0, readingDays: 0, bookCount: 0 });
    expect(empty).toMatchObject({ status: 'ready', stale: false, error: null });

    mode = 'value';
    await panels.summary('user-a', ZONE);
    mode = 'offline';
    const stale = await panels.summary('user-a', ZONE);
    expect(stale).toMatchObject({ status: 'ready', stale: true, offline: true });
    expect(stale.value).toMatchObject({ totalActiveSeconds: 120 });

    const other = await panels.summary('user-b', ZONE);
    expect(other).toMatchObject({ status: 'offline', value: null, stale: false });
    expect(parseReadingCache(store.data.get(readingCacheKey('user-a')) ?? null).summary?.totalActiveSeconds).toBe(120);

    mode = 'invalid';
    const invalid = await panels.summary('user-a', ZONE);
    expect(invalid).toMatchObject({ status: 'ready', stale: true, offline: false, error: '阅读统计格式无法识别' });
    expect(invalid.value?.totalActiveSeconds).toBe(120);
  });

  it('keeps sibling panel keys when calendar, day and year are stored together', async () => {
    const store = memory();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = {
      summary: vi.fn(async () => {
        await gate;
        return summary();
      }),
      calendar: vi.fn(async () => calendar()),
      day: vi.fn(async () => day()),
      year: vi.fn(async () => year()),
    };
    const panels = createReadingPanels(store, api);
    const pending = Promise.all([
      panels.summary('user-a', ZONE),
      panels.calendar('user-a', 2026, 6, ZONE),
      panels.day('user-a', '2026-06-01', ZONE),
      panels.year('user-a', 2026, ZONE),
    ]);
    release();
    await pending;
    const cached = parseReadingCache(store.data.get(readingCacheKey('user-a')) ?? null);
    expect(cached.summary?.totalActiveSeconds).toBe(120);
    expect(cached.calendars[calendarCacheKey(2026, 6)]?.days).toHaveLength(1);
    expect(cached.days['2026-06-01']?.books[0]?.title).toBe('甲');
    expect(cached.years['2026']?.books[0]?.title).toBe('甲');
    expect(cached.years['2026']?.months).toHaveLength(12);
  });

  it('drops an unrecognized cached panel without turning it into zeros', () => {
    const cached = parseReadingCache(JSON.stringify({
      summary: summary(),
      calendars: { bad: { year: '六月' }, [calendarCacheKey(2026, 6)]: calendar() },
      days: { nope: { activeSeconds: -1 } },
      years: null,
    }));
    expect(cached.summary?.bookCount).toBe(1);
    expect(cached.calendars[calendarCacheKey(2026, 6)]?.month).toBe(6);
    expect(cached.calendars.bad).toBeUndefined();
    expect(cached.days).toEqual({});
    expect(cached.years).toEqual({});
    expect(parseReadingCache('[]')).toEqual({ summary: null, calendars: {}, days: {}, years: {} });
  });
});
