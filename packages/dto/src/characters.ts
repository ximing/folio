import { z } from 'zod';

/** Inclusive paragraph ceiling meaning “the whole chapter already read”. */
export const CHARACTER_FULL_PARAGRAPH = 2_147_483_647;
export const CHARACTER_WINDOW_PARAGRAPHS = 8;
export const CHARACTER_CHUNK_CHARS = 4_000;
export const CHARACTER_PARAGRAPH_CHARS = 6_000;
export const CHARACTER_MAX_CHUNKS_PER_REQUEST = 3;

export interface TextPosition {
  chapterIndex: number;
  paragraphIndex: number;
}

export function positionAtMost(item: TextPosition, ceiling: TextPosition): boolean {
  return item.chapterIndex < ceiling.chapterIndex
    || (item.chapterIndex === ceiling.chapterIndex && item.paragraphIndex <= ceiling.paragraphIndex);
}

export function positionBefore(a: TextPosition, b: TextPosition): boolean {
  return a.chapterIndex < b.chapterIndex
    || (a.chapterIndex === b.chapterIndex && a.paragraphIndex < b.paragraphIndex);
}

export function normCharacterName(name: string): string {
  return name.trim().replace(/\s+/g, '');
}

export function paragraphForExtraction(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return trimmed.length > CHARACTER_PARAGRAPH_CHARS ? trimmed.slice(0, CHARACTER_PARAGRAPH_CHARS) : trimmed;
}

export interface TextChunk {
  chapterIndex: number;
  paragraphStart: number;
  paragraphEnd: number;
  paragraphs: { index: number; text: string }[];
}

/**
 * Windows of already-read paragraphs. Later chapters are omitted.
 * Windows before the ceiling stay put when the reader moves forward; only the tail window shrinks.
 */
export function chunkReadText(
  chapters: readonly { chapterIndex: number; paragraphs: readonly string[] }[],
  ceiling: TextPosition,
): TextChunk[] {
  const chunks: TextChunk[] = [];
  for (const chapter of chapters) {
    if (chapter.chapterIndex > ceiling.chapterIndex) continue;
    const last = chapter.chapterIndex < ceiling.chapterIndex
      ? chapter.paragraphs.length - 1
      : Math.min(ceiling.paragraphIndex, chapter.paragraphs.length - 1);
    if (last < 0) continue;
    for (let windowStart = 0; windowStart <= last; windowStart += CHARACTER_WINDOW_PARAGRAPHS) {
      const windowEnd = Math.min(windowStart + CHARACTER_WINDOW_PARAGRAPHS - 1, last);
      let current: TextChunk | null = null;
      let chars = 0;
      for (let index = windowStart; index <= windowEnd; index += 1) {
        const text = paragraphForExtraction(chapter.paragraphs[index] ?? '');
        if (!text) continue;
        if (current && chars + text.length > CHARACTER_CHUNK_CHARS) {
          chunks.push(current);
          current = null;
          chars = 0;
        }
        if (!current) {
          current = {
            chapterIndex: chapter.chapterIndex,
            paragraphStart: index,
            paragraphEnd: index,
            paragraphs: [],
          };
        }
        current.paragraphs.push({ index, text });
        current.paragraphEnd = index;
        chars += text.length;
      }
      if (current) chunks.push(current);
    }
  }
  return chunks;
}

export interface RawCharacterMention {
  chapterIndex: number;
  paragraphIndex: number;
  name: string;
  aliases: string[];
  summary: string;
  excerpts: { paragraphIndex: number; text: string }[];
}

export interface RawCharacterRelation {
  chapterIndex: number;
  paragraphIndex: number;
  fromName: string;
  toName: string;
  label: string;
  description: string;
  excerpt: string;
}

const sourceSchema = z.object({
  chapterIndex: z.number().int().nonnegative(),
  paragraphIndex: z.number().int().nonnegative(),
  text: z.string(),
});

export const characterProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()),
  firstChapterIndex: z.number().int().nonnegative(),
  firstParagraphIndex: z.number().int().nonnegative(),
  summaries: z.array(sourceSchema),
  excerpts: z.array(sourceSchema),
});
export type CharacterProfile = z.infer<typeof characterProfileSchema>;

export const characterEdgeSchema = z.object({
  id: z.string(),
  fromId: z.string(),
  toId: z.string(),
  fromName: z.string(),
  toName: z.string(),
  label: z.string(),
  descriptions: z.array(z.object({
    chapterIndex: z.number().int().nonnegative(),
    paragraphIndex: z.number().int().nonnegative(),
    text: z.string(),
    excerpt: z.string(),
  })),
});
export type CharacterEdge = z.infer<typeof characterEdgeSchema>;

