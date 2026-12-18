import {
  cleanCharacterAliases,
  cleanCharacterExcerpt,
  cleanCharacterName,
  cleanCharacterNote,
  characterCacheKey,
  positionAtMost,
  resolveCharacterView,
  splitTranslationParagraphs,
  visibleCharacterNotebook,
  type AddCharacterExcerptInput,
  type CharacterGraph,
  type CharacterView,
  type CharacterViewQuery,
  type CreateCharacterCardInput,
  type CreateCharacterLinkInput,
  type NotebookCard,
  type NotebookLink,
  type TextPosition,
  type UpdateCharacterCardInput,
} from '@folio/dto';
import { and, eq } from 'drizzle-orm';
import { getBookChapter, listBookChapters } from '../books/books.service.js';
import { getDb } from '../db/index.js';
import {
  books,
  characterCards,
  characterExcerpts,
  characterLinks,
  readingProgress,
} from '../db/schema.js';
import { AppError } from '../errors.js';

async function ownedBook(userId: string, bookId: string) {
  const [book] = await getDb()
    .select({ id: books.id, title: books.title, chapterCount: books.chapterCount })
    .from(books)
    .where(and(eq(books.id, bookId), eq(books.userId, userId)));
  if (!book) throw AppError.of(404, 'BOOK_NOT_FOUND');
  return book;
}

async function savedProgress(userId: string, bookId: string, chapterCount: number): Promise<TextPosition | null> {
  if (chapterCount <= 0) return null;
  const [progress] = await getDb()
    .select({
      chapterIndex: readingProgress.chapterIndex,
      paragraphIndex: readingProgress.paragraphIndex,
    })
    .from(readingProgress)
    .where(and(eq(readingProgress.userId, userId), eq(readingProgress.bookId, bookId)));
  if (!progress) return null;
  return {
    chapterIndex: Math.min(Math.max(progress.chapterIndex, 0), chapterCount - 1),
    paragraphIndex: progress.paragraphIndex ?? 0,
  };
}

function emptyGraph(bookId: string, title: string): CharacterGraph {
  return {
    bookId,
    title,
    cacheKey: characterCacheKey(bookId, null),
    blocked: 'nothing_read',
    atProgress: false,
    progress: null,
    view: null,
    chapters: [],
    characters: [],
    relations: [],
  };
}

async function notebook(userId: string, bookId: string): Promise<{ cards: NotebookCard[]; links: NotebookLink[] }> {
  const [cards, excerpts, links] = await Promise.all([
    getDb().select().from(characterCards).where(and(
      eq(characterCards.userId, userId),
      eq(characterCards.bookId, bookId),
    )),
    getDb().select().from(characterExcerpts).where(and(
      eq(characterExcerpts.userId, userId),
      eq(characterExcerpts.bookId, bookId),
    )),
    getDb().select().from(characterLinks).where(and(
      eq(characterLinks.userId, userId),
      eq(characterLinks.bookId, bookId),
    )),
  ]);
  const byCard = new Map<string, NotebookCard['excerpts'][number][]>();
  for (const excerpt of excerpts) {
    const list = byCard.get(excerpt.cardId) ?? [];
    list.push({
      id: excerpt.id,
      chapterIndex: excerpt.chapterIndex,
      paragraphIndex: excerpt.paragraphIndex,
      text: excerpt.text,
    });
    byCard.set(excerpt.cardId, list);
  }
  return {
    cards: cards.map((card) => ({
      id: card.id,
      name: card.name,
      aliases: card.aliases ?? [],
      note: card.note,
      excerpts: byCard.get(card.id) ?? [],
    })),
    links: links.map((link) => ({
      id: link.id,
      fromId: link.fromCardId,
      toId: link.toCardId,
      label: link.label,
      note: link.note,
      chapterIndex: link.chapterIndex,
      paragraphIndex: link.paragraphIndex,
    })),
  };
}

export async function getCharacterGraph(
  userId: string,
  bookId: string,
  query: CharacterViewQuery,
): Promise<CharacterGraph> {
  const book = await ownedBook(userId, bookId);
  const progress = await savedProgress(userId, bookId, book.chapterCount);
  if (!progress) return emptyGraph(bookId, book.title);

  const resolved = resolveCharacterView(progress, query);
  const listed = await listBookChapters(userId, bookId);
  const view: CharacterView = {
    ...resolved,
    chapterTitle: listed.chapters.find((chapter) => chapter.index === resolved.chapterIndex)?.title ?? '',
  };
  const stored = await notebook(userId, bookId);
  const visible = visibleCharacterNotebook(stored.cards, stored.links, view);
  return {
    bookId,
    title: book.title,
    cacheKey: characterCacheKey(bookId, view),
    blocked: null,
    atProgress: view.chapterIndex === progress.chapterIndex && view.paragraphIndex === progress.paragraphIndex,
    progress,
    view,
    chapters: listed.chapters
      .filter((chapter) => chapter.index <= view.chapterIndex)
      .map((chapter) => ({ index: chapter.index, title: chapter.title })),
    characters: visible.characters,
    relations: visible.relations,
  };
}

