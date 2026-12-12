import type { SourceSearchError, SourceSearchResponse } from '@folio/dto';
import {
  createAbortError,
  encodeFormBody,
  HttpClient,
  isAbortError,
  type RawHttpTransport,
} from './http-client.js';
import {
  parseBookMeta,
  parseChapterPage,
  parseSearchResults,
  parseTocPage,
  resolveTocUrl,
  scoreName,
  type SearchResult,
  type TocChapter,
} from './parse.js';
import type { SourceRule } from './rules.js';

export const DEFAULT_MAX_TOC_PAGES = 200;
export const DEFAULT_MAX_CHAPTER_PAGES = 30;
export const DEFAULT_PER_SOURCE_RESULTS = 10;

export interface SearchSourcesOptions {
  sourceIds?: string[];
  perSource?: number;
  limit?: number;
  timeout?: number;
  retries?: number;
  budget?: number;
  proxy?: string;
  signal?: AbortSignal;
  transport?: RawHttpTransport;
}

export type SearchSourcesResult = SourceSearchResponse;

export interface FetchBookTocOptions {
  timeout?: number;
  retries?: number;
  budget?: number;
  delay?: number;
  proxy?: string;
  signal?: AbortSignal;
  maxTocPages?: number;
  transport?: RawHttpTransport;
  client?: HttpClient;
}

export interface BookTocResult {
  title: string;
  author: string;
  description: string;
  tocUrl: string;
  chapters: TocChapter[];
}

export interface DownloadProgress {
  totalChapters: number;
  completedChapters: number;
  fetchedChapters: number;
  failedChapters: number;
  currentChapterIndex: number;
  currentChapterTitle: string;
  status: 'fetching-toc' | 'downloading' | 'completed' | 'cancelled';
}

export interface DownloadedChapter {
  index: number;
  title: string;
  url: string;
  content: string;
  status: 'fetched' | 'failed';
  error?: string;
}

export interface DownloadBookOptions {
  maxChapters?: number;
  startIndex?: number;
  concurrency?: number;
  delay?: number;
  timeout?: number;
  retries?: number;
  budget?: number;
  proxy?: string;
  signal?: AbortSignal;
  titleHint?: string;
  authorHint?: string;
  maxTocPages?: number;
  maxChapterPages?: number;
  transport?: RawHttpTransport;
  onProgress?: (progress: DownloadProgress) => void | Promise<void>;
}

export interface DownloadBookResult {
  title: string;
  author: string;
  description: string;
  txtContent: string;
  totalChapters: number;
  fetchedChapters: number;
  failedChapters: number;
  chapters: DownloadedChapter[];
}

function createSourceClient(
  source: SourceRule,
  overrides: {
    timeout?: number;
    retries?: number;
    budget?: number;
    delay?: number;
    proxy?: string;
    transport?: RawHttpTransport;
  } = {},
): HttpClient {
  return new HttpClient({
    proxy: overrides.proxy,
    timeout: overrides.timeout ?? source.timeout,
    delay: overrides.delay ?? source.delay,
    retries: overrides.retries ?? source.retries,
    budget: overrides.budget ?? source.budget,
    encoding: source.encoding,
    headers: source.headers,
    transport: overrides.transport,
  });
}

