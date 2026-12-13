import { load } from 'cheerio';
import type {
  BookCategory,
  BookSerialStatus,
  SourceSearchResult,
} from '@folio/dto';
import {
  normalizeBookAuthor,
  normalizeBookTitle,
  normalizeCategory,
  normalizeSerialStatus,
} from './normalize.js';
import type { CatalogFeedRule, SelectorSpec, SourceRule } from './rules.js';
import {
  extractParagraphLines,
  readFirst,
  readLink,
  selectAll,
  selectOne,
  splitSelector,
} from './select.js';

export type SearchResult = SourceSearchResult;

export interface BookMeta {
  title: string;
  author: string;
  description: string;
  tocUrl: string | null;
  category: BookCategory | null;
  rawCategory: string | null;
  rawStatus: string | null;
  serialStatus: BookSerialStatus;
  coverUrl: string | null;
}

export interface TocChapter {
  title: string;
  url: string;
}

export interface TocPageResult {
  chapters: TocChapter[];
  nextPageUrl: string | null;
}

export interface ChapterPageResult {
  title: string;
  content: string;
  nextPageUrl: string | null;
  missingReason?: string;
}

export interface CatalogBookItem {
  sourceId: string;
  sourceName: string;
  feedKey: string;
  tier: 1 | 2 | 3;
  title: string;
  author: string;
  url: string;
  normTitle: string;
  normAuthor: string;
  rawCategory: string | null;
  category: BookCategory | null;
  rawStatus: string | null;
  serialStatus: BookSerialStatus;
  latestChapter: string | null;
}

export interface ParsedCatalogPage {
  items: CatalogBookItem[];
  nextPageUrl: string | null;
}

const CHAPTER_ID_RE = /(\d+)(?:[_-]\d+)?\.html?$/i;

export function extractChapterId(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const match = CHAPTER_ID_RE.exec(pathname);
    if (match?.[1]) {
      return match[1];
    }
    return pathname.replace(/\/+$/, '');
  } catch {
    const match = CHAPTER_ID_RE.exec(url);
    if (match?.[1]) {
      return match[1];
    }
    return url.replace(/\/+$/, '');
  }
}

export function isSameChapter(currentUrl: string, nextUrl: string): boolean {
  const left = extractChapterId(currentUrl);
  const right = extractChapterId(nextUrl);
  return Boolean(left) && left === right;
}

function similarityRatio(a: string, b: string): number {
  if (!a || !b) {
    return 0;
  }
  if (a === b) {
    return 1;
  }
  // Longest common subsequence ratio (matches SequenceMatcher behavior for short titles)
  const m = a.length;
  const n = b.length;
  let prev = new Array<number>(n + 1).fill(0);
  let curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        curr[j] = (prev[j - 1] ?? 0) + 1;
      } else {
        const up = prev[j] ?? 0;
        const left = curr[j - 1] ?? 0;
        curr[j] = up > left ? up : left;
      }
    }
    [prev, curr] = [curr, prev];
    curr.fill(0);
  }
  return (2 * (prev[n] ?? 0)) / (m + n);
}

export function scoreName(keyword: string, name: string): number {
  const key = keyword.trim().toLowerCase();
  const title = name.trim().toLowerCase();
  if (!title) {
    return 0;
  }
  if (!key) {
    return 0;
  }
  if (title === key) {
    return 100;
  }
  if (title.startsWith(key)) {
    return 85;
  }
  if (title.includes(key)) {
    return 70;
  }
  return Math.floor(similarityRatio(key, title) * 50);
}

