import { splitTranslationParagraphs } from '@folio/dto';
import type { ReadingParagraph } from './reading-paragraphs.js';

export const PAGE_HEADER_HEIGHT = 32;
export const PAGE_FOOTER_HEIGHT = 32;
export const PAGE_VERTICAL_PADDING = 12;

export interface PaginateInput {
  chapterTitle: string;
  content: string;
  paragraphs?: readonly ReadingParagraph[];
  viewportWidth: number;
  viewportHeight: number;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  horizontalPadding: number;
  indentFirstLine?: boolean;
}

export interface ReaderPageParagraph {
  paragraphIndex: number;
  parallel: boolean;
  lines: string[];
  text: string;
  isParagraphStart: boolean;
  isParagraphEnd: boolean;
}

export interface ReaderPageData {
  pageIndex: number;
  totalPages: number;
  isFirstPage: boolean;
  title?: string;
  paragraphs: ReaderPageParagraph[];
}

export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

export interface ChapterTitleMetrics {
  fontSize: number;
  lineHeight: number;
  marginBottom: number;
}

export function getChapterTitleMetrics(
  fontSize: number,
  paragraphSpacing: number,
): ChapterTitleMetrics {
  const titleFontSize = Math.min(30, Math.max(20, Math.round(fontSize * 1.25)));
  const titleLineHeight = Math.round(titleFontSize * 1.4);
  const titleMarginBottom = Math.max(16, Math.round(paragraphSpacing + 6));
  return {
    fontSize: titleFontSize,
    lineHeight: titleLineHeight,
    marginBottom: titleMarginBottom,
  };
}

export const splitParagraphs = splitTranslationParagraphs;

function isFullWidthCodePoint(cp: number): boolean {
  if (cp === 0x3000) return true; // Ideographic space
  // Common Chinese typography punctuation (em-dash, curly quotes, ellipsis)
  if (
    cp === 0x2014 ||
    cp === 0x2018 ||
    cp === 0x2019 ||
    cp === 0x201c ||
    cp === 0x201d ||
    cp === 0x2026
  ) {
    return true;
  }
  // CJK radicals, symbols, Hiragana, Katakana, Bopomofo, CJK unified ideographs
  if (cp >= 0x2e80 && cp <= 0xa4cf) return true;
  // Hangul syllables
  if (cp >= 0xac00 && cp <= 0xd7af) return true;
  // CJK compatibility ideographs
  if (cp >= 0xf900 && cp <= 0xfaff) return true;
  // Vertical forms & CJK compatibility forms
  if (cp >= 0xfe10 && cp <= 0xfe6f) return true;
  // Halfwidth and fullwidth forms (fullwidth range)
  if (cp >= 0xff00 && cp <= 0xff60) return true;
  if (cp >= 0xffe0 && cp <= 0xffe6) return true;
  return false;
}

export function measureCharWidth(char: string, fontSize: number): number {
  const cp = char.codePointAt(0) ?? 0;
  if (cp <= 0x7f) {
    return fontSize * 0.55;
  }
  if (isFullWidthCodePoint(cp)) {
    return fontSize * 1.0;
  }
  if (cp > 0xffff) {
    return fontSize * 1.05;
  }
  return fontSize * 0.7;
}

function isAsciiWordChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  );
}

