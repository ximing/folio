import { Book } from '../data/Models'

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
    let path = '/api/books?limit=24&offset=' + page * 24 + '&sort=' + SORTS[this.sort]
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
      (!this.tag || book.tags.includes(this.tag)) &&
      (!this.missing || book.missingChapterCount > 0)
    ).sort((a: Book, b: Book): number => {
      if (this.sort === 3) return a.title.localeCompare(b.title)
      if (this.sort === 2) return b.createdAt.localeCompare(a.createdAt)
      if (this.sort === 1) return b.updatedAt.localeCompare(a.updatedAt)
      return (b.readingProgress?.updatedAt ?? '').localeCompare(a.readingProgress?.updatedAt ?? '')
    })
  }
}
