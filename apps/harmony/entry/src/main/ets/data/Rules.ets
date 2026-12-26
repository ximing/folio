import { Book, ChapterList, ChapterSummary, Match, Progress } from './Models'

// Accept an origin only. In particular, a URL containing credentials must never
// be displayed as a server name or used as the origin of a bearer request.
export function normalizeBase(input: string): string {
  const value = input.trim().replace(/\/+$/, '')
  const match = /^https:\/\/([a-z0-9.-]+|\[[a-f0-9:]+\])(?::([0-9]{1,5}))?$/i.exec(value)
  if (!match || (match[2] && (Number(match[2]) === 0 || Number(match[2]) > 65535))) {
    throw new Error('请输入 HTTPS 服务器地址，例如 https://folio.aimo.plus')
  }
  const port = Number(match[2])
  return 'https://' + match[1].toLowerCase() + (port && port !== 443 ? ':' + port : '')
}

export function checkBookId(id: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('书籍编号无效')
  }
  return id
}

export function checkRevision(book: Book, index: ChapterList): void {
  checkBookId(book.id)
  if (!/^[a-f0-9]{64}$/.test(book.contentSha256) ||
    index.bookId !== book.id || index.total !== book.chapterCount || index.chapters.length !== index.total ||
    !Number.isSafeInteger(book.fileSizeBytes) || book.fileSizeBytes <= 0) {
    throw new Error('书籍已更新，请刷新书架后重试')
  }
  for (let i = 0; i < index.total; i++) {
    const item = index.chapters[i]
    if (item.index !== i || !Number.isSafeInteger(item.byteOffset) || !Number.isSafeInteger(item.byteLength) ||
      item.byteOffset < 0 || item.byteLength < 0 || item.byteOffset + item.byteLength > book.fileSizeBytes) {
      throw new Error('离线目录与正文不匹配')
    }
  }
}

export function newer(local: Progress | null, remote?: Progress | null): Progress | null {
  if (!local) return remote ?? null
  return remote && Date.parse(remote.updatedAt) >= Date.parse(local.updatedAt) ? remote : local
}

// Keep case folding, non-overlapping hits and excerpt radius consistent with
// apps/server/src/books/inbook-search.ts. Offsets are bytes until UTF-8 decoding.
export function matchText(item: ChapterSummary, text: string, query: string): Match | null {
  const needle = query.trim().toLowerCase()
  if (!needle) return null
  const lower = text.toLowerCase()
  const first = lower.indexOf(needle)
  if (first < 0) return null
  let count = 0
  let pos = first
  while (pos >= 0) {
    count++
    pos = lower.indexOf(needle, pos + needle.length)
  }
  const start = Math.max(0, first - 45)
  const end = Math.min(text.length, first + needle.length + 45)
  const snippet = (start > 0 ? '…' : '') +
    text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '')
  return { chapterIndex: item.index, chapterTitle: item.title, snippet: snippet, matchCount: count }
}

// Only manual entry can omit the scheme. Stored origins and OIDC callbacks
// still pass through normalizeBase without any repair.
export function loginOrigin(input: string): string {
  const value = input.trim()
  return normalizeBase(value.includes('://') ? value : 'https://' + value)
}

export function registrationProblem(password: string, confirmation: string, displayName: string): string {
  if (displayName.trim().length > 64) return '昵称最多 64 个字符'
  if (password.length < 8 || password.length > 128) return '密码长度应为 8 到 128 个字符'
  if (password !== confirmation) return '两次输入的密码不一致'
  return ''
}
