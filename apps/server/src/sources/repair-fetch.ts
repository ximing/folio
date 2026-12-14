import {
  ChapterMissingError, SourceUnavailableError, downloadBook, fetchBookToc, getOpenCircuitSourceKeys, getSourceRateLimitKey, isAbortError,
  matchSourceByUrl, normalizeBookAuthor, normalizeBookTitle, searchSources,
  type BookTocResult, type DownloadedChapter, type SourceRule,
} from '@folio/source-engine';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ParsedChapter } from '../books/txt-parser.js';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { bookSources, catalogEntries, syncJobChapterFailures as failuresTable, type BookRow } from '../db/schema.js';
import { loadAvailableSources } from './sources.service.js';

type Gap = typeof failuresTable.$inferSelect;
type RepairInput = {
  book: BookRow;
  chapters: ParsedChapter[];
  failures: Gap[];
  signal: AbortSignal;
  onProgress?: (fetched: number, attempted: number) => Promise<void>;
};
type Candidate = { sourceId: string | null; sourceUrl: string };
const BATCH_SIZE = 30;

function key(title: string) {
  // Keep chapter numbers and punctuation within them (e.g. 1.2 vs 12).
  return title.normalize('NFKC').replace(/\s+/gu, '').replace(/^(第\d+[章回节])[:、-]/u, '$1');
}

function safeUrl(source: SourceRule, raw: string) {
  try {
    const url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password &&
      Boolean(matchSourceByUrl([source], raw));
  } catch {
    return false;
  }
}

// Reconstruct original positions from the dense reader index and the sparse failure table.
export function originalTitles(chapters: ParsedChapter[], failures: Gap[]): string[] {
  const missing = new Map(failures.map(f => [f.chapterIndex, f.chapterTitle]));
  const length = chapters.length + missing.size;
  if (missing.size !== failures.length || failures.some(f => f.chapterIndex < 0 || f.chapterIndex >= length)) {
    throw new Error('Ambiguous missing chapter positions');
  }
  let read = 0;
  return Array.from({ length }, (_, i) => key(missing.get(i) ?? chapters[read++]!.title));
}

export function matchRepairs(
  titles: string[], batch: Gap[], toc: BookTocResult, source: SourceRule, primary: boolean,
) {
  const index = new Map<string, number>();
  const names = toc.chapters.map(ch => key(ch.title));
  names.forEach((name, i) => index.set(name, index.has(name) ? -1 : i));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of titles) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  const matches: { gap: Gap; position: number }[] = [];
  for (const gap of batch) {
    const i = gap.chapterIndex;
    const title = titles[i]!;
    const position = index.get(title);
    if (!title || position == null || position < 0 || duplicates.has(title)) continue;
    const entry = toc.chapters[position]!;
    if (!safeUrl(source, entry.url)) continue;
    if (primary) {
      if (position !== i || entry.url !== gap.chapterUrl) continue;
    } else {
      // An alternate edition can start at another offset. Require both available
      // neighbours and a unique numbered title, never use the index alone.
      if (!/^第[零〇一二三四五六七八九十百千万两\d]+[章回节]/u.test(title) ||
          titles.length < 2 ||
          (i > 0 && names[position - 1] !== titles[i - 1]) ||
          (i + 1 < titles.length && names[position + 1] !== titles[i + 1])) continue;
    }
    matches.push({ gap, position });
  }
  return matches;
}

function sameIdentity(book: BookRow, toc: BookTocResult) {
  const author = normalizeBookAuthor(book.author);
  const title = normalizeBookTitle(book.title);
  return !!title && !!author && !['未知', '佚名', '未知作者', '匿名'].includes(author) &&
    normalizeBookTitle(toc.title) === title && normalizeBookAuthor(toc.author) === author;
}

async function linkedCandidates(book: BookRow) {
  const db = getDb();
  const [links, catalog] = await Promise.all([
    db.select({ sourceId: bookSources.sourceId, sourceUrl: bookSources.sourceUrl }).from(bookSources)
      .where(and(eq(bookSources.userId, book.userId), eq(bookSources.bookId, book.id))),
    db.select({ sourceId: catalogEntries.sourceId, sourceUrl: catalogEntries.sourceUrl }).from(catalogEntries)
      .where(and(eq(catalogEntries.userId, book.userId), eq(catalogEntries.normTitle, book.normTitle),
        eq(catalogEntries.normAuthor, book.normAuthor))).limit(12),
  ]);
  return [...links, ...catalog];
}

