import {
  acknowledgeReadingQueue,
  calendarCells,
  cachedGraphMatches,
  chunkReadText,
  formatActiveDuration,
  mergeReadingQueue,
  nextLocalMidnight,
  panelStatus,
  projectCharacters,
  splitReadingSpan,
  zonedParts,
  zonedTimeToUtc,
  type RawCharacterMention,
  type RawCharacterRelation,
  type ReadingSessionInput,
} from '@folio/dto';
import { describe, expect, it } from 'vitest';
import { ReadingTracker, type ReadingClock } from '../src/reading-activity.js';

const bookId = '11111111-1111-4111-8111-111111111111';

function clock(start: number, zone = 'Asia/Shanghai') {
  let now = start;
  let timeZone = zone;
  let sequence = 0;
  const timer: ReadingClock & {
    advance(ms: number): void;
    setZone(next: string): void;
  } = {
    now: () => now,
    timeZone: () => timeZone,
    newId: () => {
      sequence += 1;
      return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
    },
    advance(ms: number) {
      now += ms;
    },
    setZone(next: string) {
      timeZone = next;
    },
  };
  return timer;
}

function session(over: Partial<ReadingSessionInput> = {}): ReadingSessionInput {
  return {
    clientEventId: '22222222-2222-4222-8222-222222222222',
    bookId,
    startedAt: '2026-12-18T15:50:00.000Z',
    endedAt: '2026-12-18T16:10:00.000Z',
    timeZone: 'Asia/Shanghai',
    activeSeconds: 1200,
    chapterIndex: 3,
    paragraphIndex: 4,
    ...over,
  };
}

describe('reading time zones and spans', () => {
  it('converts wall-clock midnights and moves an exact midnight forward one day', () => {
    expect(zonedTimeToUtc(2026, 12, 19, 0, 0, 0, 'Asia/Shanghai')).toBe(Date.parse('2026-12-18T16:00:00.000Z'));
    expect(zonedTimeToUtc(2026, 1, 15, 0, 0, 0, 'America/New_York')).toBe(Date.parse('2026-01-15T05:00:00.000Z'));
    expect(zonedTimeToUtc(2026, 7, 15, 0, 0, 0, 'America/New_York')).toBe(Date.parse('2026-07-15T04:00:00.000Z'));
    const before = Date.parse('2026-12-18T15:59:30.000Z');
    const midnight = nextLocalMidnight(before, 'Asia/Shanghai');
    expect(midnight).toBe(Date.parse('2026-12-18T16:00:00.000Z'));
    expect(zonedParts(midnight, 'Asia/Shanghai')).toMatchObject({
      year: 2026, month: 12, day: 19, hour: 0, minute: 0, second: 0, date: '2026-12-19',
    });
    expect(nextLocalMidnight(midnight, 'Asia/Shanghai')).toBe(Date.parse('2026-12-19T16:00:00.000Z'));
  });

  it('splits at the reader local midnight, caps active time, and keeps stable dedup keys', () => {
    expect(splitReadingSpan(session({ timeZone: 'Not/AZone' }))).toEqual([]);
    expect(splitReadingSpan(session({ endedAt: '2026-12-18T15:50:00.000Z' }))).toEqual([]);
    expect(splitReadingSpan(session({
      startedAt: '2026-12-18T00:00:00.000Z',
      endedAt: '2026-12-18T04:00:01.000Z',
    }))).toEqual([]);

    const capped = splitReadingSpan(session({
      startedAt: '2026-12-18T15:00:00.000Z',
      endedAt: '2026-12-18T15:00:10.000Z',
      activeSeconds: 3600,
    }));
    expect(capped).toHaveLength(1);
    expect(capped[0]).toMatchObject({ dedupKey: session().clientEventId, activeSeconds: 10, localDate: '2026-12-18' });

    const pieces = splitReadingSpan(session());
    expect(pieces.map((piece) => piece.localDate)).toEqual(['2026-12-18', '2026-12-19']);
    expect(pieces.map((piece) => piece.dedupKey)).toEqual([
      `${session().clientEventId}#2026-12-18`,
      `${session().clientEventId}#2026-12-19`,
    ]);
    expect(pieces.reduce((sum, piece) => sum + piece.activeSeconds, 0)).toBe(1200);
    expect(pieces[0]?.activeSeconds).toBe(600);
    expect(pieces[1]?.paragraphIndex).toBe(4);
  });
});