export function cleanText(text: string, pattern?: string | null): string {
  let out = text;
  if (pattern) {
    out = out.replace(new RegExp(pattern, 'g'), '').trim();
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function resolveUrl(baseUrl: string, href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || trimmed.startsWith('#')) {
    return null;
  }
  const sanitized = trimmed.replace(/^(https?)\/\//i, '$1://');
  try {
    return new URL(sanitized, baseUrl).toString();
  } catch {
    return null;
  }
}

export function parseSearchResults(
  html: string,
  baseUrl: string,
  rule: SourceRule,
  keyword = '',
): SearchResult[] {
  const search = rule.search;
  if (!search) {
    return [];
  }
  const $ = load(html);
  const root = $.root();
  const skip = new Set(search.skipNames ?? []);
  const seen = new Set<string>();

  const scored: Array<{ result: SearchResult; score: number }> = [];

  selectAll($, root, search.list).each((_idx, el) => {
    const node = $(el);
    const title = cleanText(readFirst($, node, search.name), search.nameClean);
    if (!title || skip.has(title)) {
      return;
    }

    const rawHref = readLink($, node, search.link ?? search.name);
    const url = resolveUrl(baseUrl, rawHref);
    if (!url || seen.has(url)) {
      return;
    }
    seen.add(url);

    const author = cleanText(
      readFirst($, node, search.author),
      search.authorClean,
    );
    const latest = readFirst($, node, search.latest);

    scored.push({
      result: {
        sourceId: rule.id,
        sourceName: rule.name,
        title,
        author,
        url,
        latestChapter: latest || null,
      },
      score: keyword ? scoreName(keyword, title) : 0,
    });
  });

  if (keyword) {
    scored.sort(
      (a, b) =>
        b.score - a.score || a.result.title.localeCompare(b.result.title, 'zh-CN'),
    );
  }

  return scored.map((item) => item.result);
}

export function resolveTocUrl(rule: SourceRule, bookUrl: string): string {
  const toc = rule.toc;
  const template = toc.url;
  const pattern = toc.idFrom;
  if (!template) {
    return bookUrl;
  }
  if (!pattern) {
    return template.includes('{id}') ? bookUrl : template;
  }
  const match = new RegExp(pattern).exec(bookUrl);
  if (!match?.[1]) {
    return bookUrl;
  }
  return template.replace(/\{id\}/g, match[1]);
}

export function parseBookMeta(
  html: string,
  rule: SourceRule,
  bookUrl?: string,
): BookMeta {
  const book = rule.book ?? {};
  const $ = load(html);
  const root = $.root();

  const title = cleanText(readFirst($, root, book.name), book.nameClean);
  let author = cleanText(readFirst($, root, book.author), book.authorClean);
  author = author.replace(/^作\s*者\s*[:：]\s*/, '').trim();
  const description = readFirst($, root, book.intro);

  const inferredUrl =
    bookUrl ||
    readFirst($, root, [
      "meta[property='og:url']@content",
      "link[rel='canonical']@href",
    ]);

  let tocUrl: string | null = null;
  if (inferredUrl) {
    tocUrl = resolveTocUrl(rule, inferredUrl);
  } else if (rule.toc.url && !rule.toc.url.includes('{id}')) {
    tocUrl = rule.toc.url;
  }

  const rawCategoryText = book.category
    ? cleanText(readFirst($, root, book.category), book.categoryClean) ||
      cleanText(readFirst($, root, "meta[property='og:novel:category']@content"))
    : cleanText(readFirst($, root, "meta[property='og:novel:category']@content"));
  const rawCategory = rawCategoryText || null;
  const category = normalizeCategory(rawCategory);

  const rawStatusText = book.status
    ? cleanText(readFirst($, root, book.status), book.statusClean) ||
      cleanText(readFirst($, root, "meta[property='og:novel:status']@content"))
    : cleanText(readFirst($, root, "meta[property='og:novel:status']@content"));
  const rawStatus = rawStatusText || null;
  const serialStatus = normalizeSerialStatus(rawStatus);

  const rawCover = book.cover
    ? readFirst($, root, book.cover) ||
      readFirst($, root, "meta[property='og:image']@content")
    : readFirst($, root, "meta[property='og:image']@content");
  const coverBase = inferredUrl || rule.homepage;
  const coverUrl = rawCover && coverBase ? resolveUrl(coverBase, rawCover) : null;

  return {
    title,
    author,
    description,
    tocUrl,
    category,
    rawCategory,
    rawStatus,
    serialStatus,
    coverUrl,
  };
}

export function parseTocPage(
  html: string,
  pageUrl: string,
  rule: SourceRule,
): TocPageResult {
  const toc = rule.toc;
  const $ = load(html);
  const root = $.root();

  const chapters: TocChapter[] = [];
  const seen = new Set<string>();
  const titleClean = rule.chapter.titleClean;

  selectAll($, root, toc.list).each((_idx, el) => {
    const node = $(el);
    const rawHref = (node.attr('href') ?? '').trim();
    const title = cleanText(node.text(), titleClean);
    if (!title) {
      return;
    }
    const url = resolveUrl(pageUrl, rawHref);
    if (!url || seen.has(url)) {
      return;
    }
    seen.add(url);
    chapters.push({ title, url });
  });

  const finalChapters =
    toc.skip && toc.skip > 0 ? chapters.slice(toc.skip) : chapters;

  let nextPageUrl: string | null = null;
  if (toc.next) {
    const rawNext = readLink($, root, toc.next);
    nextPageUrl = resolveUrl(pageUrl, rawNext);
  }

  return {
    chapters: finalChapters,
    nextPageUrl,
  };
}

/**
 * Normalizes Unicode homoglyph obfuscation (enclosed/squared/negative-circled
 * Latin letters and Mathematical Bold/Italic/Sans-Serif/Monospace variants)
 * into plain ASCII so ad-line drop regexes match reliably.
 */
export function normalizeForDropMatch(line: string): string {
  let mapped = '';
  for (const ch of line) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x24b6 && cp <= 0x24cf) {
      // Enclosed Latin Capital Letters Ⓐ-Ⓩ
      mapped += String.fromCharCode(0x41 + (cp - 0x24b6));
    } else if (cp >= 0x24d0 && cp <= 0x24e9) {
      // Enclosed Latin Small Letters ⓐ-ⓩ
      mapped += String.fromCharCode(0x61 + (cp - 0x24d0));
    } else if (cp >= 0x1f130 && cp <= 0x1f149) {
      // Squared Latin Capital Letters 🄰-🅉
      mapped += String.fromCharCode(0x41 + (cp - 0x1f130));
    } else if (cp >= 0x1f150 && cp <= 0x1f169) {
      // Negative Circled Latin Capital Letters 🅐-🅩
      mapped += String.fromCharCode(0x41 + (cp - 0x1f150));
    } else if (cp >= 0x1f170 && cp <= 0x1f189) {
      // Negative Squared Latin Capital Letters 🅰-🆉
      mapped += String.fromCharCode(0x41 + (cp - 0x1f170));
    } else {
      mapped += ch;
    }
  }
  return mapped.normalize('NFKC');
}

