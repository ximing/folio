import {
  cachedGraphMatches,
  characterCacheKey,
  positionAtMost,
  resolveCharacterView,
  type CharacterEdge,
  type CharacterGraph,
  type CharacterProfile,
  type CharacterView,
  type TextPosition,
} from '@folio/dto';

/** Same ceiling the server uses: an earlier chapter is fully read only when progress is already past it. */
export function clientCharacterView(
  progress: TextPosition | null,
  requested: TextPosition | null,
): Pick<CharacterView, 'chapterIndex' | 'paragraphIndex' | 'fullChapter'> | null {
  if (!progress) return null;
  return resolveCharacterView(progress, requested ?? {});
}

/**
 * A saved ceiling can sit past the chapter being opened. A ceiling behind the
 * page on screen is ignored, because that page has already been read.
 */
export function progressForCharacterRequest(
  requested: TextPosition,
  saved: { chapterIndex: number; paragraphIndex?: number } | null,
): TextPosition {
  if (!saved || !Number.isInteger(saved.chapterIndex) || saved.chapterIndex < requested.chapterIndex) {
    return requested;
  }
  const paragraphIndex = Number.isInteger(saved.paragraphIndex) ? saved.paragraphIndex ?? 0 : 0;
  if (saved.chapterIndex === requested.chapterIndex && paragraphIndex < requested.paragraphIndex) {
    return requested;
  }
  return { chapterIndex: saved.chapterIndex, paragraphIndex };
}

/**
 * A stored graph may be shown only for the spoiler boundary it was built for.
 * A later chapter, or a later paragraph in the same chapter, is rejected.
 * A full earlier chapter is allowed when the server marked that chapter as already finished.
 */
export function graphIsSafe(graph: CharacterGraph, requested: TextPosition): boolean {
  const view = graph.view;
  if (!view) return graph.characters.length === 0 && graph.relations.length === 0;
  if (graph.cacheKey !== characterCacheKey(graph.bookId, view)) return false;
  if (view.chapterIndex > requested.chapterIndex) return false;
  if (
    view.chapterIndex === requested.chapterIndex
    && !view.fullChapter
    && view.paragraphIndex > requested.paragraphIndex
  ) {
    return false;
  }
  return true;
}

function mentions(parts: readonly string[], alias: string): boolean {
  const needle = alias.trim();
  return needle.length > 0 && parts.some((part) => part.includes(needle));
}

function scrubCharacter(character: CharacterProfile, ceiling: TextPosition): CharacterProfile | null {
  const introduced = {
    chapterIndex: character.firstChapterIndex,
    paragraphIndex: character.firstParagraphIndex,
  };
  if (!positionAtMost(introduced, ceiling)) return null;
  const summaries = character.summaries.filter((item) => positionAtMost(item, ceiling));
  const excerpts = character.excerpts.filter((item) => positionAtMost(item, ceiling));
  const corpus = [character.name, ...summaries.map((item) => item.text), ...excerpts.map((item) => item.text)];
  return {
    ...character,
    aliases: character.aliases.filter((alias) => mentions(corpus, alias)),
    summaries,
    excerpts,
  };
}

function scrubEdge(edge: CharacterEdge, ceiling: TextPosition, names: Map<string, string>): CharacterEdge | null {
  if (!names.has(edge.fromId) || !names.has(edge.toId)) return null;
  const descriptions = edge.descriptions.filter((item) => positionAtMost(item, ceiling));
  if (descriptions.length === 0) return null;
  return {
    ...edge,
    fromName: names.get(edge.fromId) ?? edge.fromName,
    toName: names.get(edge.toId) ?? edge.toName,
    descriptions,
  };
}

/** Drop facts, aliases and chapter titles that sit past the graph's own view. */
export function scrubGraph(graph: CharacterGraph): CharacterGraph {
  const view = graph.view;
  if (!view) return { ...graph, characters: [], relations: [], chapters: [] };
  const ceiling = { chapterIndex: view.chapterIndex, paragraphIndex: view.paragraphIndex };
  const characters = graph.characters.flatMap((character) => {
    const next = scrubCharacter(character, ceiling);
    return next ? [next] : [];
  });
  const names = new Map(characters.map((character) => [character.id, character.name]));
  return {
    ...graph,
    chapters: graph.chapters.filter((chapter) => chapter.index <= view.chapterIndex),
    characters,
    relations: graph.relations.flatMap((edge) => {
      const next = scrubEdge(edge, ceiling, names);
      return next ? [next] : [];
    }),
  };
}

export function presentGraph(graph: CharacterGraph | null | undefined, requested: TextPosition): CharacterGraph | null {
  if (!graph || !graphIsSafe(graph, requested)) return null;
  const scrubbed = scrubGraph(graph);
  return cachedGraphMatches(scrubbed, graph.cacheKey);
}
