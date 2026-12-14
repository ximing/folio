import { describe, expect, it, vi } from 'vitest';
import {
  SourceUnavailableError, type BookTocResult, type DownloadBookOptions, type SourceRule,
} from '@folio/source-engine';
import type { BookRow, SyncJobChapterFailureRow } from '../db/schema.js';
import { fetchRepairs, matchRepairs, originalTitles } from './repair-fetch.js';
import { loadAvailableSources } from './sources.service.js';

const rules = loadAvailableSources();
const primary = rules.find(s => s.id === 'bqg-info')!;
const alternate = rules.find(s => s.id === 'biquge365')!;
const names = ['第1章 到来', '第2章 初见', '第3章 登山', '第4章 下山'];
function toc(rule: SourceRule, titles = names): BookTocResult {
  return {
    title: '测试书', author: '甲作者', description: '', serialStatus: 'ongoing',
    category: null, rawCategory: null, coverUrl: null, tocUrl: rule.homepage,
    chapters: titles.map((title, i) => ({ title, url: new URL('/book/1/' + i, rule.homepage).href })),
  };
}
function gap(i: number, permanent = false) {
  return {
    id: i + 1, chapterTitle: names[i]!, chapterIndex: i, chapterUrl: toc(primary).chapters[i]?.url,
    updatedAt: new Date(0), isPermanent: permanent,
  } as SyncJobChapterFailureRow;
}
function setup() {
  const book = {
    title: '测试书', author: '甲作者', sourceId: primary.id, sourceUrl: primary.homepage,
    chapterCount: 2, missingChapterCount: 2,
  } as BookRow;
  const input = {
    book, chapters: [0, 3].map((i, chapterIndex) => ({
      title: names[i]!, chapterIndex, wordCount: 3, byteOffset: i * 100, byteLength: 42,
    })),
    failures: [gap(1), gap(2, true)], signal: new AbortController().signal,
  };
  const deps = {
    loadAvailableSources: () => [primary, alternate],
    fetchBookToc: vi.fn(async (rule: SourceRule) => toc(rule)),
    linkedCandidates: vi.fn(async () => [{ sourceId: alternate.id, sourceUrl: alternate.homepage }]),
    downloadBook: vi.fn(async (_s: SourceRule, _url: string, opts?: DownloadBookOptions) => {
      for (const [index, ch] of opts!.prefetchedToc!.chapters.entries()) {
        await opts!.onChapterResult?.({ ...ch, index, content: '正文', status: 'fetched' });
      }
      return {} as never;
    }),
    searchSources: vi.fn(async () => ({ keyword: book.title, errors: [], results: [{
      title: book.title, author: book.author, sourceId: alternate.id, sourceName: alternate.name,
      url: alternate.homepage,
    }] })),
    rotate: vi.fn(async () => {}),
  };
  return { input, deps };
}

describe('repair chapter selection', () => {
  it('only fetches gaps, sends permanent holes to another source and restores absolute indices', async () => {
    const { input, deps } = setup();
    const result = await fetchRepairs(input, deps);
    expect(deps.downloadBook.mock.calls.map(([s,,o]) =>
      [s.id, ...o!.prefetchedToc!.chapters.map(c => c.title)])).toEqual([
      [primary.id, names[1]], [alternate.id, names[2]],
    ]);
    expect([...result.keys()]).toEqual([1, 2]);
    expect(deps.searchSources).not.toHaveBeenCalled();
    expect(deps.rotate).toHaveBeenCalledOnce();
  });

  it('finds a matching book after the original source fails, even with a preface offset', async () => {
    const { input, deps } = setup();
    deps.linkedCandidates.mockResolvedValue([]);
    deps.fetchBookToc.mockRejectedValueOnce(new SourceUnavailableError('unavailable'))
      .mockResolvedValueOnce(toc(alternate, ['序言', ...names]));
    expect((await fetchRepairs(input, deps)).size).toBe(2);
    expect(deps.searchSources).toHaveBeenCalledOnce();
  });

  it('rejects an author mismatch even if the linked source has the same title', async () => {
    const { input, deps } = setup();
    deps.fetchBookToc.mockResolvedValueOnce(toc(primary))
      .mockResolvedValueOnce({ ...toc(alternate), author: '另一位' });
    expect([...(await fetchRepairs(input, deps)).keys()]).toEqual([1]);
  });

  it('rejects untrusted URLs, ambiguous matches, changed neighbours and incorrect chapter numbers', () => {
    const { input } = setup();
    const titles = originalTitles(input.chapters, input.failures);
    const match = (candidate: BookTocResult) => matchRepairs(titles, [gap(1)], candidate, alternate, false);
    expect(match(toc(alternate, [...names, names[1]!]))).toEqual([]);
    expect(match(toc(alternate, ['序章', ...names.slice(1)]))).toEqual([]);
    expect(match(toc(alternate, [names[0]!, '第5章 初见', ...names.slice(2)]))).toEqual([]);
    const bad = toc(alternate);
    bad.chapters[1]!.url = 'https://unrelated.invalid/';
    expect(match(bad)).toEqual([]);
    expect(() => originalTitles(input.chapters, [gap(1), gap(1)])).toThrow();
  });

  it('drops wrong fetched headings and propagates cancellation without rotating failures', async () => {
    const { input, deps } = setup();
    deps.downloadBook.mockImplementation(async (_s, _url, opts) => {
      await opts!.onChapterResult?.({ ...opts!.prefetchedToc!.chapters[0]!, title: '错误章节',
        index: 0, content: '正文', status: 'fetched' });
      return {} as never;
    });
    expect((await fetchRepairs(input, deps)).size).toBe(0);
    deps.rotate.mockClear();
    await expect(fetchRepairs({ ...input, signal: AbortSignal.abort() }, deps)).rejects.toThrow();
    expect(deps.rotate).not.toHaveBeenCalled();
  });

  it('rotates a bounded batch, placing previously checked gaps last', async () => {
    const { input, deps } = setup();
    input.failures = Array.from({ length: 32 }, (_, i) =>
      ({ ...gap(1, true), id: i, chapterIndex: i + 1, chapterTitle: '第' + (i + 2) + '章' }));
    input.failures[0]!.updatedAt = new Date();
    input.book.missingChapterCount = 32;
    await fetchRepairs(input, deps);
    expect(deps.rotate).toHaveBeenCalledWith(input.book, input.failures.slice(1, 31));
  });
});