async function requireProgress(userId: string, bookId: string, chapterCount: number): Promise<TextPosition> {
  const progress = await savedProgress(userId, bookId, chapterCount);
  if (!progress) throw AppError.of(400, 'CHARACTER_NOTHING_READ');
  return progress;
}

async function paragraphText(userId: string, bookId: string, chapterIndex: number, paragraphIndex: number): Promise<string> {
  const chapter = await getBookChapter(userId, bookId, chapterIndex);
  const paragraphs = splitTranslationParagraphs(chapter.content, chapter.title);
  const text = paragraphs[paragraphIndex];
  if (text === undefined) throw AppError.of(400, 'CHARACTER_EXCERPT_INVALID');
  return text;
}

async function quoteFromBook(
  userId: string,
  bookId: string,
  progress: TextPosition,
  chapterIndex: number,
  paragraphIndex: number,
  raw: string,
): Promise<string> {
  if (!positionAtMost({ chapterIndex, paragraphIndex }, progress)) {
    throw AppError.of(400, 'CHARACTER_NOT_READ');
  }
  const excerpt = cleanCharacterExcerpt(raw);
  const paragraph = await paragraphText(userId, bookId, chapterIndex, paragraphIndex);
  if (!excerpt || !paragraph.includes(excerpt)) throw AppError.of(400, 'CHARACTER_EXCERPT_INVALID');
  return excerpt;
}

async function requireCard(userId: string, bookId: string, cardId: string) {
  const [card] = await getDb().select().from(characterCards).where(and(
    eq(characterCards.id, cardId),
    eq(characterCards.userId, userId),
    eq(characterCards.bookId, bookId),
  ));
  if (!card) throw AppError.of(404, 'CHARACTER_CARD_NOT_FOUND');
  return card;
}

export async function createCharacterCard(
  userId: string,
  bookId: string,
  input: CreateCharacterCardInput,
  query: CharacterViewQuery,
): Promise<CharacterGraph> {
  const book = await ownedBook(userId, bookId);
  const progress = await requireProgress(userId, bookId, book.chapterCount);
  const name = cleanCharacterName(input.name);
  if (!name) throw AppError.of(400, 'CHARACTER_NAME_INVALID');
  const excerpt = await quoteFromBook(
    userId,
    bookId,
    progress,
    input.chapterIndex,
    input.paragraphIndex,
    input.excerpt,
  );
  const aliases = cleanCharacterAliases(input.aliases ?? [], name);
  const note = cleanCharacterNote(input.note ?? '');
  await getDb().transaction(async (tx) => {
    const [card] = await tx.insert(characterCards).values({
      userId,
      bookId,
      name,
      aliases,
      note,
    }).returning({ id: characterCards.id });
    if (!card) throw AppError.of(500, 'INTERNAL_ERROR');
    await tx.insert(characterExcerpts).values({
      cardId: card.id,
      userId,
      bookId,
      chapterIndex: input.chapterIndex,
      paragraphIndex: input.paragraphIndex,
      text: excerpt,
    });
  });
  return getCharacterGraph(userId, bookId, query);
}

export async function updateCharacterCard(
  userId: string,
  bookId: string,
  cardId: string,
  input: UpdateCharacterCardInput,
  query: CharacterViewQuery,
): Promise<CharacterGraph> {
  await ownedBook(userId, bookId);
  const card = await requireCard(userId, bookId, cardId);
  const name = input.name === undefined ? card.name : cleanCharacterName(input.name);
  if (!name) throw AppError.of(400, 'CHARACTER_NAME_INVALID');
  const aliases = cleanCharacterAliases(input.aliases ?? card.aliases ?? [], name);
  const note = input.note === undefined ? card.note : cleanCharacterNote(input.note);
  await getDb().update(characterCards).set({
    name,
    aliases,
    note,
    updatedAt: new Date(),
  }).where(eq(characterCards.id, card.id));
  return getCharacterGraph(userId, bookId, query);
}