async function rotate(book: BookRow, batch: Gap[]) {
  // Keep the original failure time/attempts available. Rotate large gaps even
  // when none of the first 30 chapters has a safe match on any source.
  await getDb().update(failuresTable).set({ updatedAt: new Date() }).where(and(
    eq(failuresTable.userId, book.userId), eq(failuresTable.bookId, book.id),
    isNull(failuresTable.resolvedAt), inArray(failuresTable.id, batch.map(f => f.id)),
  ));
}

const dependencies = { downloadBook, fetchBookToc, searchSources, loadAvailableSources, linkedCandidates, rotate };

export async function fetchRepairs(input: RepairInput, deps = dependencies) {
  const { book, failures, chapters, signal } = input;
  const repaired = new Map<number, DownloadedChapter>();
  if (!failures.length || !book.sourceUrl || !book.sourceId) return repaired;
  if (book.missingChapterCount !== failures.length || book.chapterCount !== chapters.length) {
    throw new Error('Inconsistent missing chapter count');
  }
  signal.throwIfAborted();
  const titles = originalTitles(chapters, failures);
  const batch = [...failures].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() ||
    a.chapterIndex - b.chapterIndex).slice(0, BATCH_SIZE);
  const sources = deps.loadAvailableSources().filter(s => s.enabled);
  const tried = new Set<string>();
  const attempted = new Set<number>();
  const available = (s: SourceRule) => !getOpenCircuitSourceKeys().includes(getSourceRateLimitKey(s));

  async function attempt(candidate: Candidate, primary: boolean) {
    signal.throwIfAborted();
    const source = sources.find(s => s.id === candidate.sourceId);
    if (!source || !available(source) || !safeUrl(source, candidate.sourceUrl) ||
        tried.has(candidate.sourceUrl) || (!primary && source.id === book.sourceId)) return;
    const remaining = batch.filter(f => !repaired.has(f.chapterIndex) && !(primary && f.isPermanent));
    if (!remaining.length) return;
    tried.add(candidate.sourceUrl);
    const options = {
      signal, sourceKey: getSourceRateLimitKey(source), retries: 0,
      proxy: source.proxyRequired ? config.SOURCE_PROXY_URL : undefined,
    };
    try {
      const toc = await deps.fetchBookToc(source, candidate.sourceUrl, options);
      if (!primary && !sameIdentity(book, toc)) return;
      const matches = matchRepairs(titles, remaining, toc, source, primary);
      if (!matches.length) return;
      const selected = matches.map(m => toc.chapters[m.position]!);
      // Reuse the engine's per-group pacing, circuit breaker and chapter page cleanup.
      await deps.downloadBook(source, candidate.sourceUrl, {
        ...options, prefetchedToc: { ...toc, chapters: selected }, concurrency: 1,
        onChapterResult: async ch => {
          const match = matches[ch.index];
          if (!match) return;
          const i = match.gap.chapterIndex;
          attempted.add(i);
          if (ch.status === 'fetched' && ch.content.trim() && ch.url === selected[ch.index]!.url &&
              key(ch.title) === titles[i]) {
            repaired.set(i, { ...ch, index: i, title: match.gap.chapterTitle });
          }
        },
      });
    } catch (err) {
      // An unavailable mirror must not discard trustworthy results from another.
      if (signal.aborted || isAbortError(err)) throw err;
      if (!(err instanceof SourceUnavailableError || err instanceof ChapterMissingError)) throw err;
    }
    await input.onProgress?.(repaired.size, attempted.size);
  }

  await attempt({ sourceId: book.sourceId, sourceUrl: book.sourceUrl }, true);
  if (repaired.size < batch.length) {
    for (const candidate of await deps.linkedCandidates(book)) {
      if (repaired.size === batch.length || tried.size >= 5) break;
      await attempt(candidate, false);
    }
  }
  if (repaired.size < batch.length && tried.size < 5 && book.author && book.title) {
    const others = sources.filter(s => s.id !== book.sourceId && s.search && available(s));
    if (others.length) {
      const { results } = await deps.searchSources(others, book.title, {
        signal, retries: 0, proxy: config.SOURCE_PROXY_URL, perSource: 5,
      });
      for (const result of results) {
        if (repaired.size === batch.length || tried.size >= 5) break;
        if (normalizeBookTitle(result.title) !== normalizeBookTitle(book.title) ||
            (result.author && normalizeBookAuthor(result.author) !== normalizeBookAuthor(book.author))) continue;
        await attempt({ sourceId: result.sourceId, sourceUrl: result.url }, false);
      }
    }
  }
  signal.throwIfAborted();
  await deps.rotate(book, batch);
  return repaired;
}
