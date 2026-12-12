import iconv from 'iconv-lite';
import jschardet from 'jschardet';

export interface ParsedChapter {
  chapterIndex: number;
  title: string;
  wordCount: number;
  byteOffset: number;
  byteLength: number;
}

export interface DecodedTxt {
  text: string;
  encoding: string;
}

export interface InferredMetadata {
  title: string;
  author: string;
}

const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

function mapDetectedEncoding(rawEncoding: string | null | undefined): string | null {
  if (!rawEncoding) return null;
  const lower = rawEncoding.trim().toLowerCase();
  if (lower === 'utf-8' || lower === 'ascii') return 'utf8';
  if (lower === 'gb2312' || lower === 'gbk' || lower === 'gb18030' || lower === 'hz-gb-2312') {
    return 'gb18030';
  }
  if (lower === 'big5' || lower === 'big5-hkscs') return 'big5';
  if (lower === 'utf-16le') return 'utf16-le';
  if (lower === 'utf-16be') return 'utf16-be';
  if (lower === 'shift_jis' || lower === 'shift-jis' || lower === 'sjis') return 'shift_jis';
  if (lower === 'euc-jp') return 'euc-jp';
  if (lower === 'euc-kr') return 'euc-kr';
  if (iconv.encodingExists(lower)) return lower;
  return null;
}

/**
 * Detect encoding and decode raw TXT bytes into a normalized UTF-8 string.
 * Order: BOM -> strict UTF-8 -> jschardet + iconv-lite -> GB18030 fallback.
 */
export function decodeTxtBuffer(raw: Buffer): DecodedTxt {
  if (raw.length === 0) {
    return { text: '', encoding: 'utf8' };
  }

  // UTF-8 BOM
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    return {
      text: normalizeTxtContent(raw.subarray(3).toString('utf8')),
      encoding: 'utf8-bom',
    };
  }

  // UTF-16 LE BOM
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return {
      text: normalizeTxtContent(iconv.decode(raw.subarray(2), 'utf16-le')),
      encoding: 'utf16-le',
    };
  }

  // UTF-16 BE BOM
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    return {
      text: normalizeTxtContent(iconv.decode(raw.subarray(2), 'utf16-be')),
      encoding: 'utf16-be',
    };
  }

  // Strict UTF-8 check first so valid UTF-8 is never misclassified.
  try {
    const decoded = strictUtf8Decoder.decode(raw);
    return { text: normalizeTxtContent(decoded), encoding: 'utf8' };
  } catch {
    // Not valid UTF-8; fall through to charset detection.
  }

  const sample = raw.subarray(0, Math.min(raw.length, 64 * 1024));
  const detected = jschardet.detect(sample);
  const mapped = mapDetectedEncoding(detected.encoding);

  // Prefer GB18030 for low-confidence or legacy single-byte misdetections of Chinese novels.
  const useEncoding =
    mapped &&
    detected.confidence >= 0.75 &&
    !['windows-1252', 'iso-8859-1', 'iso-8859-2', 'macroman'].includes(mapped)
      ? mapped
      : 'gb18030';

  const text =
    useEncoding === 'utf8' ? raw.toString('utf8') : iconv.decode(raw, useEncoding);
  return {
    text: normalizeTxtContent(text),
    encoding: useEncoding,
  };
}

export function normalizeTxtContent(input: string): string {
  return input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\0/g, '');
}

export function countWords(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // Fast check for ASCII whitespace + common CJK/Unicode whitespace
    if (
      code === 0x20 ||
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      code === 0x0b ||
      code === 0x0c ||
      code === 0x3000 ||
      code === 0x00a0 ||
      code === 0xfeff
    ) {
      continue;
    }
    count += 1;
  }
  return count;
}

function cleanMetaValue(value: string | undefined, maxLen: number): string {
  if (!value) return '';
  const cleaned = value.trim().replace(/^《|》$/g, '').trim();
  return [...cleaned].slice(0, maxLen).join('');
}