export function wrapTextToLines(text: string, maxWidth: number, fontSize: number): string[] {
  if (!text) return [];
  const safeMaxWidth = Math.max(fontSize, maxWidth);
  const chars = Array.from(text);
  const lines: string[] = [];

  let current = '';
  let currentWidth = 0;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    const w = measureCharWidth(ch, fontSize);

    if (current.length > 0 && currentWidth + w > safeMaxWidth) {
      // Soft word-wrap for ASCII words when a space exists in the latter portion of the line.
      let breakIndex = -1;
      if (isAsciiWordChar(ch)) {
        const lastSpace = current.lastIndexOf(' ');
        if (lastSpace > 0 && lastSpace >= Math.floor(current.length * 0.55)) {
          breakIndex = lastSpace;
        }
      }

      if (breakIndex > 0) {
        const head = current.slice(0, breakIndex + 1);
        const tail = current.slice(breakIndex + 1);
        lines.push(head);
        current = tail + ch;
        currentWidth = 0;
        for (const tc of Array.from(current)) {
          currentWidth += measureCharWidth(tc, fontSize);
        }
      } else {
        lines.push(current);
        current = ch;
        currentWidth = w;
      }
    } else {
      current += ch;
      currentWidth += w;
    }
  }

  if (current.length > 0) {
    lines.push(current);
  }

  return lines;
}

export function paginateChapter(input: PaginateInput): ReaderPageData[] {
  const indentFirstLine = input.indentFirstLine ?? true;
  const fontSize = Math.max(12, input.fontSize);
  const lineHeightPx = Math.max(14, Math.round(fontSize * input.lineHeight));
  const paragraphSpacing = Math.max(0, Math.round(input.paragraphSpacing));
  const contentWidth = Math.max(fontSize * 2, input.viewportWidth - input.horizontalPadding * 2);

  // Reserve header, footer, vertical padding, and 1 full line height conservatively to prevent clipping.
  const rawUsableHeight =
    input.viewportHeight -
    PAGE_HEADER_HEIGHT -
    PAGE_FOOTER_HEIGHT -
    PAGE_VERTICAL_PADDING * 2 -
    lineHeightPx;
  const usableHeight = Math.max(lineHeightPx, Math.floor(rawUsableHeight));

  const cleanTitle = input.chapterTitle.trim();
  const titleMetrics = getChapterTitleMetrics(fontSize, paragraphSpacing);
  const titleLines = cleanTitle
    ? wrapTextToLines(cleanTitle, contentWidth, titleMetrics.fontSize)
    : [];
  const titleBlockHeight =
    titleLines.length > 0
      ? titleLines.length * titleMetrics.lineHeight + titleMetrics.marginBottom
      : 0;

  const paragraphs: readonly ReadingParagraph[] = input.paragraphs ??
    splitParagraphs(input.content, cleanTitle).map((text) => ({ text }));
  const pages: ReaderPageData[] = [];

  let currentBlocks: ReaderPageParagraph[] = [];
  let isCurrentFirstPage = true;
  let usedHeight = titleBlockHeight;

  const flushPage = () => {
    pages.push({
      pageIndex: pages.length,
      totalPages: 0,
      isFirstPage: isCurrentFirstPage,
      title: isCurrentFirstPage && cleanTitle ? cleanTitle : undefined,
      paragraphs: currentBlocks,
    });
    currentBlocks = [];
    isCurrentFirstPage = false;
    usedHeight = 0;
  };

  function appendBlock(rawPara: string, pIdx: number, parallel: boolean) {
    const decorated = indentFirstLine ? `\u3000\u3000${rawPara}` : rawPara;
    const lines = wrapTextToLines(decorated, contentWidth, fontSize);
    if (lines.length === 0) return;

    let lineCursor = 0;
    while (lineCursor < lines.length) {
      const gapBefore = currentBlocks.length > 0 ? paragraphSpacing : 0;
      const remainingHeight = usableHeight - usedHeight - gapBefore;
      const linesThatFit = Math.floor(remainingHeight / lineHeightPx);

      if (linesThatFit <= 0) {
        // If current page already has content (or holds the title block), start a fresh page.
        if (currentBlocks.length > 0 || (isCurrentFirstPage && titleBlockHeight > 0)) {
          flushPage();
          continue;
        }
        // Extreme fallback for tiny viewport: place at least 1 line so pagination always terminates.
        const single = lines.slice(lineCursor, lineCursor + 1);
        const isStart = lineCursor === 0;
        const isEnd = lineCursor + 1 >= lines.length;
        currentBlocks.push({
          paragraphIndex: pIdx, parallel,
          lines: single,
          text: single.join(''),
          isParagraphStart: isStart,
          isParagraphEnd: isEnd,
        });
        lineCursor += 1;
        flushPage();
        continue;
      }

      const take = Math.min(linesThatFit, lines.length - lineCursor);
      const slice = lines.slice(lineCursor, lineCursor + take);
      const isStart = lineCursor === 0;
      const isEnd = lineCursor + take >= lines.length;

      currentBlocks.push({
        paragraphIndex: pIdx, parallel,
        lines: slice,
        text: slice.join(''),
        isParagraphStart: isStart,
        isParagraphEnd: isEnd,
      });

      usedHeight += gapBefore + take * lineHeightPx;
      lineCursor += take;

      if (lineCursor < lines.length) {
        flushPage();
      }
    }
  }

  paragraphs.forEach(({ text, parallel }, index) => {
    appendBlock(text, index, false);
    if (parallel) appendBlock(parallel, index, true);
  });

  if (pages.length === 0 || currentBlocks.length > 0) {
    flushPage();
  }

  const totalPages = pages.length;
  for (let i = 0; i < totalPages; i += 1) {
    pages[i]!.pageIndex = i;
    pages[i]!.totalPages = totalPages;
  }

  return pages;
}