export async function deleteCharacterCard(
  userId: string,
  bookId: string,
  cardId: string,
  query: CharacterViewQuery,
): Promise<CharacterGraph> {
  await ownedBook(userId, bookId);
  const card = await requireCard(userId, bookId, cardId);
  await getDb().delete(characterCards).where(eq(characterCards.id, card.id));
  return getCharacterGraph(userId, bookId, query);
}

export async function addCharacterExcerpt(
  userId: string,
  bookId: string,
  cardId: string,
  input: AddCharacterExcerptInput,
  query: CharacterViewQuery,
): Promise<CharacterGraph> {
  const book = await ownedBook(userId, bookId);
  const progress = await requireProgress(userId, bookId, book.chapterCount);
  const card = await requireCard(userId, bookId, cardId);
  const excerpt = await quoteFromBook(
    userId,
    bookId,
    progress,
    input.chapterIndex,
    input.paragraphIndex,
    input.excerpt,
  );
  const [existing] = await getDb().select({ id: characterExcerpts.id }).from(characterExcerpts).where(and(
    eq(characterExcerpts.cardId, card.id),
    eq(characterExcerpts.chapterIndex, input.chapterIndex),
    eq(characterExcerpts.paragraphIndex, input.paragraphIndex),
    eq(characterExcerpts.text, excerpt),
  ));
  if (!existing) {
    await getDb().insert(characterExcerpts).values({
      cardId: card.id,
      userId,
      bookId,
      chapterIndex: input.chapterIndex,
      paragraphIndex: input.paragraphIndex,
      text: excerpt,
    });
  }
  return getCharacterGraph(userId, bookId, query);
}

export async function deleteCharacterExcerpt(
  userId: string,
  bookId: string,
  cardId: string,
  excerptId: string,
  query: CharacterViewQuery,
): Promise<CharacterGraph> {
  await ownedBook(userId, bookId);
  const card = await requireCard(userId, bookId, cardId);
  const excerpts = await getDb().select({ id: characterExcerpts.id }).from(characterExcerpts).where(
    eq(characterExcerpts.cardId, card.id),
  );
  const target = excerpts.find((excerpt) => excerpt.id === excerptId);
  if (!target) throw AppError.of(404, 'CHARACTER_CARD_NOT_FOUND');
  if (excerpts.length === 1) {
    await getDb().delete(characterCards).where(eq(characterCards.id, card.id));
  } else {
    await getDb().delete(characterExcerpts).where(eq(characterExcerpts.id, target.id));
  }
  return getCharacterGraph(userId, bookId, query);
}

export async function createCharacterLink(
  userId: string,
  bookId: string,
  input: CreateCharacterLinkInput,
  query: CharacterViewQuery,
): Promise<CharacterGraph> {
  const book = await ownedBook(userId, bookId);
  const progress = await requireProgress(userId, bookId, book.chapterCount);
  const label = cleanCharacterName(input.label);
  if (!label || input.fromId === input.toId) throw AppError.of(400, 'CHARACTER_LINK_INVALID');
  const place = resolveCharacterView(progress, query);
  const stored = await notebook(userId, bookId);
  const visible = visibleCharacterNotebook(stored.cards, stored.links, place);
  const ids = new Set(visible.characters.map((character) => character.id));
  if (!ids.has(input.fromId) || !ids.has(input.toId)) throw AppError.of(400, 'CHARACTER_LINK_INVALID');
  const note = cleanCharacterNote(input.note ?? '');
  const existing = stored.links.find((link) =>
    link.fromId === input.fromId
    && link.toId === input.toId
    && link.label === label
    && link.chapterIndex === place.chapterIndex
    && link.paragraphIndex === place.paragraphIndex,
  );
  if (!existing) {
    await getDb().insert(characterLinks).values({
      userId,
      bookId,
      fromCardId: input.fromId,
      toCardId: input.toId,
      label,
      note,
      chapterIndex: place.chapterIndex,
      paragraphIndex: place.paragraphIndex,
    });
  }
  return getCharacterGraph(userId, bookId, query);
}

export async function deleteCharacterLink(
  userId: string,
  bookId: string,
  linkId: string,
  query: CharacterViewQuery,
): Promise<CharacterGraph> {
  await ownedBook(userId, bookId);
  const [link] = await getDb().select({ id: characterLinks.id }).from(characterLinks).where(and(
    eq(characterLinks.id, linkId),
    eq(characterLinks.userId, userId),
    eq(characterLinks.bookId, bookId),
  ));
  if (!link) throw AppError.of(404, 'CHARACTER_CARD_NOT_FOUND');
  await getDb().delete(characterLinks).where(eq(characterLinks.id, link.id));
  return getCharacterGraph(userId, bookId, query);
}