function buildSearchRequest(
  source: SourceRule,
  keyword: string,
): { method: 'GET' | 'POST'; url: string; data?: Record<string, string> } {
  const { search } = source;
  const method = search.method;
  if (method === 'POST') {
    const data: Record<string, string> = {};
    for (const [key, value] of Object.entries(search.data ?? {})) {
      data[key] = value.replace(/\{keyword\}/g, keyword);
    }
    return {
      method: 'POST',
      url: search.url,
      data,
    };
  }

  const encodedKeyword = source.encoding
    ? encodeFormBody({ k: keyword }, source.encoding).slice(2)
    : encodeURIComponent(keyword);

  return {
    method: 'GET',
    url: search.url.replace(/\{keyword\}/g, encodedKeyword),
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return String(err);
}

export async function searchSources(
  sources: SourceRule[],
  keyword: string,
  options: SearchSourcesOptions = {},
): Promise<SearchSourcesResult> {
  const trimmedKeyword = keyword.trim();
  if (options.signal?.aborted) {
    throw createAbortError(options.signal);
  }

  const selectedIds =
    options.sourceIds && options.sourceIds.length > 0
      ? new Set(options.sourceIds)
      : null;

  const activeSources = sources.filter((source) => {
    if (!source.enabled) {
      return false;
    }
    if (selectedIds && !selectedIds.has(source.id)) {
      return false;
    }
    return true;
  });

  if (activeSources.length === 0 || !trimmedKeyword) {
    return {
      keyword: trimmedKeyword,
      results: [],
      errors: [],
    };
  }

  const perSource = options.perSource ?? DEFAULT_PER_SOURCE_RESULTS;
  const results: SearchResult[] = [];
  const errors: SourceSearchError[] = [];

  await Promise.all(
    activeSources.map(async (source) => {
      const client = createSourceClient(source, {
        timeout: options.timeout,
        retries: options.retries,
        budget: options.budget,
        proxy: options.proxy,
        transport: options.transport,
      });

      try {
        const req = buildSearchRequest(source, trimmedKeyword);
        const html = await client.request(req.url, {
          method: req.method,
          data: req.data,
          referer: source.homepage || req.url,
          signal: options.signal,
        });
        const parsed = parseSearchResults(html, req.url, source, trimmedKeyword);
        const sliced = perSource > 0 ? parsed.slice(0, perSource) : parsed;
        results.push(...sliced);
      } catch (err) {
        if (options.signal?.aborted || isAbortError(err)) {
          throw createAbortError(options.signal);
        }
        errors.push({
          sourceId: source.id,
          sourceName: source.name,
          message: errorMessage(err),
        });
      } finally {
        await client.close();
      }
    }),
  );

  results.sort((a, b) => {
    const scoreDiff =
      scoreName(trimmedKeyword, b.title) - scoreName(trimmedKeyword, a.title);
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    const sourceDiff = a.sourceName.localeCompare(b.sourceName, 'zh-CN');
    if (sourceDiff !== 0) {
      return sourceDiff;
    }
    return a.title.localeCompare(b.title, 'zh-CN');
  });

  const limitedResults =
    options.limit && options.limit > 0
      ? results.slice(0, options.limit)
      : results;

  return {
    keyword: trimmedKeyword,
    results: limitedResults,
    errors,
  };
}

export async function fetchBookToc(
  source: SourceRule,
  bookUrl: string,
  options: FetchBookTocOptions = {},
): Promise<BookTocResult> {
  if (options.signal?.aborted) {
    throw createAbortError(options.signal);
  }

  const ownsClient = !options.client;
  const client =
    options.client ??
    createSourceClient(source, {
      timeout: options.timeout,
      retries: options.retries,
      budget: options.budget,
      delay: options.delay,
      proxy: options.proxy,
      transport: options.transport,
    });

  const maxTocPages = Math.max(1, options.maxTocPages ?? DEFAULT_MAX_TOC_PAGES);

  try {
    const bookHtml = await client.get(bookUrl, {
      referer: source.homepage,
      signal: options.signal,
    });
    const meta = parseBookMeta(bookHtml, source, bookUrl);
    const firstTocUrl = meta.tocUrl ?? resolveTocUrl(source, bookUrl);

    const chapters: TocChapter[] = [];
    const seenPages = new Set<string>();
    const seenChapterUrls = new Set<string>();

    let currentUrl: string | null = firstTocUrl;
    let isFirstPage = true;

    while (
      currentUrl &&
      !seenPages.has(currentUrl) &&
      seenPages.size < maxTocPages
    ) {
      if (options.signal?.aborted) {
        throw createAbortError(options.signal);
      }

      seenPages.add(currentUrl);
      const html: string =
        isFirstPage && currentUrl === bookUrl
          ? bookHtml
          : await client.get(currentUrl, {
              referer: bookUrl,
              signal: options.signal,
            });
      isFirstPage = false;

      const parsed = parseTocPage(html, currentUrl, source);
      for (const chapter of parsed.chapters) {
        if (seenChapterUrls.has(chapter.url)) {
          continue;
        }
        seenChapterUrls.add(chapter.url);
        chapters.push(chapter);
      }

      if (!parsed.nextPageUrl || seenPages.has(parsed.nextPageUrl)) {
        break;
      }
      currentUrl = parsed.nextPageUrl;
    }

    return {
      title: meta.title,
      author: meta.author,
      description: meta.description,
      tocUrl: firstTocUrl,
      chapters,
    };
  } finally {
    if (ownsClient) {
      await client.close();
    }
  }
}

async function fetchFullChapter(
  client: HttpClient,
  source: SourceRule,
  chapterUrl: string,
  fallbackTitle: string,
  maxChapterPages: number,
  signal?: AbortSignal,
): Promise<{ title: string; content: string }> {
  const pages: string[] = [];
  const seen = new Set<string>();
  let title = fallbackTitle;
  let currentUrl: string | null = chapterUrl;

  while (currentUrl && !seen.has(currentUrl) && seen.size < maxChapterPages) {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    seen.add(currentUrl);
    const html = await client.get(currentUrl, {
      referer: chapterUrl,
      signal,
    });
    const parsed = parseChapterPage(html, currentUrl, source);
    if (parsed.title && (title === fallbackTitle || !title)) {
      title = parsed.title;
    }
    if (parsed.content) {
      pages.push(parsed.content);
    }
    if (!parsed.nextPageUrl || seen.has(parsed.nextPageUrl)) {
      break;
    }
    currentUrl = parsed.nextPageUrl;
  }

  if (pages.length === 0) {
    throw new Error(`Empty chapter content: ${chapterUrl}`);
  }

  return {
    title: title || fallbackTitle || '未命名章节',
    content: pages.join('\n\n'),
  };
}

function fallbackTitleFromUrl(bookUrl: string): string {
  try {
    const segments = new URL(bookUrl).pathname
      .split('/')
      .filter((s) => s.length > 0);
    return segments[segments.length - 1] ?? 'Untitled';
  } catch {
    return 'Untitled';
  }
}

export function assembleTxt(
  title: string,
  author: string,
  chapters: DownloadedChapter[],
): string {
  const sections: string[] = [`书名：${title}\n作者：${author}`];
  for (const chapter of chapters) {
    if (chapter.status === 'fetched' && chapter.content) {
      sections.push(`${chapter.title}\n\n${chapter.content}`);
    }
  }
  return `${sections.join('\n\n')}\n`;
}

export async function downloadBook(
  source: SourceRule,
  bookUrl: string,
  options: DownloadBookOptions = {},
): Promise<DownloadBookResult> {
  const signal = options.signal;
  if (signal?.aborted) {
    throw createAbortError(signal);
  }

  const client = createSourceClient(source, {
    timeout: options.timeout,
    retries: options.retries,
    budget: options.budget,
    delay: options.delay,
    proxy: options.proxy,
    transport: options.transport,
  });

  const concurrency = Math.max(
    1,
    Math.floor(options.concurrency ?? source.concurrency ?? 3),
  );
  const maxChapterPages = Math.max(
    1,
    options.maxChapterPages ?? DEFAULT_MAX_CHAPTER_PAGES,
  );

  try {
    await options.onProgress?.({
      totalChapters: 0,
      completedChapters: 0,
      fetchedChapters: 0,
      failedChapters: 0,
      currentChapterIndex: 0,
      currentChapterTitle: '',
      status: 'fetching-toc',
    });

    const toc = await fetchBookToc(source, bookUrl, {
      client,
      maxTocPages: options.maxTocPages,
      signal,
    });

    if (toc.chapters.length === 0) {
      throw new Error(`${source.name}: failed to parse TOC from ${bookUrl}`);
    }

    const startIndex = Math.max(0, Math.floor(options.startIndex ?? 0));
    const endIndex =
      options.maxChapters && options.maxChapters > 0
        ? startIndex + Math.floor(options.maxChapters)
        : toc.chapters.length;
    const targetChapters = toc.chapters.slice(startIndex, endIndex);

    const title = toc.title || options.titleHint || fallbackTitleFromUrl(bookUrl);
    const author = toc.author || options.authorHint || '';
    const description = toc.description || '';

    const results: Array<DownloadedChapter | undefined> = new Array(
      targetChapters.length,
    );
    let nextCursor = 0;
    let fetchedChapters = 0;
    let failedChapters = 0;

    const workerCount = Math.min(concurrency, Math.max(1, targetChapters.length));

    const runWorker = async (): Promise<void> => {
      while (true) {
        if (signal?.aborted) {
          return;
        }
        const localIdx = nextCursor++;
        if (localIdx >= targetChapters.length) {
          return;
        }
        const chapter = targetChapters[localIdx];
        if (!chapter) {
          return;
        }
        const absoluteIdx = startIndex + localIdx;

        try {
          const fetched = await fetchFullChapter(
            client,
            source,
            chapter.url,
            chapter.title,
            maxChapterPages,
            signal,
          );
          if (signal?.aborted) {
            return;
          }
          results[localIdx] = {
            index: absoluteIdx,
            title: fetched.title,
            url: chapter.url,
            content: fetched.content,
            status: 'fetched',
          };
          fetchedChapters += 1;
        } catch (err) {
          if (signal?.aborted || isAbortError(err)) {
            return;
          }
          results[localIdx] = {
            index: absoluteIdx,
            title: chapter.title,
            url: chapter.url,
            content: '',
            status: 'failed',
            error: errorMessage(err),
          };
          failedChapters += 1;
        }

        await options.onProgress?.({
          totalChapters: targetChapters.length,
          completedChapters: fetchedChapters + failedChapters,
          fetchedChapters,
          failedChapters,
          currentChapterIndex: localIdx,
          currentChapterTitle: chapter.title,
          status: 'downloading',
        });
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    if (signal?.aborted) {
      await options.onProgress?.({
        totalChapters: targetChapters.length,
        completedChapters: fetchedChapters + failedChapters,
        fetchedChapters,
        failedChapters,
        currentChapterIndex: Math.max(0, fetchedChapters + failedChapters - 1),
        currentChapterTitle: '',
        status: 'cancelled',
      });
      throw createAbortError(signal);
    }

    const chapters = results.filter(
      (item): item is DownloadedChapter => item !== undefined,
    );
    const txtContent = assembleTxt(title, author, chapters);

    await options.onProgress?.({
      totalChapters: targetChapters.length,
      completedChapters: fetchedChapters + failedChapters,
      fetchedChapters,
      failedChapters,
      currentChapterIndex: Math.max(0, targetChapters.length - 1),
      currentChapterTitle:
        targetChapters[targetChapters.length - 1]?.title ?? '',
      status: 'completed',
    });

    return {
      title,
      author,
      description,
      txtContent,
      totalChapters: targetChapters.length,
      fetchedChapters,
      failedChapters,
      chapters,
    };
  } finally {
    await client.close();
  }
}
