import { Book, CategoryCount, TagCount } from '../data/Models'

export const PAGE_SIZE = 24
export const SORTS: string[] = ['last_read_desc', 'updated_desc', 'created_desc', 'title_asc']
export const SORT_NAMES: string[] = ['最近阅读', '最近更新', '新书优先', '书名排序']
export const STATUSES: string[] = ['', 'ongoing', 'completed', 'unknown']
export const STATUS_NAMES: string[] = ['全部', '连载', '完结', '未标记']
export const CATEGORIES: string[] = ['玄幻奇幻', '仙侠修真', '都市现实', '科幻未来', '历史军事',
  '悬疑灵异', '游戏竞技', '武侠', '轻小说', '言情女频', '传统文学', '其他']

export function percent(book: Book): number {
  const p = book.readingProgress
  if (!p || !book.chapterCount) return 0
  return Math.max(0, Math.min(100, Math.round((p.chapterIndex + p.scrollRatio) * 100 / book.chapterCount)))
}

export function meta(book: Book): string {
  const words = book.wordCount < 10000 ? book.wordCount + ' 字' : Math.round(book.wordCount / 1000) / 10 + ' 万字'
  return book.chapterCount + ' 章   ·   ' + words
}

export function recentLabel(book: Book, now: number = Date.now()): string {
  const date = book.readingProgress?.updatedAt || book.updatedAt
  const delta = Math.max(0, now - Date.parse(date))
  if (!Number.isFinite(delta)) return ''
  if (delta < 60000) return '刚刚'
  if (delta < 3600000) return Math.floor(delta / 60000) + ' 分钟前'
  if (delta < 86400000) return Math.floor(delta / 3600000) + ' 小时前'
  if (delta < 604800000) return Math.floor(delta / 86400000) + ' 天前'
  return fileDate(date).slice(0, 10)
}

export function recentBook(books: Book[]): Book | null {
  let recent: Book | null = null
  for (const book of books) {
    if (book.readingProgress && (!recent || book.readingProgress.updatedAt > (recent.readingProgress?.updatedAt ?? ''))) {
      recent = book
    }
  }
  return recent
}

export function mergeTags(tags: string[], draft: string): string[] {
  const merged = tags.slice()
  const seen = new Set<string>(merged.map((tag: string) => tag.toLowerCase()))
  for (const part of draft.split(/[,，、;；\n]+/)) {
    const tag = part.trim()
    if (!tag || seen.has(tag.toLowerCase())) continue
    if (tag.length > 32) throw new Error('每个标签最多 32 个字符')
    if (merged.length >= 20) throw new Error('每本书最多添加 20 个标签')
    merged.push(tag)
    seen.add(tag.toLowerCase())
  }
  return merged
}

export function bytes(size: number): string {
  return size < 1048576 ? Math.ceil(size / 1024) + ' KB' : (size / 1048576).toFixed(1) + ' MB'
}

export function coverColor(title: string): string {
  const colors = ['#235748', '#914C38', '#253C56', '#795528', '#554365', '#42553E', '#863F4E',
    '#31606B', '#77594D', '#415169', '#495847', '#6C3949', '#4E505F']
  let hash = 0
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) | 0
  return colors[Math.abs(hash) % colors.length]
}

export function splitWidth(width: number): number {
  if (width < 680) return 0
  return Math.min(440, Math.max(308, Math.round(width * 0.39)))
}

export function columns(width: number): number {
  return Math.max(2, Math.min(8, Math.floor((width - 18) / 106)))
}

export function callbackCode(uri: string): string {
  const prefix = 'folio://auth/callback?'
  if (!uri.startsWith(prefix)) return ''
  const fields = uri.substring(prefix.length).split('&')
  if (fields.length !== 1 || !fields[0].startsWith('code=')) return ''
  const code = fields[0].substring(5)
  return /^[\w-]{16,256}$/.test(code) ? code : ''
}

export class ShelfFilter {
  q: string = ''
  status: string = ''
  category: string = ''
  tag: string = ''
  sort: number = 0
  missing: boolean = false