export const characterViewSchema = z.object({
  chapterIndex: z.number().int().nonnegative(),
  paragraphIndex: z.number().int().nonnegative(),
  fullChapter: z.boolean(),
  chapterTitle: z.string(),
});
export type CharacterView = z.infer<typeof characterViewSchema>;

export const characterGraphSchema = z.object({
  bookId: z.string().uuid(),
  title: z.string(),
  cacheKey: z.string(),
  modelConfigured: z.boolean(),
  blocked: z.enum(['nothing_read', 'model_missing']).nullable(),
  atProgress: z.boolean(),
  progress: z.object({
    chapterIndex: z.number().int().nonnegative(),
    paragraphIndex: z.number().int().nonnegative(),
  }).nullable(),
  view: characterViewSchema.nullable(),
  chapters: z.array(z.object({
    index: z.number().int().nonnegative(),
    title: z.string(),
  })),
  characters: z.array(characterProfileSchema),
  relations: z.array(characterEdgeSchema),
  coveredChunks: z.number().int().nonnegative(),
  remainingChunks: z.number().int().nonnegative(),
  generatedChunks: z.number().int().nonnegative(),
});
export type CharacterGraph = z.infer<typeof characterGraphSchema>;

export const characterViewQuerySchema = z.object({
  chapterIndex: z.coerce.number().int().min(0).optional(),
  paragraphIndex: z.coerce.number().int().min(0).max(CHARACTER_FULL_PARAGRAPH).optional(),
});
export type CharacterViewQuery = z.infer<typeof characterViewQuerySchema>;

export const extractCharactersInputSchema = z.object({
  chapterIndex: z.number().int().min(0).optional(),
  paragraphIndex: z.number().int().min(0).max(CHARACTER_FULL_PARAGRAPH).optional(),
  refresh: z.boolean().optional(),
});
export type ExtractCharactersInput = z.infer<typeof extractCharactersInputSchema>;

/** The same ceiling the server uses for a saved progress and an optional lookback query. */
export function resolveCharacterView(
  progress: TextPosition,
  query: CharacterViewQuery = {},
): { chapterIndex: number; paragraphIndex: number; fullChapter: boolean } {
  let chapterIndex = progress.chapterIndex;
  if (query.chapterIndex !== undefined) {
    chapterIndex = Math.min(Math.max(query.chapterIndex, 0), progress.chapterIndex);
  }
  const fullChapter = chapterIndex < progress.chapterIndex;
  let paragraphIndex = fullChapter ? CHARACTER_FULL_PARAGRAPH : progress.paragraphIndex;
  if (!fullChapter && query.paragraphIndex !== undefined) {
    paragraphIndex = Math.min(Math.max(query.paragraphIndex, 0), progress.paragraphIndex);
  }
  return { chapterIndex, paragraphIndex, fullChapter };
}

export function characterCacheKey(
  bookId: string,
  view: { chapterIndex: number; paragraphIndex: number; fullChapter: boolean } | null,
): string {
  if (!view) return `${bookId}:unread`;
  return `${bookId}:${view.chapterIndex}:${view.paragraphIndex}:${view.fullChapter ? 'full' : 'part'}`;
}

/** Offline UI may show a cached graph only when it was built for this exact spoiler boundary. */
export function cachedGraphMatches<T extends { cacheKey: string }>(cached: T | null | undefined, cacheKey: string): T | null {
  if (!cached || cached.cacheKey !== cacheKey) return null;
  return cached;
}

const IDENTITY_LABELS = new Set(['同一人', '本名']);