function compactAsciiForDropMatch(normalized: string): string {
  return normalized
    .replace(/[\u200B-\u200D\uFEFF]+/g, '')
    .replace(/(?<=[\x21-\x7e])\s+(?=[\x21-\x7e])/g, '');
}

function toCaseInsensitiveRegExp(re: RegExp): RegExp {
  return re.ignoreCase ? re : new RegExp(re.source, `${re.flags}i`);
}

export function shouldDropLine(line: string, patterns: RegExp[], title = ''): boolean {
  if (!line) {
    return true;
  }
  if (title && line === title) {
    return true;
  }
  if (patterns.length === 0) {
    return false;
  }
  const normalized = normalizeForDropMatch(line);
  const compact = compactAsciiForDropMatch(normalized);
  return patterns.some((re) => {
    if (re.test(line)) {
      return true;
    }
    const ci = toCaseInsensitiveRegExp(re);
    return ci.test(normalized) || ci.test(compact);
  });
}

export function parseChapterPage(
  html: string,
  pageUrl: string,
  rule: SourceRule,
): ChapterPageResult {
  const chapter = rule.chapter;
  const $ = load(html);
  const root = $.root();

  const removeSelectors = chapter.remove ?? ['script', 'style'];
  for (const sel of removeSelectors) {
    $(sel).remove();
  }

  const title = cleanText(readFirst($, root, chapter.title), chapter.titleClean);
  const contentNode = selectOne($, root, chapter.content);

  if (chapter.missingPatterns && chapter.missingPatterns.length > 0) {
    const rawContainerText = (contentNode ? contentNode.text() : root.text())
      .replace(/\s+/g, ' ')
      .trim();
    if (rawContainerText) {
      for (const pattern of chapter.missingPatterns) {
        const match = new RegExp(pattern, 'i').exec(rawContainerText);
        if (match) {
          return {
            title,
            content: '',
            nextPageUrl: null,
            missingReason: match[0],
          };
        }
      }
    }
  }

  const lines = contentNode
    ? extractParagraphLines($, contentNode, chapter.paragraphs)
    : [];

  const dropPatterns = (chapter.drop ?? []).map((pattern) => new RegExp(pattern, 'i'));
  const kept: string[] = [];
  for (const raw of lines) {
    const line = raw.replace(/[ \t\u00a0]+/g, ' ').trim();
    if (shouldDropLine(line, dropPatterns, title)) {
      continue;
    }
    kept.push(line);
  }

  const content = kept.join('\n\n');

  let nextPageUrl: string | null = null;
  if (chapter.next) {
    const rawNext = readLink($, root, chapter.next);
    const candidate = resolveUrl(pageUrl, rawNext);
    if (candidate && candidate !== pageUrl) {
      const mode = chapter.nextMode ?? 'same-chapter';
      if (mode === 'always') {
        nextPageUrl = candidate;
      } else if (mode === 'same-chapter' && isSameChapter(pageUrl, candidate)) {
        nextPageUrl = candidate;
      }
    }
  }

  return {
    title,
    content,
    nextPageUrl,
  };
}

