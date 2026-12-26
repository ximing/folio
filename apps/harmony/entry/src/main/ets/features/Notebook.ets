interface Position {
  chapterIndex: number
  paragraphIndex: number
}

interface View extends Position {
  fullChapter: boolean
  chapterTitle: string
}

export interface Quote extends Position {
  id: string
  text: string
}

export interface Person {
  id: string
  name: string
  aliases: string[]
  note: string
  excerpts: Quote[]
}

export interface Edge extends Position {
  id: string
  fromId: string
  toId: string
  fromName: string
  toName: string
  label: string
  note: string
}

export interface Graph {
  bookId: string
  cacheKey: string
  view: View | null
  characters: Person[]
  relations: Edge[]
}

export interface CardFields {
  name: string
  note: string
  aliases: string[]
}

export interface QuoteFields extends Position {
  excerpt: string
}

export interface NewCard extends CardFields, QuoteFields {}

export interface LinkFields {
  fromId: string
  toId: string
  label: string
}

function visible(item: Position, at: Position): boolean {
  return item.chapterIndex < at.chapterIndex ||
    (item.chapterIndex === at.chapterIndex && item.paragraphIndex <= at.paragraphIndex)
}

// Reject a mismatched progress snapshot even if a stale local copy exists.
// The service may mark an earlier chapter as fully read when looking back.
export function safeView(graph: Graph, bookId: string, chapter: number, paragraph: number, cached: boolean): boolean {
  if (graph.bookId !== bookId) return false
  const view = graph.view
  if (!view) return !cached && !graph.characters.length && !graph.relations.length
  const key = bookId + ':' + view.chapterIndex + ':' + view.paragraphIndex + (view.fullChapter ? ':full' : ':part')
  if (key !== graph.cacheKey) return false
  if (cached && (view.chapterIndex !== chapter || view.paragraphIndex !== paragraph || view.fullChapter)) return false
  if (chapter >= 0 && (view.chapterIndex > chapter ||
    (view.chapterIndex === chapter && !view.fullChapter && view.paragraphIndex > paragraph))) return false
  return graph.characters.every((p: Person) => p.excerpts.length > 0 &&
    p.excerpts.every((quote: Quote) => visible(quote, view))) &&
    graph.relations.every((edge: Edge) => visible(edge, view))
}

export function aliases(text: string): string[] {
  return text.split(/[,，、]/).map((item: string) => item.trim()).filter((item: string) => item.length > 0)
}

export function quoteFrom(text: string, draft: string): string {
  const quote = draft.trim()
  if (!quote || quote.length > 200 || !text.includes(quote)) throw new Error('请选取当前段落中连续的 1 至 200 个字符')
  return quote
}
