import { characterCacheKey, formatActiveDuration, type CharacterGraph, type ReadingSummary } from '@folio/dto';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { CharacterGraphView, boundaryCopy } from '../../components/CharacterGraphView.js';
import { ReadingStatsView, type ReadingStatsModel } from '../../pages/ReadingStatsPage.js';

const BOOK = '22222222-2222-4222-8222-222222222222';

function model(patch: Partial<ReadingStatsModel> = {}): ReadingStatsModel {
  const summary: ReadingSummary = {
    timeZone: 'Asia/Shanghai',
    today: '2026-12-18',
    totalActiveSeconds: 0,
    readingDays: 0,
    bookCount: 0,
    todayActiveSeconds: 0,
    monthActiveSeconds: 0,
    yearActiveSeconds: 0,
    year: 2026,
    month: 12,
  };
  return {
    zone: 'Asia/Shanghai',
    loading: false,
    offline: false,
    stale: false,
    error: null,
    summary,
    calendar: { year: 2026, month: 12, timeZone: 'Asia/Shanghai', days: [] },
    yearReport: {
      year: 2026,
      timeZone: 'Asia/Shanghai',
      totalActiveSeconds: 0,
      readingDays: 0,
      bookCount: 0,
      months: Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        activeSeconds: 0,
        readingDays: 0,
        bookCount: 0,
      })),
      books: [],
    },
    day: null,
    dayLoading: false,
    selectedDate: null,
    pending: { activeSeconds: 0, sessionCount: 0, days: [] },
    sessions: [],
    titles: {},
    year: 2026,
    month: 12,
    ...patch,
  };
}

describe('reading and character screens', () => {
  it('shows an empty history, a real day, and unsynced slices without filling the calendar', () => {
    const empty = renderToStaticMarkup(
      <MemoryRouter>
        <ReadingStatsView model={model()} onMonth={() => {}} onYear={() => {}} onSelectDate={() => {}} onRetry={() => {}} />
      </MemoryRouter>,
    );
    expect(empty).toContain('还没有阅读记录');
    expect(empty).toContain('不会被补上');
    expect(empty).not.toContain('第 1 章');

    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ReadingStatsView
          model={model({
            summary: {
              ...model().summary!,
              totalActiveSeconds: 1200,
              readingDays: 1,
              bookCount: 1,
              todayActiveSeconds: 1200,
            },
            calendar: {
              year: 2026,
              month: 12,
              timeZone: 'Asia/Shanghai',
              days: [{ date: '2026-12-18', activeSeconds: 1200, bookCount: 1 }],
            },
            selectedDate: '2026-12-18',
            day: {
              date: '2026-12-18',
              timeZone: 'Asia/Shanghai',
              activeSeconds: 1200,
              books: [{ bookId: BOOK, title: '江灯', author: '测试', activeSeconds: 1200, sessions: 1 }],
            },
            pending: { activeSeconds: 90, sessionCount: 1, days: [{ date: '2026-12-18', activeSeconds: 90 }] },
            sessions: [{
              clientEventId: '33333333-3333-4333-8333-000000000099',
              bookId: BOOK,
              startedAt: '2026-12-18T02:00:00.000Z',
              endedAt: '2026-12-18T02:01:30.000Z',
              timeZone: 'Asia/Shanghai',
              activeSeconds: 90,
              chapterIndex: 2,
            }],
            titles: { [BOOK]: '江灯' },
          })}
          onMonth={() => {}}
          onYear={() => {}}
          onSelectDate={() => {}}
          onRetry={() => {}}
        />
      </MemoryRouter>,
    );
    expect(html).toContain('江灯');
    expect(html).toContain(formatActiveDuration(1200));
    expect(html).toContain('尚未同步');
    expect(html).toContain('第 3 章');
    expect(html).toContain('这一年还没有阅读记录');
  });

  it('renders only the characters supplied for the current boundary', () => {
    const view = { chapterIndex: 1, paragraphIndex: 2, fullChapter: false, chapterTitle: '江边' };
    const data: CharacterGraph = {
      bookId: BOOK,
      title: '江灯',
      cacheKey: characterCacheKey(BOOK, view),
      modelConfigured: true,
      blocked: null,
      atProgress: false,
      progress: { chapterIndex: 4, paragraphIndex: 1 },
      view,
      chapters: [{ index: 1, title: '江边' }],
      characters: [{
        id: '林晚',
        name: '林晚',
        aliases: ['晚娘'],
        firstChapterIndex: 1,
        firstParagraphIndex: 0,
        summaries: [{ chapterIndex: 1, paragraphIndex: 1, text: '抄书人。' }],
        excerpts: [{ chapterIndex: 1, paragraphIndex: 1, text: '林晚把灯芯拨亮。' }],
      }],
      relations: [],
      coveredChunks: 1,
      remainingChunks: 0,
      generatedChunks: 0,
    };
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CharacterGraphView graph={data} />
      </MemoryRouter>,
    );
    expect(boundaryCopy(data)).toContain('江边');
    expect(boundaryCopy(data)).toContain('藏起');
    expect(html).toContain('林晚');
    expect(html).toContain('晚娘');
    expect(html).toContain('?p=1');
    expect(html).not.toContain('皇帝');
  });
});