// Anchor a reflow to the first visible passage, including continuations of long paragraphs.
export function reflowPageIndex(previous: ReaderPageData[], index: number, next: ReaderPageData[]): number {
  const start = previous[index]?.paragraphs[0];
  if (!start || index === 0) return 0;
  const matches = (block: ReaderPageParagraph) =>
    block.paragraphIndex === start.paragraphIndex && block.parallel === start.parallel;
  let before = 0;
  for (let i = index - 1; i >= 0 && !start.isParagraphStart; i--) {
    const block = previous[i]?.paragraphs.find(matches);
    if (!block) break;
    before += block.text.length;
  }
  let fallback = 0;
  for (const page of next) {
    for (const block of page.paragraphs) {
      if (block.paragraphIndex !== start.paragraphIndex) continue;
      fallback = page.pageIndex;
      if (!matches(block)) continue;
      if (block.text.length > before) return page.pageIndex;
      before -= block.text.length;
    }
  }
  return fallback;
}

export function pageIndexToScrollRatio(pageIndex: number, totalPages: number): number {
  if (!Number.isFinite(totalPages) || totalPages <= 1) return 0;
  if (!Number.isFinite(pageIndex)) return 0;
  const clamped = Math.max(0, Math.min(totalPages - 1, Math.round(pageIndex)));
  return clamped / (totalPages - 1);
}

export function scrollRatioToPageIndex(scrollRatio: number, totalPages: number): number {
  if (!Number.isFinite(totalPages) || totalPages <= 1) return 0;
  if (!Number.isFinite(scrollRatio)) return 0;
  const clamped = Math.max(0, Math.min(1, scrollRatio));
  return Math.max(0, Math.min(totalPages - 1, Math.round(clamped * (totalPages - 1))));
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const trimmed = query.trim();
  if (!trimmed) {
    return [{ text, highlight: false }];
  }

  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const qLen = lowerQuery.length;
  const segments: HighlightSegment[] = [];

  let cursor = 0;
  while (cursor < text.length) {
    const matchIndex = lowerText.indexOf(lowerQuery, cursor);
    if (matchIndex === -1) {
      segments.push({ text: text.slice(cursor), highlight: false });
      break;
    }
    if (matchIndex > cursor) {
      segments.push({ text: text.slice(cursor, matchIndex), highlight: false });
    }
    segments.push({
      text: text.slice(matchIndex, matchIndex + qLen),
      highlight: true,
    });
    cursor = matchIndex + qLen;
  }

  return segments;
}
