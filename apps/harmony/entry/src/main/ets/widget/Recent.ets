import { Book, Progress } from '../data/Models'
import { coverColor } from '../components/Library'
import { checkBookId } from '../data/Rules'

// The renderer receives only display strings and an opaque resume ticket.
// No account identifiers, signed cover URLs or server credentials enter it.
export interface Recent {
  owner: string
  id: string
  ticket: string
  title: string
  author: string
  color: string
  chapter: number
  progress: number
  updated: number
  cover: string
}

export function recentBook(owner: string, book: Book, point: Progress, ticket: string, cover: string): Recent {
  const count = Math.max(1, book.chapterCount)
  const index = Math.max(0, Math.min(count - 1, point.chapterIndex))
  const ratio = Math.max(0, Math.min(1, point.scrollRatio))
  return {
    owner: owner, id: checkBookId(book.id), ticket: ticket, title: book.title.slice(0, 200),
    author: (book.author || '佚名').slice(0, 120), color: coverColor(book.title),
    chapter: index + 1, progress: Math.round((index + ratio) * 100 / count),
    updated: Date.parse(point.updatedAt) || 0, cover: cover
  }
}

export function resumeTarget(recent: Recent | null, owner: string, ticket: string): string {
  if (!recent || !ticket || !owner || recent.owner !== owner || recent.ticket !== ticket) return ''
  try {
    return checkBookId(recent.id)
  } catch (_) {
    return ''
  }
}

export class CardView {
  heading: string = '从书架开始'
  writer: string = '打开 Folio 选择一本书'
  place: string = '我的书架'
  amount: number = 0
  coverTone: string = '#245449'
  coverImage: string = ''
  resumeKey: string = ''
  mini: boolean = false
  formImages?: Record<string, number>

  constructor(record: Recent | null, compact: boolean) {
    this.mini = compact
    if (!record) return
    this.heading = record.title
    this.writer = record.author
    this.place = '第 ' + record.chapter + ' 章'
    this.amount = record.progress
    this.coverTone = record.color
    this.resumeKey = record.ticket
  }
}