  filtered(): boolean {
    return !!(this.q || this.status || this.category || this.tag || this.missing)
  }

  copy(): ShelfFilter {
    const next = new ShelfFilter()
    next.q = this.q
    next.status = this.status
    next.category = this.category
    next.tag = this.tag
    next.sort = this.sort
    next.missing = this.missing
    return next
  }

  path(page: number): string {
    let path = '/api/books?limit=' + PAGE_SIZE + '&offset=' + page * PAGE_SIZE + '&sort=' + SORTS[this.sort]
    if (this.q) path += '&q=' + encodeURIComponent(this.q)
    if (this.status) path += '&serialStatus=' + this.status
    if (this.category) path += '&category=' + encodeURIComponent(this.category)
    if (this.tag) path += '&tag=' + encodeURIComponent(this.tag)
    if (this.missing) path += '&hasMissingChapters=true'
    return path
  }

  local(books: Book[]): Book[] {
    const needle = this.q.toLowerCase()
    return books.filter((book: Book) =>
      (!needle || [book.title, book.author, book.description ?? '', book.tags.join(' ')]
        .join('\n').toLowerCase().includes(needle)) &&
      (!this.status || book.serialStatus === this.status) &&
      (!this.category || (book.category ?? 'uncategorized') === this.category) &&
      (!this.tag || book.tags.some((tag: string) => tag.toLowerCase() === this.tag.toLowerCase())) &&
      (!this.missing || book.missingChapterCount > 0)
    ).sort((a: Book, b: Book): number => {
      if (this.sort === 3) return a.title.localeCompare(b.title)
      if (this.sort === 2) return b.createdAt.localeCompare(a.createdAt)
      if (this.sort === 1) return b.updatedAt.localeCompare(a.updatedAt)
      return (b.readingProgress?.updatedAt ?? '').localeCompare(a.readingProgress?.updatedAt ?? '')
    })
  }
}

// A newly added or recently read book can move across the offset boundary
// while a request is in flight. Keep the existing order and use a unique id.
export function appendBooks(current: Book[], page: Book[]): Book[] {
  const seen = new Set<string>(current.map((item: Book) => item.id))
  const books = current.slice()
  for (const book of page) {
    if (!seen.has(book.id)) {
      seen.add(book.id)
      books.push(book)
    }
  }
  return books
}

export function shelfRows(books: Book[], perRow: number): Book[][] {
  const rows: Book[][] = []
  for (let i = 0; i < books.length; i += perRow) rows.push(books.slice(i, i + perRow))
  return rows
}

export function localTags(books: Book[]): TagCount[] {
  const counts = new Map<string, TagCount>()
  for (const book of books) {
    for (const name of book.tags) {
      const key = name.toLowerCase()
      const existing = counts.get(key)
      if (existing) existing.count++
      else counts.set(key, { name: name, count: 1 })
    }
  }
  const items = Array.from(counts.values())
  return items.sort((a: TagCount, b: TagCount) => b.count - a.count || a.name.localeCompare(b.name))
}

export function matchTags(tags: TagCount[], keyword: string): TagCount[] {
  const query = keyword.trim().toLowerCase()
  return query ? tags.filter((tag: TagCount) => tag.name.toLowerCase().includes(query)) : tags
}

export function localCategories(books: Book[]): CategoryCount[] {
  const counts = new Map<string, number>()
  for (const book of books) {
    const key = book.category ?? 'uncategorized'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const items: CategoryCount[] = []
  counts.forEach((count: number, key: string) => { items.push({ category: key, count: count }) })
  return items
}

export function categoryLabels(items: CategoryCount[]): string[] {
  const labels = ['全部分类']
  for (const key of CATEGORIES.concat(['uncategorized'])) {
    const entry = items.find((item: CategoryCount) => item.category === key)
    labels.push((key === 'uncategorized' ? '未分类' : key) + (entry ? '（' + entry.count + '）' : ''))
  }
  return labels
}

export function fileDate(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' +
    String(date.getDate()).padStart(2, '0') + ' ' + String(date.getHours()).padStart(2, '0') + ':' +
    String(date.getMinutes()).padStart(2, '0')
}
