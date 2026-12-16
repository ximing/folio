import { describe, expect, it } from 'vitest';
import { getPageAnchor, anchorPageIndex, paginateChapter } from '../../../src/features/reader/paginator.js';
import { readingParagraphs } from '../../../src/features/reader/reading-paragraphs.js';
import { visibleWindow, restoreOffset } from '../../../src/features/reader/visible-window.js';

const layout = {
  content: '', chapterTitle: '午夜', viewportWidth: 320, viewportHeight: 390,
  fontSize: 18, lineHeight: 1.6, paragraphSpacing: 10, horizontalPadding: 24,
};

describe('translation viewport', () => {
  it('keeps the current passage at the top as translations arrive above and below it', () => {
    const source = Array.from({ length: 50 }, (_, i) => '第' + i + '段。'.repeat(10));
    const sourceLengths = source.map(line => line.length);
    const anchor = { paragraphIndex: 21, paragraphOffset: 0 };
    for (const mode of ['original', 'bilingual', 'translated'] as const) {
      const lines = source.map((_, i) => i < 37 ? 'The light came on. '.repeat(4) : null);
      const pages = paginateChapter({ ...layout, anchor, sourceLengths, paragraphs: readingParagraphs(source, lines, mode) });
      expect(getPageAnchor(pages[anchorPageIndex(pages, anchor)])).toMatchObject(anchor);
    }
  });

  it('can swipe both ways past a title-only screen and a very long translation of one character', () => {
    const pages = paginateChapter({
      ...layout, viewportHeight: 144, sourceLengths: [1], paragraphs: [{ text: '你', parallel: 'Hello. '.repeat(200) }],
    });
    expect(pages[0]?.paragraphs).toHaveLength(0);
    expect(pages.length).toBeGreaterThan(10);
    for (const page of pages) {
      const anchor = getPageAnchor(page)!;
      expect(anchorPageIndex(pages, anchor)).toBe(page.pageIndex);
    }
  });

  it('locates the visible paragraph interval from measured layout and restores source offsets', () => {
    const frames = [
      { y: 40, height: 120 }, { y: 160, height: 300, textHeight: 100 },
      { y: 460, height: 100 }, { y: 560, height: 160 },
    ];
    const lengths = [10, 80, 24, 40];
    const anchor = { paragraphIndex: 1, paragraphOffset: 40 };
    expect(visibleWindow(frames, lengths, 210, 350)).toEqual({ ...anchor, last: 2 });
    expect(visibleWindow(frames, lengths, 360, 201)).toEqual({ ...anchor, last: 3 });
    expect(restoreOffset(anchor, frames, lengths, 500, 0.01)).toBe(210);
    expect(restoreOffset(undefined, frames, lengths, 500, 0.5)).toBe(250);
    expect(restoreOffset({ ...anchor, paragraphIndex: 3 }, frames, lengths, 500, 0)).toBe(500);
  });
});