export function inferMetadata(
  normalizedText: string,
  filename?: string | null,
): InferredMetadata {
  let title = '';
  let author = '';

  // 1. Parse filename hints
  if (filename) {
    const base = filename
      .replace(/^.*[\\/]/, '')
      .replace(/\.txt$/i, '')
      .trim();

    if (base) {
      // Pattern: 《仙逆》作者：耳根 / 《仙逆》- 耳根 / 《仙逆》
      const bookMark = base.match(
        /^《([^》]+)》\s*(?:(?:作者|著)\s*[：:]\s*|[-—–_]\s*|by\s+)?(.*)$/i,
      );
      if (bookMark) {
        title = cleanMetaValue(bookMark[1], 200);
        const tail = (bookMark[2] ?? '').replace(/^(?:作者|著)\s*[：:]\s*/, '').trim();
        if (tail) author = cleanMetaValue(tail, 120);
      } else {
        // Pattern: 仙逆 (作者：耳根) or 仙逆（耳根）
        const parenMatch = base.match(/^(.+?)\s*[（(](?:(?:作者|著)\s*[：:]\s*)?([^)）]+)[)）]$/);
        if (parenMatch) {
          title = cleanMetaValue(parenMatch[1], 200);
          author = cleanMetaValue(parenMatch[2], 120);
        } else {
          // Pattern: 仙逆 - 耳根 / 仙逆_耳根 / 仙逆—耳根
          const sepMatch = base.match(/^(.+?)\s*(?:\s+[-—–]\s+|[-—–_])\s*(?:(?:作者|著)\s*[：:]\s*)?(.+)$/);
          if (sepMatch && sepMatch[1] && sepMatch[2]) {
            title = cleanMetaValue(sepMatch[1], 200);
            author = cleanMetaValue(sepMatch[2], 120);
          } else {
            title = cleanMetaValue(base, 200);
          }
        }
      }
    }
  }

  // 2. Inspect first 30 lines for explicit header fields (fills missing title/author)
  const lines = normalizedText.split('\n', 30);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length > 160) continue;

    if (!title) {
      const titleMatch = line.match(
        /^(?:书名|書名|作品名|小说名|名称|Title)\s*[：:]\s*《?([^》\n]+?)》?\s*$/i,
      );
      if (titleMatch?.[1]) {
        title = cleanMetaValue(titleMatch[1], 200);
      }
    }
    if (!author) {
      const authorMatch = line.match(/^(?:作者|著|Author)\s*[：:]\s*(.+?)\s*$/i);
      if (authorMatch?.[1]) {
        author = cleanMetaValue(authorMatch[1], 120);
      }
    }
    if (title && author) break;
  }

  return {
    title: title || '未命名书籍',
    author,
  };
}

interface LineInfo {
  text: string;
  trimmed: string;
  byteStart: number;
  byteLength: number; // includes trailing '\n' if present
  wordCount: number;
}

const CHAPTER_HEADING_RE =
  /^\s*(第[零一二三四五六七八九十百千万两〇0-9]+[章节回卷集篇部][^\n]{0,60}|(?:序章|楔子|引子|前言|后记|尾声|终章|番外[^\n]{0,40}|Chapter\s+\d+[^\n]{0,60}|Prologue[^\n]{0,40}|Epilogue[^\n]{0,40}))\s*$/i;

const AUTO_SPLIT_THRESHOLD_CHARS = 8000;
const AUTO_SPLIT_TARGET_CHARS = 5000;

function scanLines(normalizedText: string): { lines: LineInfo[]; totalBytes: number } {
  const rawLines = normalizedText.split('\n');
  const lines: LineInfo[] = [];
  let offset = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const text = rawLines[i] ?? '';
    const hasNewline = i < rawLines.length - 1;
    const textBytes = Buffer.byteLength(text, 'utf8');
    const byteLength = textBytes + (hasNewline ? 1 : 0);
    lines.push({
      text,
      trimmed: text.trim(),
      byteStart: offset,
      byteLength,
      wordCount: countWords(text),
    });
    offset += byteLength;
  }

  return { lines, totalBytes: offset };
}

function isHeadingCandidate(line: LineInfo): boolean {
  if (!line.trimmed || line.trimmed.length > 80) return false;
  return CHAPTER_HEADING_RE.test(line.trimmed);
}

/**
 * Filter out Table-of-Contents blocks where multiple heading lines appear back-to-back
 * with little or no body text between them.
 */
function filterTocHeadings(lines: LineInfo[], candidates: number[]): number[] {
  if (candidates.length <= 1) return candidates;

  const bodyWordsAfter: number[] = new Array<number>(candidates.length).fill(0);
  for (let i = 0; i < candidates.length; i += 1) {
    const startLine = (candidates[i] ?? 0) + 1;
    const endLine = i + 1 < candidates.length ? (candidates[i + 1] ?? lines.length) : lines.length;
    let words = 0;
    for (let j = startLine; j < endLine; j += 1) {
      words += lines[j]?.wordCount ?? 0;
      if (words >= 30) break;
    }
    bodyWordsAfter[i] = words;
  }

  const dropped = new Set<number>();

  // Drop contiguous runs of >= 2 headings with virtually empty bodies (<= 5 chars: typical TOC)
  let runStart = -1;
  for (let i = 0; i < candidates.length; i += 1) {
    const isEmptyBody = (bodyWordsAfter[i] ?? 0) <= 5 && i < candidates.length - 1;
    if (isEmptyBody) {
      if (runStart === -1) runStart = i;
    } else {
      if (runStart !== -1 && i - runStart >= 2) {
        for (let k = runStart; k < i; k += 1) dropped.add(k);
      }
      runStart = -1;
    }
  }
  if (runStart !== -1 && candidates.length - runStart >= 2) {
    for (let k = runStart; k < candidates.length - 1; k += 1) dropped.add(k);
  }

  // Drop an earlier tiny heading if an identical title appears later with real body text
  const titleHasRealBody = new Set<string>();
  for (let i = 0; i < candidates.length; i += 1) {
    if (dropped.has(i)) continue;
    if ((bodyWordsAfter[i] ?? 0) >= 25) {
      const title = lines[candidates[i] ?? 0]?.trimmed ?? '';
      if (title) titleHasRealBody.add(title);
    }
  }
  for (let i = 0; i < candidates.length; i += 1) {
    if (dropped.has(i)) continue;
    if ((bodyWordsAfter[i] ?? 0) < 25) {
      const title = lines[candidates[i] ?? 0]?.trimmed ?? '';
      if (title && titleHasRealBody.has(title)) {
        dropped.add(i);
      }
    }
  }

  return candidates.filter((_, idx) => !dropped.has(idx));
}