describe('reading calendar, queue, and panel', () => {
  it('builds a Sunday-first month and leaves unread days at zero', () => {
    const year = 2026;
    const month = 12;
    const blanks = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const cells = calendarCells(year, month, [{ date: '2026-12-18', activeSeconds: 90 }]);
    expect(cells.slice(0, blanks).every((cell) => cell === null)).toBe(true);
    const day = cells.find((cell) => cell?.day === 18);
    expect(day).toMatchObject({ date: '2026-12-18', activeSeconds: 90 });
    expect(cells.find((cell) => cell?.day === 1)).toMatchObject({ activeSeconds: 0 });
    expect(formatActiveDuration(3660)).toBe('1 小时 1 分钟');
    expect(formatActiveDuration(45)).toBe('45 秒');
  });

  it('keeps retryable events and describes offline panels', () => {
    const merged = mergeReadingQueue(
      [{ clientEventId: 'a', n: 1 }, { clientEventId: 'b', n: 1 }],
      [{ clientEventId: 'a', n: 2 }, { clientEventId: 'c', n: 3 }],
    );
    expect(merged).toEqual([
      { clientEventId: 'a', n: 2 },
      { clientEventId: 'b', n: 1 },
      { clientEventId: 'c', n: 3 },
    ]);
    expect(acknowledgeReadingQueue(merged, { acceptedIds: ['a'], rejectedIds: ['b'] })).toEqual([
      { clientEventId: 'c', n: 3 },
    ]);
    expect(panelStatus({ loading: true, error: false, offline: false, hasCache: false }).status).toBe('loading');
    expect(panelStatus({ loading: false, error: true, offline: true, hasCache: false }).status).toBe('offline');
    expect(panelStatus({ loading: false, error: true, offline: false, hasCache: true })).toEqual({
      status: 'ready', stale: true,
    });
  });
});

describe('ReadingTracker', () => {
  it('counts foreground time, drops background time, and does not finish a slice twice', () => {
    const timer = clock(1_700_000_000_000);
    const tracker = new ReadingTracker(timer);
    tracker.setForeground(true);
    tracker.note(bookId, 0, 0);
    timer.advance(10_000);
    tracker.setForeground(false);
    timer.advance(30_000);
    tracker.tick();
    tracker.setForeground(true);
    tracker.note(bookId, 0, 1);
    timer.advance(5_000);
    const sessions = tracker.take(true);
    expect(sessions.map((item) => item.activeSeconds)).toEqual([10, 5]);
    expect(tracker.take(true)).toEqual([]);
  });

  it('stops at the idle gap and ignores sub-second slices', () => {
    const timer = clock(1_700_000_000_000);
    const tracker = new ReadingTracker(timer);
    tracker.setForeground(true);
    tracker.note(bookId, 0, 0);
    timer.advance(400);
    expect(tracker.take(true)).toEqual([]);
    tracker.note(bookId, 0, 0);
    timer.advance(50_000);
    tracker.tick();
    timer.advance(30_000);
    tracker.tick();
    expect(tracker.take(true).map((item) => item.activeSeconds)).toEqual([45]);
  });

  it('does not split paragraphs, and does split chapters, zones, midnights, and 60 second slices', () => {
    const timer = clock(Date.parse('2026-12-18T15:59:30.000Z'));
    const tracker = new ReadingTracker(timer);
    tracker.setForeground(true);
    tracker.note(bookId, 0, 0);
    timer.advance(90_000);
    const crossed = tracker.take(false);
    expect(crossed.map((item) => item.activeSeconds)).toEqual([30, 15]);
    expect(crossed[0]?.clientEventId).not.toBe(crossed[1]?.clientEventId);
    expect(zonedParts(Date.parse(crossed[0]!.startedAt), 'Asia/Shanghai').date).toBe('2026-12-18');
    expect(zonedParts(Date.parse(crossed[1]!.startedAt), 'Asia/Shanghai').date).toBe('2026-12-19');

    const again = clock(1_700_000_000_000);
    const paragraphs = new ReadingTracker(again);
    paragraphs.setForeground(true);
    paragraphs.note(bookId, 0, 0);
    again.advance(2_000);
    paragraphs.note(bookId, 0, 4);
    again.advance(2_000);
    paragraphs.note(bookId, 1, 0);
    again.advance(2_000);
    again.setZone('UTC');
    paragraphs.note(bookId, 1, 1);
    again.advance(2_000);
    const moved = paragraphs.take(true);
    expect(moved.map((item) => [item.chapterIndex, item.activeSeconds, item.timeZone])).toEqual([
      [0, 4, 'Asia/Shanghai'],
      [1, 2, 'Asia/Shanghai'],
      [1, 2, 'UTC'],
    ]);
    expect(moved[0]?.paragraphIndex).toBe(4);

    const sliced = new ReadingTracker(again);
    sliced.setForeground(true);
    sliced.note(bookId, 2, 0);
    again.advance(40_000);
    sliced.note(bookId, 2, 1);
    again.advance(40_000);
    sliced.note(bookId, 2, 1);
    const slices = sliced.take(true);
    expect(slices[0]?.activeSeconds).toBe(60);
    expect(slices.reduce((sum, item) => sum + item.activeSeconds, 0)).toBe(80);
    expect(new Set(slices.map((item) => item.clientEventId)).size).toBe(slices.length);
  });

  it('does not record activity while the reader is in the background', () => {
    const timer = clock(1_700_000_000_000);
    const tracker = new ReadingTracker(timer);
    tracker.note(bookId, 0, 0);
    timer.advance(10_000);
    expect(tracker.take(true)).toEqual([]);
  });
});

