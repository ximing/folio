import { describe, expect, it, vi } from 'vitest';
import {
  CHARACTER_FULL_PARAGRAPH,
  characterCacheKey,
  splitReadingSpan,
  type CharacterGraph,
  type ReadingSessionInput,
} from '@folio/dto';
import { createApiClient } from '../api.js';
import {
  extractInput,
  filterCharacterGraph,
  graphWithinCeiling,
  isServiceOutage,
  layoutCharacters,
  loadCharacterGraph,
  saveCharacterGraph,
} from '../character-view.js';
import {
  bookTitles,
  enqueueReadingSessions,
  memoryStore,
  pendingReading,
  readReadingQueue,
  readingPlace,
  rememberBookTitle,
  rememberReadingPlace,
  syncReadingQueue,
  updateReadingCache,
} from '../reading-log.js';
import { ReadingTracker } from '../reading-tracker.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '11111111-1111-4111-8111-111111111112';
const BOOK = '22222222-2222-4222-8222-222222222222';

function eventId(n: number): string {
  return `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
}

function session(n: number, patch: Partial<ReadingSessionInput> = {}): ReadingSessionInput {
  return {
    clientEventId: eventId(n),
    bookId: BOOK,
    startedAt: '2026-12-18T02:00:00.000Z',
    endedAt: '2026-12-18T02:10:00.000Z',
    timeZone: 'Asia/Shanghai',
    activeSeconds: 600,
    chapterIndex: 0,
    ...patch,
  };
}

function graph(patch: Partial<CharacterGraph> = {}): CharacterGraph {
  const view = patch.view === undefined
    ? { chapterIndex: 1, paragraphIndex: 3, fullChapter: false, chapterTitle: '江边' }
    : patch.view;
  const base: CharacterGraph = {
    bookId: BOOK,
    title: '江灯',
    cacheKey: characterCacheKey(BOOK, view),
    modelConfigured: true,
    blocked: null,
    atProgress: true,
    progress: { chapterIndex: 4, paragraphIndex: 8 },
    view,
    chapters: [{ index: 1, title: '江边' }],
    characters: [{
      id: '林晚',
      name: '林晚',
      aliases: ['晚娘'],
      firstChapterIndex: 1,
      firstParagraphIndex: 0,
      summaries: [{ chapterIndex: 1, paragraphIndex: 1, text: '林晚在灯下抄书。' }],
      excerpts: [{ chapterIndex: 1, paragraphIndex: 1, text: '林晚在灯下抄书。' }],
    }],
    relations: [],
    coveredChunks: 1,
    remainingChunks: 2,
    generatedChunks: 0,
  };
  return { ...base, ...patch, cacheKey: patch.cacheKey ?? characterCacheKey(BOOK, patch.view === undefined ? view : patch.view) };
}

describe('reading collection', () => {
  it('does not count a hidden tab or a long gap after the reader goes idle', () => {
    let now = Date.parse('2026-12-18T02:00:00.000Z');
    let nextId = 1;
    const tracker = new ReadingTracker({
      now: () => now,
      timeZone: () => 'Asia/Shanghai',
      newId: () => eventId(nextId++),
    });
    tracker.setForeground(true);
    tracker.note(BOOK, 0, 2);
    now += 10_000;
    tracker.tick();
    now += 2 * 60 * 60 * 1000;
    tracker.tick();
    const slept = tracker.take(true).reduce((sum, item) => sum + item.activeSeconds, 0);
    expect(slept).toBe(45);

    tracker.setForeground(true);
    tracker.note(BOOK, 0, 2);
    now += 5_000;
    tracker.setForeground(false);
    now += 30_000;
    tracker.setForeground(true);
    tracker.note(BOOK, 1, 0);
    now += 4_000;
    const slices = tracker.take(true);
    expect(slices.map((item) => item.chapterIndex)).toEqual([0, 1]);
    expect(slices.reduce((sum, item) => sum + item.activeSeconds, 0)).toBe(9);
  });

  it('splits an active reading across local midnight without inventing extra time', () => {
    let now = Date.parse('2026-12-18T15:58:30.000Z');
    let nextId = 20;
    const tracker = new ReadingTracker({
      now: () => now,
      timeZone: () => 'Asia/Shanghai',
      newId: () => eventId(nextId++),
    });
    tracker.setForeground(true);
    tracker.note(BOOK, 3, 1);
    for (let step = 0; step < 9; step += 1) {
      now += 20_000;
      tracker.note(BOOK, 3, 1);
    }
    const slices = tracker.take(true);
    const dates = new Set(slices.flatMap((item) => splitReadingSpan(item).map((piece) => piece.localDate)));
    const seconds = slices.reduce((sum, item) => sum + item.activeSeconds, 0);
    expect(dates).toEqual(new Set(['2026-12-18', '2026-12-19']));
    expect(seconds).toBeGreaterThanOrEqual(170);
    expect(seconds).toBeLessThanOrEqual(180);
    expect(pendingReading(slices).days.map((day) => day.date)).toEqual(['2026-12-18', '2026-12-19']);
  });

  it('keeps each reader’s queue, retries the same event id, and drops only accepted or rejected rows', async () => {
    const store = memoryStore();
    const first = session(1);
    const second = session(2, { chapterIndex: 1 });
    const third = session(3, { chapterIndex: 2 });
    enqueueReadingSessions(USER_A, [first, first], store);
    enqueueReadingSessions(USER_B, [session(4)], store);
    rememberBookTitle(USER_A, BOOK, '江灯', store);
    expect(readReadingQueue(USER_A, store)).toHaveLength(1);
    expect(readReadingQueue(USER_B, store).map((item) => item.clientEventId)).toEqual([eventId(4)]);
    expect(bookTitles(USER_A, store)).toEqual({ [BOOK]: '江灯' });
    expect(bookTitles(USER_B, store)).toEqual({});

    enqueueReadingSessions(USER_A, [second, third], store);
    const posted: string[][] = [];
    let attempt = 0;
    const post = async (sessions: ReadingSessionInput[]) => {
      attempt += 1;
      posted.push(sessions.map((item) => item.clientEventId));
      if (attempt === 1) throw new TypeError('Failed to fetch');
      return {
        acceptedIds: [first.clientEventId],
        rejectedIds: [second.clientEventId],
        retryableIds: [third.clientEventId],
      };
    };
    const offline = await syncReadingQueue(USER_A, post, store);
    expect(offline.offline).toBe(true);
    expect(readReadingQueue(USER_A, store)).toHaveLength(3);
    const synced = await syncReadingQueue(USER_A, post, store);
    expect(synced.pending).toBe(1);
    expect(posted[0]).toEqual(posted[1]);
    expect(readReadingQueue(USER_A, store).map((item) => item.clientEventId)).toEqual([third.clientEventId]);
    expect(pendingReading([]).days).toEqual([]);

    const summary = {
      timeZone: 'Asia/Shanghai',
      today: '2026-12-18',
      totalActiveSeconds: 600,
      readingDays: 1,
      bookCount: 1,
      todayActiveSeconds: 600,
      monthActiveSeconds: 600,
      yearActiveSeconds: 600,
      year: 2026,
      month: 12,
    };
    updateReadingCache(USER_A, 'Asia/Shanghai', { summary }, store);
    updateReadingCache(USER_A, 'Asia/Shanghai', {
      days: { '2026-12-18': { date: '2026-12-18', timeZone: 'Asia/Shanghai', activeSeconds: 600, books: [] } },
    }, store);
    const cache = updateReadingCache(USER_B, 'Asia/Shanghai', { summary: { ...summary, totalActiveSeconds: 5 } }, store);
    expect(cache.summary?.totalActiveSeconds).toBe(5);
    expect(updateReadingCache(USER_A, 'Asia/Shanghai', {}, store).summary?.totalActiveSeconds).toBe(600);
    expect(updateReadingCache(USER_A, 'Asia/Shanghai', {}, store).days['2026-12-18']?.activeSeconds).toBe(600);
  });
});

describe('character spoiler boundary', () => {
  it('hides a later cache, a late source, and any alias that was not on the visible graph', () => {
    const store = memoryStore();
    const early = graph();
    const late = graph({
      view: { chapterIndex: 9, paragraphIndex: 0, fullChapter: false, chapterTitle: '后文' },
      characters: [{
        id: '林晚',
        name: '林晚',
        aliases: ['皇帝'],
        firstChapterIndex: 9,
        firstParagraphIndex: 0,
        summaries: [],
        excerpts: [{ chapterIndex: 9, paragraphIndex: 0, text: '原来林晚就是皇帝。' }],
      }],
    });
    saveCharacterGraph(USER_A, BOOK, { chapterIndex: 1, paragraphIndex: 3 }, early, store);
    saveCharacterGraph(USER_A, BOOK, { chapterIndex: 9, paragraphIndex: 0 }, late, store);
    saveCharacterGraph(USER_B, BOOK, { chapterIndex: 9, paragraphIndex: 0 }, late, store);

    expect(loadCharacterGraph(USER_A, BOOK, { chapterIndex: 1, paragraphIndex: 3 }, store)?.characters[0]?.aliases).toEqual(['晚娘']);
    expect(loadCharacterGraph(USER_A, BOOK, { chapterIndex: 2 }, store)).toBeNull();
    expect(loadCharacterGraph(USER_B, BOOK, { chapterIndex: 1, paragraphIndex: 3 }, store)).toBeNull();
    expect(JSON.stringify(loadCharacterGraph(USER_A, BOOK, { chapterIndex: 1, paragraphIndex: 3 }, store))).not.toContain('皇帝');

    const leaked = graph({
      characters: [{
        ...early.characters[0]!,
        excerpts: [{ chapterIndex: 8, paragraphIndex: 0, text: '后文里的身份。' }],
      }],
    });
    expect(graphWithinCeiling(leaked)).toBeNull();
    expect(filterCharacterGraph(early, '皇帝').characters).toEqual([]);
    expect(filterCharacterGraph(early, '晚娘').characters.map((item) => item.name)).toEqual(['林晚']);

    const input = extractInput({ chapterIndex: 1, paragraphIndex: 3 }, false);
    expect(input).toEqual({ chapterIndex: 1, paragraphIndex: 3 });
    expect(Object.keys(input)).not.toContain('content');
    const points = layoutCharacters(['林晚', '何叔'], 640, 420);
    expect(points.map((point) => point.id)).toEqual(['林晚', '何叔']);
    expect(points.every((point) => point.x > 0 && point.x < 640 && point.y > 0 && point.y < 420)).toBe(true);
  });

  it('asks only for the viewed position and never sends chapter text', async () => {
    const book = BOOK;
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(graph()))
      .mockResolvedValueOnce(Response.json({ ...graph(), generatedChunks: 1 }));
    const client = createApiClient({ fetchImpl });
    await client.getCharacterGraph(book, { chapterIndex: 1, paragraphIndex: 3 });
    await client.extractCharacters(book, extractInput({ chapterIndex: 1, paragraphIndex: 3 }));
    expect(fetchImpl.mock.calls.map(([url, init]) => [init?.method ?? 'GET', String(url), init?.body])).toEqual([
      ['GET', `/api/books/${book}/characters?chapterIndex=1&paragraphIndex=3`, undefined],
      ['POST', `/api/books/${book}/characters/extract`, JSON.stringify({ chapterIndex: 1, paragraphIndex: 3 })],
    ]);
    const posted = String(fetchImpl.mock.calls[1]?.[1]?.body);
    expect(posted).not.toContain('林晚在灯下抄书');
    expect(posted).not.toContain('content');
  });

  it('hides a whole-chapter cache after progress moves backward and keeps places per reader', () => {
    const store = memoryStore();
    const fullView = {
      chapterIndex: 1,
      paragraphIndex: CHARACTER_FULL_PARAGRAPH,
      fullChapter: true,
      chapterTitle: '江边',
    };
    rememberReadingPlace(USER_A, BOOK, { chapterIndex: 5, paragraphIndex: 2 }, store);
    saveCharacterGraph(USER_A, BOOK, { chapterIndex: 1 }, graph({
      view: fullView,
      atProgress: false,
      progress: { chapterIndex: 5, paragraphIndex: 2 },
    }), store);

    expect(loadCharacterGraph(
      USER_A,
      BOOK,
      { chapterIndex: 1 },
      store,
      readingPlace(USER_A, BOOK, store),
    )?.view?.fullChapter).toBe(true);

    rememberReadingPlace(USER_A, BOOK, { chapterIndex: 1, paragraphIndex: 1 }, store);
    expect(loadCharacterGraph(
      USER_A,
      BOOK,
      { chapterIndex: 1, paragraphIndex: 0 },
      store,
      readingPlace(USER_A, BOOK, store),
    )).toBeNull();
    expect(readingPlace(USER_B, BOOK, store)).toBeNull();
    rememberReadingPlace(USER_B, BOOK, { chapterIndex: 0, paragraphIndex: 0 }, store);
    expect(readingPlace(USER_A, BOOK, store)).toEqual({ chapterIndex: 1, paragraphIndex: 1 });
    expect(readingPlace(USER_B, BOOK, store)).toEqual({ chapterIndex: 0, paragraphIndex: 0 });
  });

  it('treats a model failure as a finished answer and a transport error as an outage', () => {
    expect(isServiceOutage(new TypeError('Failed to fetch'))).toBe(true);
    expect(isServiceOutage({ status: 502, code: 'HTTP_502' })).toBe(true);
    expect(isServiceOutage({ status: 502, code: 'CHARACTER_MODEL_FAILED' })).toBe(false);
    expect(isServiceOutage({ status: 409, code: 'CHARACTER_MODEL_MISSING' })).toBe(false);
    expect(isServiceOutage({ status: 400, code: 'CHARACTER_NOTHING_READ' })).toBe(false);
  });
});