function autoSplitSections(lines: LineInfo[], totalBytes: number): ParsedChapter[] {
  const sections: ParsedChapter[] = [];
  let sectionStartByte = 0;
  let sectionChars = 0;
  let sectionWords = 0;
  let sectionIndex = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    sectionChars += line.text.length + 1;
    sectionWords += line.wordCount;

    const isLast = i === lines.length - 1;
    const isParagraphBoundary = line.trimmed === '' || i + 1 < lines.length && lines[i + 1]!.trimmed === '';
    const shouldSplit =
      !isLast &&
      ((sectionChars >= AUTO_SPLIT_TARGET_CHARS && isParagraphBoundary) ||
        sectionChars >= AUTO_SPLIT_TARGET_CHARS + 1500);

    if (shouldSplit || isLast) {
      const endByte = isLast ? totalBytes : line.byteStart + line.byteLength;
      const byteLength = endByte - sectionStartByte;
      if (byteLength > 0) {
        sections.push({
          chapterIndex: sectionIndex,
          title: `第 ${sectionIndex + 1} 节`,
          wordCount: sectionWords,
          byteOffset: sectionStartByte,
          byteLength,
        });
        sectionIndex += 1;
        sectionStartByte = endByte;
        sectionChars = 0;
        sectionWords = 0;
      }
    }
  }

  return sections;
}

export function parseChapters(normalizedText: string): ParsedChapter[] {
  const { lines, totalBytes } = scanLines(normalizedText);
  if (totalBytes === 0) return [];

  const rawCandidates: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (isHeadingCandidate(lines[i]!)) {
      rawCandidates.push(i);
    }
  }

  const headings = filterTocHeadings(lines, rawCandidates);

  if (headings.length < 2) {
    if (normalizedText.length > AUTO_SPLIT_THRESHOLD_CHARS) {
      return autoSplitSections(lines, totalBytes);
    }
    const singleTitle =
      headings.length === 1
        ? cleanMetaValue(lines[headings[0]!]?.trimmed, 255) || '正文'
        : '正文';
    return [
      {
        chapterIndex: 0,
        title: singleTitle,
        wordCount: countWords(normalizedText),
        byteOffset: 0,
        byteLength: totalBytes,
      },
    ];
  }

  const chapters: ParsedChapter[] = [];
  const firstHeadingIdx = headings[0]!;
  const firstHeadingLine = lines[firstHeadingIdx]!;

  // Include non-trivial preamble before the first chapter heading
  let preambleWords = 0;
  for (let i = 0; i < firstHeadingIdx; i += 1) {
    preambleWords += lines[i]?.wordCount ?? 0;
  }
  if (preambleWords >= 50 && firstHeadingLine.byteStart > 0) {
    chapters.push({
      chapterIndex: 0,
      title: '序言',
      wordCount: preambleWords,
      byteOffset: 0,
      byteLength: firstHeadingLine.byteStart,
    });
  }

  for (let h = 0; h < headings.length; h += 1) {
    const startLineIdx = headings[h]!;
    const endLineIdx = h + 1 < headings.length ? headings[h + 1]! : lines.length;
    const startLine = lines[startLineIdx]!;
    const endByte =
      endLineIdx < lines.length ? lines[endLineIdx]!.byteStart : totalBytes;

    let words = 0;
    for (let i = startLineIdx; i < endLineIdx; i += 1) {
      words += lines[i]?.wordCount ?? 0;
    }

    const title = [...startLine.trimmed].slice(0, 255).join('') || `第 ${chapters.length + 1} 章`;
    chapters.push({
      chapterIndex: chapters.length,
      title,
      wordCount: words,
      byteOffset: startLine.byteStart,
      byteLength: Math.max(0, endByte - startLine.byteStart),
    });
  }

  return chapters;
}
