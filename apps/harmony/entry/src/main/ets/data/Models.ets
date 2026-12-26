/** Mirrors the wire types in packages/dto/src/{user,book}.ts. */
export interface User {
  id: string
  email: string
  displayName: string | null
  avatarUrl?: string | null
  createdAt: string
}

export interface OidcStatus {
  enabled: boolean
  registrationEnabled?: boolean
}

export interface Progress {
  chapterIndex: number
  paragraphIndex?: number
  paragraphOffset?: number
  scrollRatio: number
  updatedAt: string
}

export interface BookSourceLink {
  id: string
  sourceId: string | null
  sourceName: string | null
  sourceUrl: string
  isPrimary: boolean
  lastChapterCount: number | null
  lastSyncedAt: string | null
  createdAt: string
}

export interface Book {
  id: string
  userId: string
  title: string
  author: string
  description: string | null
  format: string
  visibility: string
  fileSizeBytes: number
  wordCount: number
  chapterCount: number
  contentSha256: string
  originalFilename: string | null
  coverKey: string | null
  coverUrl: string | null
  tags: string[]
  category: string | null
  rawCategory: string | null
  categoryLocked: boolean
  serialStatus: string
  missingChapterCount: number
  sourceId: string | null
  sourceUrl: string | null
  lastSyncedAt: string | null
  sources?: BookSourceLink[]
  readingProgress?: Progress | null
  createdAt: string
  updatedAt: string
}

export interface BookList {
  items: Book[]
  total: number
  limit: number
  offset: number
}

export interface TagCount {
  name: string
  count: number
}

export interface CategoryCount {
  category: string
  count: number
}

export interface Chapter {
  bookId: string
  index: number
  title: string
  content: string
  wordCount: number
  prevIndex: number | null
  nextIndex: number | null
  totalChapters: number
}

export interface ChapterSummary {
  index: number
  title: string
  wordCount: number
  byteOffset: number
  byteLength: number
}

export interface ChapterList {
  bookId: string
  total: number
  chapters: ChapterSummary[]
}

export interface Match {
  chapterIndex: number
  chapterTitle: string
  snippet: string
  matchCount: number
}

export interface SearchResponse {
  bookId: string
  query: string
  matches: Match[]
  totalMatches: number
  truncated: boolean
}
