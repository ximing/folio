import { describe, expect, it } from 'vitest';
import {
  getChapterTitleMetrics,
  measureCharWidth,
  PAGE_FOOTER_HEIGHT,
  PAGE_HEADER_HEIGHT,
  PAGE_VERTICAL_PADDING,
  pageIndexToScrollRatio,
  paginateChapter,
  scrollRatioToPageIndex,
  splitHighlightSegments,
  splitParagraphs,
  wrapTextToLines,
} from '../../../src/features/reader/paginator.js';

describe('paginator', () => {
  describe('splitParagraphs', () => {
    it('splits CRLF/LF paragraphs, trims whitespace, and ignores blank lines', () => {
      expect(splitParagraphs('')).toEqual([]);
      expect(splitParagraphs('   \n\r\n  ')).toEqual([]);
      expect(splitParagraphs('  第一段  \r\n\r\n第二段\n\n\n  第三段\t')).toEqual([
        '第一段',
        '第二段',
        '第三段',
      ]);
    });

    it('strips duplicated leading chapter title line when matching chapterTitle', () => {
      expect(
        splitParagraphs('第1章 青岚剑影\n\n夜色深沉。\n\n第二段。', '第1章 青岚剑影'),
      ).toEqual(['夜色深沉。', '第二段。']);
      expect(
        splitParagraphs('夜色深沉。\n\n第二段。', '第1章 青岚剑影'),
      ).toEqual(['夜色深沉。', '第二段。']);
    });
  });

  describe('character width and wrapping', () => {
    it('keeps English word targets intact across line breaks where they fit', () => {
      for (const word of ['beautiful', 'well-known', 'wouldn’t']) {
        const text = 'It ' + word + ' is';
        const lines = wrapTextToLines(text, 115, 18);
        expect(lines.join('')).toBe(text);
        expect(lines.some(line => line.includes(word))).toBe(true);
      }
    });

    it('weights CJK/fullwidth at 1.0*fontSize and ASCII at 0.55*fontSize', () => {
      const fontSize = 20;
      expect(measureCharWidth('中', fontSize)).toBe(20);
      expect(measureCharWidth('。', fontSize)).toBe(20);
      expect(measureCharWidth('\u3000', fontSize)).toBe(20);
      expect(measureCharWidth('A', fontSize)).toBeCloseTo(11);
      expect(measureCharWidth('9', fontSize)).toBeCloseTo(11);
      expect(measureCharWidth(',', fontSize)).toBeCloseTo(11);
    });

    it('wraps mixed CJK and English lines without exceeding maxWidth', () => {
      const fontSize = 20;
      const maxWidth = 100; // fits 5 CJK chars or 9 ASCII chars
      const lines = wrapTextToLines('春风吹过Hello World山谷2026', maxWidth, fontSize);
      expect(lines.length).toBeGreaterThan(2);
      for (const line of lines) {
        const width = Array.from(line).reduce(
          (acc, ch) => acc + measureCharWidth(ch, fontSize),
          0,
        );
        expect(width).toBeLessThanOrEqual(maxWidth + 0.001);
      }
      expect(lines.join('')).toBe('春风吹过Hello World山谷2026');
    });
  });

  describe('paginateChapter', () => {
    it('shows chapter title only on first page and produces 1 page for empty content', () => {
      const pages = paginateChapter({
        chapterTitle: '第一章 序幕',
        content: '   \n\n ',
        viewportWidth: 360,
        viewportHeight: 640,
        fontSize: 18,
        lineHeight: 1.8,
        paragraphSpacing: 14,
        horizontalPadding: 20,
      });

      expect(pages).toHaveLength(1);
      expect(pages[0]?.isFirstPage).toBe(true);
      expect(pages[0]?.title).toBe('第一章 序幕');
      expect(pages[0]?.paragraphs).toEqual([]);
      expect(pages[0]?.totalPages).toBe(1);
    });

    it('paginates long chapters without losing text, indents only paragraph starts, and respects conservative height budget', () => {
      const para1 = '山雨欲来风满楼，'.repeat(30);
      const para2 = 'Mixed English words 12345 与中文混排测试内容，验证折行与分页边界。'.repeat(18);
      const para3 = '夜深人静，孤灯一盏。'.repeat(25);

      const input = {
        chapterTitle: '第十二章 风起青萍之末',
        content: `${para1}\n\n${para2}\n${para3}`,
        viewportWidth: 360,
        viewportHeight: 620,
        fontSize: 18,
        lineHeight: 1.8,
        paragraphSpacing: 14,
        horizontalPadding: 20,
        indentFirstLine: true,
      };

      const pages = paginateChapter(input);
      expect(pages.length).toBeGreaterThan(2);

      // Page 1 has title, later pages do not
      expect(pages[0]?.isFirstPage).toBe(true);
      expect(pages[0]?.title).toBe(input.chapterTitle);
      for (let i = 1; i < pages.length; i += 1) {
        expect(pages[i]?.isFirstPage).toBe(false);
        expect(pages[i]?.title).toBeUndefined();
      }

      // Verify metadata consistency and conservative vertical budget (never clips)
      const lineHeightPx = Math.round(input.fontSize * input.lineHeight);
      const maxBudget =
        input.viewportHeight -
        PAGE_HEADER_HEIGHT -
        PAGE_FOOTER_HEIGHT -
        PAGE_VERTICAL_PADDING * 2 -
        lineHeightPx;
      const titleMetrics = getChapterTitleMetrics(input.fontSize, input.paragraphSpacing);

      const rebuiltByPara = new Map<number, string>();
      for (let i = 0; i < pages.length; i += 1) {
        const page = pages[i]!;
        expect(page.pageIndex).toBe(i);
        expect(page.totalPages).toBe(pages.length);

        let pageHeight = 0;
        if (page.isFirstPage && page.title) {
          const titleLines = wrapTextToLines(
            page.title,
            input.viewportWidth - input.horizontalPadding * 2,
            titleMetrics.fontSize,
          );
          pageHeight += titleLines.length * titleMetrics.lineHeight + titleMetrics.marginBottom;
        }
        page.paragraphs.forEach((block, idx) => {
          if (idx > 0) pageHeight += input.paragraphSpacing;
          pageHeight += block.lines.length * lineHeightPx;

          if (block.isParagraphStart) {
            expect(block.text.startsWith('\u3000\u3000')).toBe(true);
          } else {
            expect(block.text.startsWith('\u3000\u3000')).toBe(false);
          }

          rebuiltByPara.set(
            block.paragraphIndex,
            (rebuiltByPara.get(block.paragraphIndex) ?? '') + block.text,
          );
        });

        expect(pageHeight).toBeLessThanOrEqual(maxBudget);
      }

      // Every character of every paragraph is preserved verbatim
      expect(rebuiltByPara.get(0)).toBe(`\u3000\u3000${para1}`);
      expect(rebuiltByPara.get(1)).toBe(`\u3000\u3000${para2}`);
      expect(rebuiltByPara.get(2)).toBe(`\u3000\u3000${para3}`);
    });

    it('omits first-line indentation when indentFirstLine is false', () => {
      const pages = paginateChapter({
        chapterTitle: '无缩进',
        content: '第一段正文内容',
        viewportWidth: 360,
        viewportHeight: 600,
        fontSize: 18,
        lineHeight: 1.8,
        paragraphSpacing: 12,
        horizontalPadding: 20,
        indentFirstLine: false,
      });

      expect(pages[0]?.paragraphs[0]?.text).toBe('第一段正文内容');
    });

    it('terminates gracefully on extremely small viewports', () => {
      const pages = paginateChapter({
        chapterTitle: '极小屏幕',
        content: '测试极端高度下的安全分页。',
        viewportWidth: 120,
        viewportHeight: 110,
        fontSize: 18,
        lineHeight: 1.8,
        paragraphSpacing: 12,
        horizontalPadding: 14,
      });
      expect(pages.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('scrollRatio <-> pageIndex mapping', () => {
    it('handles single-page and invalid inputs safely', () => {
      expect(pageIndexToScrollRatio(0, 1)).toBe(0);
      expect(pageIndexToScrollRatio(3, 0)).toBe(0);
      expect(pageIndexToScrollRatio(Number.NaN, 5)).toBe(0);

      expect(scrollRatioToPageIndex(0.5, 1)).toBe(0);
      expect(scrollRatioToPageIndex(0.5, 0)).toBe(0);
      expect(scrollRatioToPageIndex(Number.NaN, 5)).toBe(0);
    });

    it('round-trips every page index accurately and clamps out-of-range values', () => {
      for (const total of [2, 3, 7, 25]) {
        for (let i = 0; i < total; i += 1) {
          const ratio = pageIndexToScrollRatio(i, total);
          expect(ratio).toBeGreaterThanOrEqual(0);
          expect(ratio).toBeLessThanOrEqual(1);
          expect(scrollRatioToPageIndex(ratio, total)).toBe(i);
        }
        expect(pageIndexToScrollRatio(-3, total)).toBe(0);
        expect(pageIndexToScrollRatio(total + 5, total)).toBe(1);
        expect(scrollRatioToPageIndex(-0.5, total)).toBe(0);
        expect(scrollRatioToPageIndex(1.8, total)).toBe(total - 1);
      }
    });
  });

  describe('splitHighlightSegments', () => {
    it('returns plain text when query is blank and empty list when text is empty', () => {
      expect(splitHighlightSegments('', '剑')).toEqual([]);
      expect(splitHighlightSegments('青萍剑出鞘', '   ')).toEqual([
        { text: '青萍剑出鞘', highlight: false },
      ]);
    });

    it('matches case-insensitively, preserves original casing, and handles regex special characters', () => {
      expect(splitHighlightSegments('Folio folio FOLIO', 'folio')).toEqual([
        { text: 'Folio', highlight: true },
        { text: ' ', highlight: false },
        { text: 'folio', highlight: true },
        { text: ' ', highlight: false },
        { text: 'FOLIO', highlight: true },
      ]);

      expect(splitHighlightSegments('招式(a+b).*有效', '(a+b).*')).toEqual([
        { text: '招式', highlight: false },
        { text: '(a+b).*', highlight: true },
        { text: '有效', highlight: false },
      ]);
    });
  });
});
