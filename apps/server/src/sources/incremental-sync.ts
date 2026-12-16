import {
  cleanText,
  SourceUnavailableError,
  type BookTocResult,
  type DownloadBookResult,
  type DownloadedChapter,
  type SourceRule,
} from '@folio/source-engine';
import { parseChapters, type ParsedChapter } from '../books/txt-parser.js';
import type { BookRow } from '../db/schema.js';
import { readBookBodyForSync } from '../storage/book-store.js';

function titleKey(title: string, source: SourceRule): string {
  const clean = source.chapter.titleClean;
  const normalized = clean ? cleanText(title, clean) || title : title;
  return [...normalized.trim()].slice(0, 255).join('').normalize('NFKC').replace(/\s+/g, '');
}

// Count ambiguous prefixes once per immutable TOC and configured prefix length.
const prefixes = new WeakMap<BookTocResult, { length: number; counts: Map<string, number> }>();

function matchesTitle(toc: BookTocResult, index: number, title: string, source: SourceRule) {
  const key = titleKey(toc.chapters[index]!.title, source);
  const full = titleKey(title, source);
  if (full === key) return true;
  const length = source.toc.titlePrefixLength;
  if (!length || [...key].length !== length || !full.startsWith(key)) return false;
  let cached = prefixes.get(toc);
  if (cached?.length !== length) {
    const counts = new Map<string, number>();
    for (const ch of toc.chapters) {
      const prefix = [...titleKey(ch.title, source)].slice(0, length).join('');
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
    cached = { length, counts };
    prefixes.set(toc, cached);
  }
  return cached.counts.get(key) === 1;
}

export function matchesCheckpoint(
  chapter: Pick<DownloadedChapter, 'title' | 'url'>,
  toc: BookTocResult,
  index: number,
  source: SourceRule,
): boolean {
  const entry = toc.chapters[index];
  return Boolean(entry && entry.url === chapter.url && matchesTitle(toc, index, chapter.title, source));
}

export function planRefresh(
  book: BookRow,
  previous: ParsedChapter[],
  source: SourceRule,
  url: string,
  toc: BookTocResult,
  count: number,
): { skip?: string; unchanged?: boolean; startIndex?: number } {
  const originalCount = book.chapterCount + book.missingChapterCount;
  if (count < originalCount) return { skip: '目录变短或超出本次章节上限，保留已有版本' };
  if (book.sourceId !== source.id || book.sourceUrl !== url || book.missingChapterCount > 0) {
    return {}; // Source changes and missing chapters require a full comparison after download.
  }
  for (const [i, chapter] of previous.entries()) {
    if (!matchesTitle(toc, i, chapter.title, source)) {
      return { skip: '已有章节改名或重排，保留已有版本' };
    }
  }
  if (count === previous.length) {
    return { skip: '目录无新增章节', unchanged: count === toc.chapters.length };
  }
  return { startIndex: previous.length };
}

// A repair may insert previously missing chapters, but must retain every
// readable chapter in order. Counting successes alone misses exchanged gaps.
export function assertNoLostChapters(
  previous: ParsedChapter[],
  source: SourceRule,
  downloaded: DownloadBookResult,
): void {
  const next = downloaded.assembledChapters ?? parseChapters(downloaded.txtContent);
  let i = 0;
  for (const ch of next) {
    if (i < previous.length && titleKey(previous[i]!.title, source) === titleKey(ch.title, source)) i++;
  }
  if (i !== previous.length) throw new SourceUnavailableError('更新缺失已有章节或顺序不一致，保留已有版本');
}

// The engine assembles the suffix with a fresh header. Strip only this header,
// then offset its chapter byte ranges against the original, untouched UTF-8.
export async function appendNewChapters(
  book: BookRow,
  previous: ParsedChapter[],
  downloaded: DownloadBookResult,
  count: number,
  toc: BookTocResult,
  source: SourceRule,
): Promise<DownloadBookResult> {
  const delta = count - previous.length;
  const suffix = downloaded.assembledChapters;
  if (!suffix || suffix.length !== delta || downloaded.failedChapters ||
      downloaded.fetchedChapters !== delta || downloaded.totalChapters !== delta ||
      downloaded.chapters.length !== delta ||
      downloaded.chapters.some((ch, i) => ch.index !== previous.length + i ||
        ch.status !== 'fetched' || !ch.content.trim() ||
        !matchesCheckpoint(ch, toc, ch.index, source))) {
    throw new SourceUnavailableError('新增章节不完整或与目录不一致，保留已有版本');
  }
  const old = await readBookBodyForSync(book);
  const separator = old.at(-1) === 10 ? '\n' : '\n\n';
  const first = suffix[0]!.byteOffset;
  const shift = old.length + separator.length - first;
  return {
    ...downloaded,
    txtContent: old.toString('utf8') + separator + Buffer.from(downloaded.txtContent).subarray(first).toString('utf8'),
    assembledChapters: [...previous, ...suffix.map((ch, i) => ({
      ...ch, chapterIndex: previous.length + i, byteOffset: shift + ch.byteOffset,
    }))],
    totalChapters: count,
    fetchedChapters: count,
  };
}