export function projectCharacters(
  mentions: readonly RawCharacterMention[],
  relations: readonly RawCharacterRelation[],
  ceiling: TextPosition,
): { characters: CharacterProfile[]; relations: CharacterEdge[] } {
  const visibleMentions = mentions.filter((mention) => positionAtMost(mention, ceiling));
  const visibleRelations = relations.filter((relation) => positionAtMost(relation, ceiling));
  const parent = new Map<string, string>();

  const find = (key: string): string => {
    let root = key;
    while (parent.get(root) !== root) {
      const next = parent.get(root);
      if (!next) return root;
      root = next;
    }
    let cursor = key;
    while (cursor !== root) {
      const next = parent.get(cursor);
      parent.set(cursor, root);
      if (!next || next === cursor) break;
      cursor = next;
    }
    return root;
  };
  const ensure = (name: string): string => {
    const key = normCharacterName(name);
    if (!key) return '';
    if (!parent.has(key)) parent.set(key, key);
    return key;
  };
  const union = (left: string, right: string) => {
    if (!left || !right) return;
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(b, a);
  };

  for (const mention of visibleMentions) {
    const key = ensure(mention.name);
    for (const alias of mention.aliases) union(key, ensure(alias));
  }
  for (const relation of visibleRelations) {
    const from = ensure(relation.fromName);
    const to = ensure(relation.toName);
    if (IDENTITY_LABELS.has(relation.label.trim())) union(from, to);
    else {
      ensure(relation.fromName);
      ensure(relation.toName);
    }
  }

  interface Group {
    name: string;
    position: TextPosition;
    aliases: Set<string>;
    summaries: CharacterProfile['summaries'];
    excerpts: CharacterProfile['excerpts'];
  }
  const groups = new Map<string, Group>();
  const rootOf = (name: string): string => {
    const key = normCharacterName(name);
    if (!key || !parent.has(key)) return '';
    return find(key);
  };
  const groupFor = (name: string, position: TextPosition): Group | null => {
    const root = rootOf(name);
    if (!root) return null;
    const trimmed = name.trim();
    let group = groups.get(root);
    if (!group) {
      group = { name: trimmed, position, aliases: new Set(), summaries: [], excerpts: [] };
      groups.set(root, group);
      return group;
    }
    if (positionBefore(position, group.position)) {
      if (normCharacterName(group.name) !== normCharacterName(trimmed)) group.aliases.add(group.name);
      group.name = trimmed;
      group.position = position;
    } else if (normCharacterName(trimmed) !== normCharacterName(group.name)) {
      group.aliases.add(trimmed);
    }
    return group;
  };

  for (const mention of visibleMentions) {
    const group = groupFor(mention.name, mention);
    if (!group) continue;
    for (const alias of mention.aliases) {
      const trimmed = alias.trim();
      if (trimmed && normCharacterName(trimmed) !== normCharacterName(group.name)) group.aliases.add(trimmed);
    }
    const summary = mention.summary.trim();
    if (summary) {
      group.summaries.push({
        chapterIndex: mention.chapterIndex,
        paragraphIndex: mention.paragraphIndex,
        text: summary,
      });
    }
    for (const excerpt of mention.excerpts) {
      const text = excerpt.text.trim();
      if (!text) continue;
      if (!positionAtMost({ chapterIndex: mention.chapterIndex, paragraphIndex: excerpt.paragraphIndex }, ceiling)) continue;
      group.excerpts.push({
        chapterIndex: mention.chapterIndex,
        paragraphIndex: excerpt.paragraphIndex,
        text,
      });
    }
  }
  for (const relation of visibleRelations) {
    groupFor(relation.fromName, relation);
    groupFor(relation.toName, relation);
  }

  const characters = [...groups.values()]
    .map((group) => ({
      id: normCharacterName(group.name),
      name: group.name,
      aliases: [...group.aliases]
        .filter((alias) => normCharacterName(alias) !== normCharacterName(group.name))
        .sort((a, b) => a.localeCompare(b, 'zh'))
        .slice(0, 12),
      firstChapterIndex: group.position.chapterIndex,
      firstParagraphIndex: group.position.paragraphIndex,
      summaries: group.summaries.slice(0, 12),
      excerpts: group.excerpts.slice(0, 8),
    }))
    .sort((a, b) => {
      if (a.firstChapterIndex !== b.firstChapterIndex) return a.firstChapterIndex - b.firstChapterIndex;
      if (a.firstParagraphIndex !== b.firstParagraphIndex) return a.firstParagraphIndex - b.firstParagraphIndex;
      return a.name.localeCompare(b.name, 'zh');
    });

  const idByName = new Map<string, string>();
  for (const [root, group] of groups) idByName.set(root, normCharacterName(group.name));
  const nameById = new Map(characters.map((character) => [character.id, character.name]));
  const edges = new Map<string, CharacterEdge>();
  for (const relation of visibleRelations) {
    const label = relation.label.trim();
    if (!label || IDENTITY_LABELS.has(label)) continue;
    const fromId = idByName.get(rootOf(relation.fromName)) ?? '';
    const toId = idByName.get(rootOf(relation.toName)) ?? '';
    if (!fromId || !toId || fromId === toId) continue;
    const key = `${fromId}|${toId}|${label}`;
    let edge = edges.get(key);
    if (!edge) {
      edge = {
        id: key,
        fromId,
        toId,
        fromName: nameById.get(fromId) ?? relation.fromName.trim(),
        toName: nameById.get(toId) ?? relation.toName.trim(),
        label,
        descriptions: [],
      };
      edges.set(key, edge);
    }
    edge.descriptions.push({
      chapterIndex: relation.chapterIndex,
      paragraphIndex: relation.paragraphIndex,
      text: relation.description.trim(),
      excerpt: relation.excerpt.trim(),
    });
  }

  return { characters, relations: [...edges.values()] };
}
