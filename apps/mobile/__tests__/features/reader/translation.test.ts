import { describe, expect, it } from 'vitest';
import { paginateChapter, reflowPageIndex, splitParagraphs } from '../../../src/features/reader/paginator.js';
import { readingParagraphs, type ReadingParagraph } from '../../../src/features/reader/reading-paragraphs.js';

function paginate(paragraphs: ReadingParagraph[]) {
  return paginateChapter({
    content: '', chapterTitle: '午夜', paragraphs, viewportWidth: 320, viewportHeight: 360,
    fontSize: 18, lineHeight: 1.6, paragraphSpacing: 10, horizontalPadding: 24, indentFirstLine: false,
  });
}

describe('reader translation', () => {
  const source = splitParagraphs('午 夜\r\n\r雨停了。\n\n灯亮了。', '午夜');
  const targets = ['The rain stopped.', 'The light came on.'];

  it('keeps each translation next to its source without including the chapter title', () => {
    expect(readingParagraphs(source, targets, 'bilingual')).toEqual([
      { text: '雨停了。', parallel: targets[0] },
      { text: '灯亮了。', parallel: targets[1] },
    ]);
  });

  it('falls back by paragraph when waiting or offline, and can return to the exact source', () => {
    expect(readingParagraphs(source, targets.slice(0, 1), 'translated')).toEqual([
      { text: targets[0] }, { text: source[1] },
    ]);
    expect(readingParagraphs(source, targets, 'original')).toEqual(source.map(text => ({ text })));
    expect(readingParagraphs(source, [], 'bilingual')).toEqual(source.map(text => ({ text })));
    expect(readingParagraphs(source, targets, 'translated')).toEqual(targets.map(text => ({ text })));
  });

  it('does not lose text in long bilingual passages and preserves the paragraph index for search', () => {
    const long = 'The rain stopped. '.repeat(100);
    const pages = paginate(readingParagraphs(source, [long, targets[1]!], 'bilingual'));
    const blocks = pages.flatMap(page => page.paragraphs);
    expect(blocks.map(block => block.text).join('')).toEqual(source[0] + long + source[1] + targets[1]);
    expect(blocks.filter(block => block.parallel && block.paragraphIndex === 0)
      .map(block => block.text).join('')).toEqual(long);
    expect(blocks.filter(block => !block.parallel).map(block => block.paragraphIndex)).toEqual([0, 1]);
    for (const page of pages) {
      expect(reflowPageIndex(pages, page.pageIndex, pages)).toEqual(page.pageIndex);
    }
  });

  it('follows a visible source paragraph when earlier translations change the page count', () => {
    const original = Array.from({ length: 60 }, (_, index) => '第' + index + '段');
    const before = paginate(readingParagraphs(original, [], 'original'));
    const after = paginate(readingParagraphs(original, targets, 'bilingual'));
    const anchor = before[3]!.paragraphs[0]!.paragraphIndex;
    const next = reflowPageIndex(before, 3, after);
    expect(after[next]!.paragraphs.some(block => block.paragraphIndex === anchor)).toBe(true);
  });
});
