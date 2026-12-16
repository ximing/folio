import { assembleTxtWithChapters, type BookTocResult, type DownloadedChapter } from '@folio/source-engine';
import { describe, expect, it } from 'vitest';
import { assertNoLostChapters, matchesCheckpoint } from './incremental-sync.js';
import { testSources } from '../testkit/sources.js';

const source = testSources.find(rule => rule.id === 'beta')!;
const meta = {
  title: '测试', author: '作者', description: '', category: null, rawCategory: null,
  serialStatus: 'ongoing' as const, coverUrl: null,
};

describe('Incremental TOC comparisons', () => {
  it('limits prefix matching to unique 18-character entries in beta', () => {
    const prefix = '第1章' + '甲'.repeat(15);
    const full = { title: prefix + '乙', url: 'https://example.com/1' };
    const toc = (titles: string[]): BookTocResult => ({
      ...meta, tocUrl: 'https://example.com/', chapters: titles.map((title, i) => ({
        title, url: 'https://example.com/' + (i + 1),
      })),
    });
    expect(matchesCheckpoint(full, toc([prefix]), 0, source)).toBe(true);
    expect(matchesCheckpoint(full, toc([prefix, prefix]), 0, source)).toBe(false);
    expect(matchesCheckpoint(full, toc([prefix.slice(1)]), 0, source)).toBe(false);
    expect(matchesCheckpoint(full, toc([prefix.slice(0, 17)]), 0, source)).toBe(false);
    expect(matchesCheckpoint(full, toc([prefix]), 0, { ...source, toc: { ...source.toc, titlePrefixLength: undefined } })).toBe(false);
    expect(matchesCheckpoint(full, toc(['第１章 ' + '甲'.repeat(15)]), 0, source)).toBe(true);
  });

  it('rejects replacing a known chapter with a different recovered chapter', () => {
    const chapters = ['第一章', '第二章', '第三章'].map((title, index): DownloadedChapter => ({
      title, index, status: 'fetched', content: '这是正文', url: 'https://example.com/' + index,
    }));
    const before = assembleTxtWithChapters(meta.title, meta.author, [chapters[0]!, chapters[2]!]);
    const after = assembleTxtWithChapters(meta.title, meta.author, chapters.slice(0, 2));
    expect(() => assertNoLostChapters(before.chapters, source, {
      ...meta, totalChapters: 3, fetchedChapters: 2, failedChapters: 1,
      chapters: chapters.slice(0, 2), txtContent: after.txtContent, assembledChapters: after.chapters,
    })).toThrow('保留已有版本');
  });
});
