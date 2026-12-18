import {
  CHARACTER_FULL_PARAGRAPH,
  cachedGraphMatches,
  characterCacheKey,
  characterGraphSchema,
  resolveCharacterView,
  positionAtMost,
  type CharacterGraph,
  type CharacterViewQuery,
  type ExtractCharactersInput,
  type TextPosition,
} from '@folio/dto';
import type { KeyValueStore } from './reading-log.js';

export function characterQueryFromParams(params: URLSearchParams): CharacterViewQuery {
  const query: CharacterViewQuery = {};
  const chapter = params.get('chapter');
  const paragraph = params.get('paragraph');
  if (chapter !== null && /^\d+$/.test(chapter)) query.chapterIndex = Number(chapter);
  if (paragraph !== null && /^\d+$/.test(paragraph)) query.paragraphIndex = Number(paragraph);
  return query;
}

export function characterQueryKey(query: CharacterViewQuery): string {
  return `${query.chapterIndex ?? 'progress'}:${query.paragraphIndex ?? 'progress'}`;
}

/** The request sent to the model route. It never includes chapter text. */
export function extractInput(query: CharacterViewQuery, refresh = false): ExtractCharactersInput {
  const input: ExtractCharactersInput = {};
  if (query.chapterIndex !== undefined) input.chapterIndex = query.chapterIndex;
  if (query.paragraphIndex !== undefined) input.paragraphIndex = query.paragraphIndex;
  if (refresh) input.refresh = true;
  return input;
}

function ceilingOf(graph: CharacterGraph): TextPosition | null {
  if (!graph.view) return null;
  return {
    chapterIndex: graph.view.chapterIndex,
    paragraphIndex: graph.view.fullChapter ? CHARACTER_FULL_PARAGRAPH : graph.view.paragraphIndex,
  };
}

/**
 * Reject a payload whose sources sit past the view it claims.
 * Aliases have no positions of their own, so one late source hides the whole graph.
 */
export function graphWithinCeiling(graph: CharacterGraph): CharacterGraph | null {
  if (!cachedGraphMatches(graph, characterCacheKey(graph.bookId, graph.view))) return null;
  const ceiling = ceilingOf(graph);
  if (!ceiling) {
    return graph.characters.length === 0 && graph.relations.length === 0 ? graph : null;
  }
  for (const character of graph.characters) {
    const introduced = {
      chapterIndex: character.firstChapterIndex,
      paragraphIndex: character.firstParagraphIndex,
    };
    if (!positionAtMost(introduced, ceiling)) return null;
    for (const source of [...character.summaries, ...character.excerpts]) {
      if (!positionAtMost(source, ceiling)) return null;
    }
  }
  for (const relation of graph.relations) {
    for (const source of relation.descriptions) {
      if (!positionAtMost(source, ceiling)) return null;
    }
  }
  return graph;
}

interface CharacterCacheFile {
  userId: string;
  bookId: string;
  entries: Record<string, { savedAt: string; graph: CharacterGraph }>;
}

function cacheKey(userId: string, bookId: string): string {
  return `folio.web.characters.v1:${userId}:${bookId}`;
}

function readFile(store: KeyValueStore, userId: string, bookId: string): CharacterCacheFile {
  const empty = { userId, bookId, entries: {} };
  const raw = store.getItem(cacheKey(userId, bookId));
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as CharacterCacheFile;
    if (parsed.userId !== userId || parsed.bookId !== bookId || !parsed.entries) return empty;
    return parsed;
  } catch {
    return empty;
  }
}

export function saveCharacterGraph(
  userId: string,
  bookId: string,
  query: CharacterViewQuery,
  graph: CharacterGraph,
  store: KeyValueStore,
): void {
  const safe = graphWithinCeiling(graph);
  if (!safe || safe.bookId !== bookId) return;
  const file = readFile(store, userId, bookId);
  file.entries[characterQueryKey(query)] = { savedAt: new Date().toISOString(), graph: safe };
  const entries = Object.entries(file.entries)
    .sort((a, b) => a[1].savedAt.localeCompare(b[1].savedAt))
    .slice(-12);
  file.entries = Object.fromEntries(entries);
  try {
    store.setItem(cacheKey(userId, bookId), JSON.stringify(file));
  } catch {
    // Ignore quota errors. The next successful response can be cached again.
  }
}

function knownProgress(query: CharacterViewQuery, progress: TextPosition | null): TextPosition | null {
  if (progress) return progress;
  if (query.chapterIndex === undefined) return null;
  return { chapterIndex: query.chapterIndex, paragraphIndex: query.paragraphIndex ?? 0 };
}

export function loadCharacterGraph(
  userId: string,
  bookId: string,
  query: CharacterViewQuery,
  store: KeyValueStore,
  progress: TextPosition | null = null,
): CharacterGraph | null {
  const entry = readFile(store, userId, bookId).entries[characterQueryKey(query)];
  if (!entry) return null;
  const parsed = characterGraphSchema.safeParse(entry.graph);
  if (!parsed.success) return null;
  const ceiling = knownProgress(query, progress);
  if (!ceiling) return null;
  const view = resolveCharacterView(ceiling, query);
  if (parsed.data.cacheKey !== characterCacheKey(bookId, view)) return null;
  return graphWithinCeiling(parsed.data);
}

export interface GraphPoint {
  id: string;
  x: number;
  y: number;
}

export function layoutCharacters(ids: readonly string[], width: number, height: number): GraphPoint[] {
  if (ids.length === 0) return [];
  if (ids.length === 1) return [{ id: ids[0]!, x: width / 2, y: height / 2 }];
  const radius = Math.max(48, Math.min(width, height) / 2 - 56);
  return ids.map((id, index) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / ids.length;
    return {
      id,
      x: width / 2 + radius * Math.cos(angle),
      y: height / 2 + radius * Math.sin(angle),
    };
  });
}

export function filterCharacterGraph(graph: CharacterGraph, query: string): CharacterGraph {
  const needle = query.trim().toLocaleLowerCase('zh-CN');
  if (!needle) return graph;
  const characters = graph.characters.filter((character) =>
    character.name.toLocaleLowerCase('zh-CN').includes(needle)
    || character.aliases.some((alias) => alias.toLocaleLowerCase('zh-CN').includes(needle)),
  );
  const ids = new Set(characters.map((character) => character.id));
  return {
    ...graph,
    characters,
    relations: graph.relations.filter((relation) => ids.has(relation.fromId) && ids.has(relation.toId)),
  };
}

const CHARACTER_OUTCOMES = new Set([
  'CHARACTER_MODEL_FAILED',
  'CHARACTER_MODEL_MISSING',
  'CHARACTER_NOTHING_READ',
]);

export function isNetworkFailure(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return false;
}

/** A gateway or transport failure. A character-model 502 is a finished answer, not an outage. */
export function isServiceOutage(error: unknown): boolean {
  if (isNetworkFailure(error)) return true;
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  const code = (error as { code?: unknown }).code;
  if (typeof status !== 'number' || status < 502) return false;
  return typeof code !== 'string' || !CHARACTER_OUTCOMES.has(code);
}