function stripAttrFromSelector(spec: SelectorSpec): SelectorSpec {
  if (typeof spec === 'string') {
    return splitSelector(spec).css || spec;
  }
  return spec.map((item) => splitSelector(item).css || item);
}

export function parseCatalogPage(
  html: string,
  pageUrl: string,
  feed: CatalogFeedRule,
  source: Pick<SourceRule, 'id' | 'name'>,
): ParsedCatalogPage {
  const $ = load(html);
  const root = $.root();
  const seen = new Set<string>();
  const items: CatalogBookItem[] = [];
  const linkSpec = feed.link ?? stripAttrFromSelector(feed.name);
  const categoryExtractRe = feed.categoryExtract
    ? new RegExp(feed.categoryExtract)
    : null;

  selectAll($, root, feed.list).each((_idx, el) => {
    const row = $(el);
    const title = cleanText(readFirst($, row, feed.name), feed.nameClean);
    if (!title) {
      return;
    }

    const rawHref = readLink($, row, linkSpec);
    const url = resolveUrl(pageUrl, rawHref);
    if (!url || seen.has(url)) {
      return;
    }
    seen.add(url);

    let author = cleanText(readFirst($, row, feed.author), feed.authorClean);
    author = author.replace(/^作\s*者\s*[:：]\s*/, '').trim();

    let extractedCategory = '';
    if (feed.category) {
      const rawCatField = readFirst($, row, feed.category);
      if (rawCatField) {
        if (categoryExtractRe) {
          const match = categoryExtractRe.exec(rawCatField);
          extractedCategory = match?.[1] ?? '';
        } else {
          extractedCategory = rawCatField;
        }
      }
      extractedCategory = cleanText(extractedCategory, feed.categoryClean);
    }
    const rawCategory = extractedCategory || feed.defaultCategory || null;
    const category = normalizeCategory(rawCategory);

    const statusText = feed.status
      ? cleanText(readFirst($, row, feed.status), feed.statusClean)
      : '';
    const rawStatus = statusText || feed.defaultStatus || null;
    const serialStatus = normalizeSerialStatus(rawStatus);

    const latestText = feed.latest ? cleanText(readFirst($, row, feed.latest)) : '';
    const latestChapter = latestText || null;

    items.push({
      sourceId: source.id,
      sourceName: source.name,
      feedKey: feed.key,
      tier: feed.tier,
      title,
      author,
      url,
      normTitle: normalizeBookTitle(title),
      normAuthor: normalizeBookAuthor(author),
      rawCategory,
      category,
      rawStatus,
      serialStatus,
      latestChapter,
    });
  });

  let nextPageUrl: string | null = null;
  if (feed.next) {
    if (feed.nextText) {
      const needle = feed.nextText.trim();
      const candidates = selectAll($, root, feed.next);
      candidates.each((_idx, el) => {
        if (nextPageUrl) {
          return;
        }
        const elNode = $(el);
        const text = elNode.text().replace(/[\s\u00a0]+/g, ' ').trim();
        if (text === needle || text.includes(needle)) {
          const rawHref = (elNode.attr('href') ?? '').trim();
          const resolved = resolveUrl(pageUrl, rawHref);
          if (resolved && resolved !== pageUrl) {
            nextPageUrl = resolved;
          }
        }
      });
    } else {
      const rawNext = readLink($, root, feed.next);
      const resolved = resolveUrl(pageUrl, rawNext);
      if (resolved && resolved !== pageUrl) {
        nextPageUrl = resolved;
      }
    }
  }

  return {
    items,
    nextPageUrl,
  };
}
