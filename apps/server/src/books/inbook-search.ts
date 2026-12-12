import type { InBookSearchMatch } from '@folio/dto';

export interface SearchableChapter {
  chapterIndex: number;
  title: string;
  byteOffset: number;
  byteLength: number;
}

export interface InBookSearchResult {
  query: string;
  totalMatches: number;
  truncated: boolean;
  matches: InBookSearchMatch[];
}

const SNIPPET_RADIUS = 45;

function buildSnippet(text: string, matchStart: number, matchLength: number): string {
  const start = Math.max(0, matchStart - SNIPPET_RADIUS);
  const end = Math.min(text.length, matchStart + matchLength + SNIPPET_RADIUS);
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim();
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${slice}${suffix}`;
}

export function searchInBookBuffer(
  contentBuffer: Buffer,
  chapters: readonly SearchableChapter[],
  rawQuery: string,
  limit: number,
): InBookSearchResult {
  const query = rawQuery.trim();
  if (!query) {
    return { query, totalMatches: 0, truncated: false, matches: [] };
  }

  const needle = query.toLowerCase();
  const matches: InBookSearchMatch[] = [];
  let totalMatches = 0;
  let truncated = false;

  for (const chapter of chapters) {
    const start = Math.max(0, chapter.byteOffset);
    const end = Math.min(contentBuffer.length, start + Math.max(0, chapter.byteLength));
    if (end <= start) continue;

    const chapterText = contentBuffer.subarray(start, end).toString('utf8');
    const lower = chapterText.toLowerCase();

    let firstPos = -1;
    let count = 0;
    let pos = 0;
    while (pos <= lower.length - needle.length) {
      const found = lower.indexOf(needle, pos);
      if (found === -1) break;
      if (firstPos === -1) firstPos = found;
      count += 1;
      pos = found + needle.length;
    }

    if (count > 0) {
      totalMatches += count;
      if (matches.length < limit) {
        matches.push({
          chapterIndex: chapter.chapterIndex,
          chapterTitle: chapter.title,
          snippet: buildSnippet(chapterText, firstPos, needle.length),
          matchCount: count,
        });
      } else {
        truncated = true;
      }
    }
  }

  return {
    query,
    totalMatches,
    truncated,
    matches,
  };
}
