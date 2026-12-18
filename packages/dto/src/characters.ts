import { z } from 'zod';

/** Inclusive paragraph ceiling meaning “the whole chapter already read”. */
export const CHARACTER_FULL_PARAGRAPH = 2_147_483_647;
export const CHARACTER_NAME_MAX = 40;
export const CHARACTER_NOTE_MAX = 240;
export const CHARACTER_EXCERPT_MAX = 200;
export const CHARACTER_ALIAS_LIMIT = 8;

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

/** A name the reader typed. Empty and punctuation-only values are unusable. */
export function cleanCharacterName(value: string): string | null {
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 1 || trimmed.length > CHARACTER_NAME_MAX) return null;
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return null;
  return trimmed;
}

export function cleanCharacterAliases(values: readonly string[], name: string): string[] {
  const seen = new Set<string>([normCharacterName(name)]);
  const aliases: string[] = [];
  for (const value of values) {
    const cleaned = cleanCharacterName(value);
    if (!cleaned) continue;
    const key = normCharacterName(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    aliases.push(cleaned);
    if (aliases.length >= CHARACTER_ALIAS_LIMIT) break;
  }
  return aliases;
}

export function cleanCharacterNote(value: string): string {
  return value.trim().slice(0, CHARACTER_NOTE_MAX);
}

/** The highlighted words must be a contiguous piece of one paragraph. */
export function cleanCharacterExcerpt(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > CHARACTER_EXCERPT_MAX) return null;
  return trimmed;
}

const characterExcerptSchema = z.object({
  id: z.string().min(1),
  chapterIndex: z.number().int().nonnegative(),
  paragraphIndex: z.number().int().nonnegative(),
  text: z.string(),
});

export const characterProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  aliases: z.array(z.string()),
  note: z.string(),
  firstChapterIndex: z.number().int().nonnegative(),
  firstParagraphIndex: z.number().int().nonnegative(),
  excerpts: z.array(characterExcerptSchema),
});
export type CharacterProfile = z.infer<typeof characterProfileSchema>;

export const characterEdgeSchema = z.object({
  id: z.string().min(1),
  fromId: z.string().min(1),
  toId: z.string().min(1),
  fromName: z.string(),
  toName: z.string(),
  label: z.string(),
  note: z.string(),
  chapterIndex: z.number().int().nonnegative(),
  paragraphIndex: z.number().int().nonnegative(),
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
  blocked: z.enum(['nothing_read']).nullable(),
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
});
export type CharacterGraph = z.infer<typeof characterGraphSchema>;

export const characterViewQuerySchema = z.object({
  chapterIndex: z.coerce.number().int().min(0).optional(),
  paragraphIndex: z.coerce.number().int().min(0).max(CHARACTER_FULL_PARAGRAPH).optional(),
});
export type CharacterViewQuery = z.infer<typeof characterViewQuerySchema>;

export const createCharacterCardSchema = z.object({
  name: z.string(),
  note: z.string().optional(),
  aliases: z.array(z.string()).max(CHARACTER_ALIAS_LIMIT).optional(),
  chapterIndex: z.number().int().min(0),
  paragraphIndex: z.number().int().min(0),
  excerpt: z.string(),
});
export type CreateCharacterCardInput = z.infer<typeof createCharacterCardSchema>;

export const updateCharacterCardSchema = z.object({
  name: z.string().optional(),
  note: z.string().optional(),
  aliases: z.array(z.string()).max(CHARACTER_ALIAS_LIMIT).optional(),
});
export type UpdateCharacterCardInput = z.infer<typeof updateCharacterCardSchema>;

export const addCharacterExcerptSchema = z.object({
  chapterIndex: z.number().int().min(0),
  paragraphIndex: z.number().int().min(0),
  excerpt: z.string(),
});
export type AddCharacterExcerptInput = z.infer<typeof addCharacterExcerptSchema>;

export const createCharacterLinkSchema = z.object({
  fromId: z.string().uuid(),
  toId: z.string().uuid(),
  label: z.string(),
  note: z.string().optional(),
});
export type CreateCharacterLinkInput = z.infer<typeof createCharacterLinkSchema>;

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

export interface NotebookCard {
  id: string;
  name: string;
  aliases: readonly string[];
  note: string;
  excerpts: readonly {
    id: string;
    chapterIndex: number;
    paragraphIndex: number;
    text: string;
  }[];
}

export interface NotebookLink {
  id: string;
  fromId: string;
  toId: string;
  label: string;
  note: string;
  chapterIndex: number;
  paragraphIndex: number;
}

/** Cards and links the reader has passed. A later highlight stays out of an earlier lookback. */
export function visibleCharacterNotebook(
  cards: readonly NotebookCard[],
  links: readonly NotebookLink[],
  ceiling: TextPosition,
): { characters: CharacterProfile[]; relations: CharacterEdge[] } {
  const characters = cards.flatMap((card) => {
    const excerpts = card.excerpts
      .filter((excerpt) => positionAtMost(excerpt, ceiling))
      .slice()
      .sort((a, b) => {
        if (a.chapterIndex !== b.chapterIndex) return a.chapterIndex - b.chapterIndex;
        if (a.paragraphIndex !== b.paragraphIndex) return a.paragraphIndex - b.paragraphIndex;
        return a.text.localeCompare(b.text, 'zh');
      });
    const first = excerpts[0];
    if (!first) return [];
    return [{
      id: card.id,
      name: card.name,
      aliases: [...card.aliases],
      note: card.note,
      firstChapterIndex: first.chapterIndex,
      firstParagraphIndex: first.paragraphIndex,
      excerpts,
    }];
  }).sort((a, b) => {
    if (a.firstChapterIndex !== b.firstChapterIndex) return a.firstChapterIndex - b.firstChapterIndex;
    if (a.firstParagraphIndex !== b.firstParagraphIndex) return a.firstParagraphIndex - b.firstParagraphIndex;
    return a.name.localeCompare(b.name, 'zh');
  });

  const names = new Map(characters.map((character) => [character.id, character.name]));
  const relations = links.flatMap((link) => {
    if (!positionAtMost(link, ceiling)) return [];
    const fromName = names.get(link.fromId);
    const toName = names.get(link.toId);
    if (!fromName || !toName || link.fromId === link.toId) return [];
    return [{
      id: link.id,
      fromId: link.fromId,
      toId: link.toId,
      fromName,
      toName,
      label: link.label,
      note: link.note,
      chapterIndex: link.chapterIndex,
      paragraphIndex: link.paragraphIndex,
    }];
  });
  return { characters, relations };
}
