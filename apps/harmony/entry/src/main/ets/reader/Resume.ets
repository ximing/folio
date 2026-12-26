import { Cancellation, folio } from '../data/Folio'
import { Book, Progress } from '../data/Models'
import { Anchor } from './Reading'

// A book on the shelf can be hours older than the last read on another device.
// Resolve the position before fetching text or starting a billable translation.
export async function resumeBook(snapshot: Book, request: Cancellation): Promise<Book> {
  const cached = folio.withProgress(snapshot)
  const offline = folio.isOffline(cached)
  const timer = setTimeout(() => request.cancel(), offline ? 1800 : 6000)
  try {
    const detail = await folio.request<Book>('/api/books/' + encodeURIComponent(snapshot.id), 'GET', undefined, request)
    if (request.cancelled || detail.id !== snapshot.id || detail.userId !== snapshot.userId) return cached
    const fresh = folio.withProgress(detail)
    if (!offline || cached.contentSha256 === fresh.contentSha256) return fresh
    // A new edition is available online. Keep the downloaded text and its
    // directory together until the user explicitly refreshes the download.
    return folio.withProgress(cached)
  } catch (_) {
    return folio.withProgress(cached)
  } finally {
    clearTimeout(timer)
  }
}

export function chapterRatio(rows: string[], point: Anchor): number {
  const fraction = point.offset / Math.max(1, rows[point.paragraph]?.length ?? 1)
  return Math.min(1, (point.paragraph + fraction) / Math.max(1, rows.length))
}

export function bookPercent(index: number, count: number, ratio: number): number {
  if (count < 1) return 0
  return Math.max(0, Math.min(100, Math.round((index + ratio) * 100 / count)))
}

// A layout callback, resume, background or close cannot create a write.
// Capture the original time of the gesture, not that of a later flush.
export class ReadingPosition {
  private pending: Progress | null = null

  mark(chapter: number, rows: string[], at: Anchor, user: boolean): boolean {
    if (!user || !rows.length) return false
    this.pending = {
      chapterIndex: chapter, paragraphIndex: at.paragraph, paragraphOffset: at.offset,
      scrollRatio: chapterRatio(rows, at), updatedAt: new Date().toISOString()
    }
    return true
  }

  take(): Progress | null {
    const progress = this.pending
    this.pending = null
    return progress
  }
}
