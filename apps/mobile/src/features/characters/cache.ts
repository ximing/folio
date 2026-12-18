import { cachedGraphMatches, characterCacheKey, type CharacterGraph, type TextPosition } from '@folio/dto';
import { clientCharacterView, presentGraph, scrubGraph } from './boundary.js';

export interface CharacterCacheFile {
  graphs: CharacterGraph[];
}

export function emptyCharacterCache(): CharacterCacheFile {
  return { graphs: [] };
}

export function characterStoreKey(userId: string): string {
  return `folio.characters.graphs.v1.${userId}`;
}

export function characterProgressKey(userId: string, bookId: string): string {
  return `folio.characters.progress.v1.${userId}.${bookId}`;
}

export function parseCharacterProgress(raw: string | null): TextPosition | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const chapterIndex = (parsed as { chapterIndex?: unknown }).chapterIndex;
    const paragraphIndex = (parsed as { paragraphIndex?: unknown }).paragraphIndex;
    if (!Number.isInteger(chapterIndex) || (chapterIndex as number) < 0) return null;
    if (!Number.isInteger(paragraphIndex) || (paragraphIndex as number) < 0) return null;
    return { chapterIndex: chapterIndex as number, paragraphIndex: paragraphIndex as number };
  } catch {
    return null;
  }
}

export function parseCharacterCache(raw: string | null): CharacterCacheFile {
  if (!raw) return emptyCharacterCache();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as { graphs?: unknown }).graphs)) {
      return emptyCharacterCache();
    }
    const graphs = (parsed as { graphs: unknown[] }).graphs.flatMap((item) => {
      if (typeof item !== 'object' || item === null) return [];
      const graph = item as CharacterGraph;
      if (!graph.view || graph.cacheKey !== characterCacheKey(graph.bookId, graph.view)) return [];
      return [scrubGraph(graph)];
    });
    return { graphs };
  } catch {
    return emptyCharacterCache();
  }
}

export function rememberGraph(file: CharacterCacheFile, graph: CharacterGraph): CharacterCacheFile {
  if (!graph.view || graph.cacheKey !== characterCacheKey(graph.bookId, graph.view)) return file;
  const safe = scrubGraph(graph);
  const graphs = file.graphs.filter((item) => item.cacheKey !== safe.cacheKey);
  graphs.push(safe);
  return { graphs: graphs.slice(-40) };
}

/** Exact boundary only. A graph built for a later paragraph or chapter stays unused. */
export function recallGraph(
  file: CharacterCacheFile,
  bookId: string,
  progress: TextPosition | null,
  requested: TextPosition,
): CharacterGraph | null {
  const view = clientCharacterView(progress, requested);
  if (!view) return null;
  const key = characterCacheKey(bookId, view);
  const found = file.graphs.find((item) => item.bookId === bookId && item.cacheKey === key);
  return presentGraph(cachedGraphMatches(found, key), requested);
}
