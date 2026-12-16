import {
  chapterFingerprint, joinTranslationParts, MAX_TRANSLATION_CHARS, MAX_TRANSLATION_SEGMENTS,
  translationSegments, type CachedTranslations, type ChapterDetail, type TranslationDirection,
} from '@folio/dto';
import type { FolioClient } from './client.js';

type Segments = ReturnType<typeof translationSegments>;
type Translate = Pick<FolioClient, 'translateBatch'>;

export interface TranslationProgress extends CachedTranslations {
  completed: number;
  total: number;
  pending: boolean;
}

interface ChapterOptions {
  client: Translate & Pick<FolioClient, 'getCachedTranslations'>;
  chapter: ChapterDetail;
  direction: TranslationDirection;
  initial?: CachedTranslations;
  signal: AbortSignal;
  onProgress: (progress: TranslationProgress) => void;
  onError: (error: unknown) => void;
}

function batch(segments: Segments, start: number, end: number) {
  const paragraphs: string[] = [];
  let length = 0;
  for (let i = start; i < end && paragraphs.length < MAX_TRANSLATION_SEGMENTS; i++) {
    const { text } = segments[i]!;
    if (length + text.length > MAX_TRANSLATION_CHARS) break;
    length += text.length;
    paragraphs.push(text);
  }
  return paragraphs;
}

async function request(client: Translate, chapter: ChapterDetail, direction: TranslationDirection,
  signal: AbortSignal, start: number, paragraphs: string[], cacheKey?: string) {
  const { sourceLanguage, targetLanguage } = direction;
  const { translations } = await client.translateBatch(chapter.bookId, chapter.index, {
    start, paragraphs, sourceLanguage, targetLanguage, ...(cacheKey && { cacheKey }),
  }, signal);
  if (!Array.isArray(translations) || translations.length !== paragraphs.length ||
      translations.some(line => typeof line !== 'string' || !line.trim())) {
    throw new Error('译文段落不完整，请重试');
  }
  return translations.map(t => t.trim());
}

// Only focus() from a mounted reader can start work. Chapter prefetch never
// constructs a queue. Reprioritize between requests without discarding a paid batch.
export function createChapterTranslator(options: ChapterOptions) {
  const { client, chapter, signal, direction, onProgress, onError, initial } = options;
  const segments = translationSegments(chapter.content, chapter.title);
  const starts: number[] = [];
  segments.forEach(({ paragraph }, i) => { starts[paragraph] ??= i; });
  const total = starts.length;
  starts.push(segments.length);
  let lines: (string | null)[] = Array(total).fill(null);
  let key = '';
  let first = -1;
  let last = -1;
  let running = false;
  let failed = false;
  let hydrated = false;
  let initialized = false;
  const partial = new Map<number, string[]>();

  function emit(pending: boolean) {
    if (!signal.aborted) onProgress({
      lines: lines.slice(), total, completed: lines.filter(Boolean).length, pending, cacheKey: key,
    });
  }

  function valid(cache: CachedTranslations) {
    return !!cache.cacheKey && Array.isArray(cache.lines) && cache.lines.length === total &&
      cache.lines.every(line => line === null || (typeof line === 'string' && line.trim().length > 0));
  }

  function next() {
    let p = first;
    while (p < total && lines[p]) p++;
    return p;
  }

  async function pump() {
    if (first < 0 || running || failed || signal.aborted) return;
    running = true;
    try {
      if (!initialized) {
        initialized = true;
        if (initial && valid(initial)) {
          key = initial.cacheKey;
          lines = initial.lines.slice();
        }
        emit(next() < total);
      }
      if (!total || signal.aborted) return;
      if (!hydrated) {
        const cached = await client.getCachedTranslations(chapter.bookId, chapter.index, {
          sourceLanguage: direction.sourceLanguage, targetLanguage: direction.targetLanguage,
          chapterFingerprint: chapterFingerprint(chapter.content, chapter.title),
        }, signal);
        if (signal.aborted) return;
        if (!valid(cached)) throw new Error('译文缓存与本章不匹配，请刷新后重试');
        if (key !== cached.cacheKey) partial.clear();
        lines = cached.lines.map((line, i) => line ?? (key === cached.cacheKey ? lines[i]! : null));
        key = cached.cacheKey;
        hydrated = true;
        emit(next() < total);
      }
      let resume = next() < total;
      while (resume && !signal.aborted) {
        const p = next();
        if (p === total) break;
        // Limit the first response to the visible span. Don't include cached
        // gaps or skipped passages in a subsequent model request.
        const limit = p <= last ? last + 1 : total;
        const start = starts[p]! + (partial.get(p)?.length ?? 0);
        let end = p + 1;
        while (end < limit && end - p < MAX_TRANSLATION_SEGMENTS && !lines[end] && !partial.has(end)) end++;
        const texts = batch(segments, start, starts[end]!);
        const result = await request(client, chapter, direction, signal, start, texts, key);
        if (signal.aborted) return;
        result.forEach((value, i) => {
          const index = segments[start + i]!.paragraph;
          const parts = partial.get(index) ?? [];
          parts.push(value);
          if (start + i + 1 === starts[index + 1]) {
            lines[index] = joinTranslationParts(parts, direction.targetLanguage);
            partial.delete(index);
          } else partial.set(index, parts);
        });
        resume = next() < total;
        emit(resume);
      }
    } catch (error) {
      if (!signal.aborted) {
        failed = true;
        hydrated = false;
        emit(false);
        onError(error);
      }
    } finally {
      running = false;
    }
  }

  return {
    focus(from: number, to = from) {
      if (signal.aborted || !Number.isFinite(from) || from < 0) return;
      first = Math.max(0, Math.min(Math.trunc(from), total - 1));
      last = Math.max(first, Math.min(total - 1, Number.isFinite(to) ? Math.trunc(to) : first));
      if (!running && !failed && hydrated && next() < total) emit(true);
      void pump();
    },
    retry() {
      if (!failed) return;
      failed = false;
      emit(true);
      void pump();
    },
  };
}

// Preserve the original sequential helper for older SDK callers.
export async function translateChapterParagraphs(
  client: Translate, chapter: ChapterDetail, direction: TranslationDirection, signal: AbortSignal,
  onProgress?: (translated: string[], total: number) => void,
): Promise<string[]> {
  const segments = translationSegments(chapter.content, chapter.title);
  const total = (segments.at(-1)?.paragraph ?? -1) + 1;
  const translated: string[] = [];
  const partial: string[] = [];
  const check = () => {
    if (signal.aborted) throw Object.assign(new Error('已取消翻译'), { name: 'AbortError' });
  };
  for (let start = 0; start < segments.length;) {
    check();
    const texts = batch(segments, start, segments.length);
    const result = await request(client, chapter, direction, signal, start, texts);
    check();
    for (const text of result) {
      partial.push(text);
      start++;
      if (segments[start]?.paragraph !== segments[start - 1]!.paragraph) {
        translated.push(joinTranslationParts(partial, direction.targetLanguage));
        partial.length = 0;
      }
    }
    onProgress?.([...translated], total);
  }
  return translated;
}