describe('character projection', () => {
  const mentions: RawCharacterMention[] = [
    {
      chapterIndex: 0, paragraphIndex: 0, name: '林夏', aliases: ['阿宁'], summary: '早', excerpts: [
        { paragraphIndex: 0, text: '林夏走进雨里。' },
      ],
    },
    {
      chapterIndex: 0, paragraphIndex: 1, name: '周晚', aliases: [], summary: '同路', excerpts: [
        { paragraphIndex: 1, text: '周晚撑着伞。' },
      ],
    },
    {
      chapterIndex: 1, paragraphIndex: 0, name: '陈锋', aliases: [], summary: '后文', excerpts: [
        { paragraphIndex: 0, text: '陈锋说出了真名。' },
      ],
    },
  ];
  const relations: RawCharacterRelation[] = [
    {
      chapterIndex: 0, paragraphIndex: 1, fromName: '林夏', toName: '阿宁', label: '同一人',
      description: '', excerpt: '',
    },
    {
      chapterIndex: 0, paragraphIndex: 1, fromName: '林夏', toName: '周晚', label: '朋友',
      description: '同伞', excerpt: '伞',
    },
    {
      chapterIndex: 1, paragraphIndex: 0, fromName: '陈锋', toName: '林夏', label: '对手',
      description: '后文', excerpt: '后文',
    },
  ];

  it('hides later chapters and merges identity labels without drawing them', () => {
    const early = projectCharacters(mentions, relations, { chapterIndex: 0, paragraphIndex: 1 });
    expect(early.characters.map((character) => character.name)).toEqual(['林夏', '周晚']);
    expect(early.characters[0]?.aliases).toContain('阿宁');
    expect(early.relations.map((relation) => relation.label)).toEqual(['朋友']);
    expect(JSON.stringify(early)).not.toContain('陈锋');
    expect(cachedGraphMatches({ cacheKey: 'book:0:1:part' }, 'book:1:0:part')).toBeNull();
    expect(cachedGraphMatches({ cacheKey: 'book:0:1:part' }, 'book:0:1:part')?.cacheKey).toBe('book:0:1:part');
  });

  it('omits unread chapters and paragraphs past the ceiling', () => {
    const chunks = chunkReadText([
      { chapterIndex: 0, paragraphs: ['甲', '乙', '丙'] },
      { chapterIndex: 1, paragraphs: ['后文章节'] },
    ], { chapterIndex: 0, paragraphIndex: 1 });
    expect(chunks.every((chunk) => chunk.chapterIndex === 0)).toBe(true);
    expect(chunks.at(-1)?.paragraphEnd).toBeLessThanOrEqual(1);
    expect(JSON.stringify(chunks)).not.toContain('后文章节');
    expect(JSON.stringify(chunks)).not.toContain('丙');
  });
});
