import {
  normCharacterName,
  type RawCharacterMention,
  type RawCharacterRelation,
  type TextChunk,
} from '@folio/dto';
import { z } from 'zod';
import { ModelError } from '../translation/model.js';

const extractedSchema = z.object({
  characters: z.array(z.object({
    name: z.string(),
    aliases: z.array(z.string()).optional(),
    paragraphIndex: z.number(),
    summary: z.string().optional(),
    excerpts: z.array(z.object({
      paragraphIndex: z.number(),
      text: z.string(),
    })).optional(),
  })).optional(),
  relations: z.array(z.object({
    from: z.string(),
    to: z.string(),
    label: z.string().optional(),
    paragraphIndex: z.number(),
    description: z.string().optional(),
    excerpt: z.string().optional(),
  })).optional(),
}).passthrough();

function usableName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 40) return null;
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return null;
  return trimmed;
}

function appears(text: string, name: string): boolean {
  const compact = normCharacterName(name);
  if (!compact) return false;
  return normCharacterName(text).includes(compact);
}

function paragraphText(chunk: TextChunk, index: number): string | undefined {
  return chunk.paragraphs.find((paragraph) => paragraph.index === index)?.text;
}

function textThrough(chunk: TextChunk, paragraphIndex: number): string {
  return chunk.paragraphs
    .filter((paragraph) => paragraph.index <= paragraphIndex)
    .map((paragraph) => paragraph.text)
    .join('\n');
}

function leaksUnseenName(text: string, allowed: string, knownNames: readonly string[]): boolean {
  const compactAllowed = normCharacterName(allowed);
  const compactText = normCharacterName(text);
  return knownNames.some((name) => {
    const compact = normCharacterName(name);
    return compact.length >= 2 && compactText.includes(compact) && !compactAllowed.includes(compact);
  });
}

function excerptFrom(paragraph: string, wanted: string | undefined, name: string): string {
  const trimmed = wanted?.trim() ?? '';
  if (trimmed && paragraph.includes(trimmed)) return [...trimmed].slice(0, 80).join('');
  const index = paragraph.indexOf(name);
  const start = index < 0 ? 0 : Math.max(0, index - 8);
  return [...paragraph.slice(start, start + 80)].slice(0, 80).join('');
}

function parseModelJson(raw: string): z.infer<typeof extractedSchema> {
  const text = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  try {
    return extractedSchema.parse(JSON.parse(text));
  } catch {
    throw new ModelError('人物结果无法解析，请重试。');
  }
}

export function sanitizeCharacterExtraction(
  chunk: TextChunk,
  raw: string,
): { mentions: RawCharacterMention[]; relations: RawCharacterRelation[] } {
  const parsed = parseModelJson(raw);
  const known = [
    ...(parsed.characters ?? []).flatMap((character) => [character.name, ...(character.aliases ?? [])]),
    ...(parsed.relations ?? []).flatMap((relation) => [relation.from, relation.to]),
  ];
  const mentions: RawCharacterMention[] = [];
  for (const character of (parsed.characters ?? []).slice(0, 40)) {
    const name = usableName(character.name);
    const paragraphIndex = character.paragraphIndex;
    if (!name || !Number.isInteger(paragraphIndex)) continue;
    const paragraph = paragraphText(chunk, paragraphIndex);
    if (paragraph === undefined || paragraphIndex < chunk.paragraphStart || paragraphIndex > chunk.paragraphEnd) continue;
    if (!appears(paragraph, name)) continue;
    const allowed = textThrough(chunk, paragraphIndex);
    const aliases: string[] = [];
    const seenAlias = new Set<string>();
    for (const candidate of character.aliases ?? []) {
      const alias = usableName(candidate);
      if (!alias) continue;
      const key = normCharacterName(alias);
      if (!key || key === normCharacterName(name) || seenAlias.has(key)) continue;
      if (!appears(allowed, alias)) continue;
      seenAlias.add(key);
      aliases.push(alias);
      if (aliases.length >= 8) break;
    }
    const summaryRaw = (character.summary ?? '').trim().slice(0, 240);
    const summary = summaryRaw && !leaksUnseenName(summaryRaw, allowed, known) ? summaryRaw : '';
    const excerpts = (character.excerpts ?? []).flatMap((excerpt) => {
      if (!Number.isInteger(excerpt.paragraphIndex) || excerpt.paragraphIndex > paragraphIndex) return [];
      const source = paragraphText(chunk, excerpt.paragraphIndex);
      if (!source) return [];
      const text = excerptFrom(source, excerpt.text, name);
      if (!text) return [];
      if (!appears(text, name) && !source.includes(text)) return [];
      return [{ paragraphIndex: excerpt.paragraphIndex, text }];
    }).slice(0, 4);
    if (excerpts.length === 0) {
      excerpts.push({ paragraphIndex, text: excerptFrom(paragraph, undefined, name) });
    }
    mentions.push({
      chapterIndex: chunk.chapterIndex,
      paragraphIndex,
      name,
      aliases,
      summary,
      excerpts,
    });
  }

  const relations: RawCharacterRelation[] = [];
  for (const relation of (parsed.relations ?? []).slice(0, 30)) {
    const fromName = usableName(relation.from);
    const toName = usableName(relation.to);
    const label = relation.label?.trim().slice(0, 40) ?? '';
    const paragraphIndex = relation.paragraphIndex;
    if (!fromName || !toName || !label || fromName === toName || !Number.isInteger(paragraphIndex)) continue;
    const paragraph = paragraphText(chunk, paragraphIndex);
    if (paragraph === undefined || paragraphIndex < chunk.paragraphStart || paragraphIndex > chunk.paragraphEnd) continue;
    if (!appears(paragraph, fromName) || !appears(paragraph, toName)) continue;
    const allowed = textThrough(chunk, paragraphIndex);
    const descriptionRaw = (relation.description ?? '').trim().slice(0, 240);
    const description = descriptionRaw && !leaksUnseenName(descriptionRaw, allowed, known) ? descriptionRaw : '';
    const excerpt = excerptFrom(paragraph, relation.excerpt, fromName);
    relations.push({
      chapterIndex: chunk.chapterIndex,
      paragraphIndex,
      fromName,
      toName,
      label,
      description,
      excerpt,
    });
  }
  return { mentions, relations };
}
