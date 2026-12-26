import { util } from '@kit.ArkTS'
import { i18n } from '@kit.LocalizationKit'
import { folio } from '../data/Folio'

interface Session {
  clientEventId: string
  bookId: string
  chapterIndex: number
  paragraphIndex: number
  startedAt: string
  endedAt: string
  timeZone: string
  activeSeconds: number
}

interface SessionBatch {
  sessions: Session[]
}

interface Receipt {
  acceptedIds: string[]
  rejectedIds: string[]
}

const QUEUE = 'reading-queue'

function queued(): Session[] {
  try {
    const entries = JSON.parse(folio.read(QUEUE, '[]')) as Session[]
    return Array.isArray(entries) ? entries : []
  } catch (_) {
    return []
  }
}

export function pendingSeconds(): number {
  let seconds = 0
  for (const entry of queued()) {
    if (entry && Number.isInteger(entry.activeSeconds) && entry.activeSeconds > 0 && entry.activeSeconds <= 14400) {
      seconds += entry.activeSeconds
    }
  }
  return seconds
}

export async function flushSessions(): Promise<void> {
  const owner = folio.user
  try {
    let pending = queued()
    while (pending.length && owner && owner === folio.user) {
      const body: SessionBatch = { sessions: pending.slice(0, 50) }
      const receipt = await folio.request<Receipt>('/api/reading/sessions', 'POST', body)
      if (owner !== folio.user) return
      const drop = new Set<string>(receipt.acceptedIds.concat(receipt.rejectedIds))
      if (!drop.size) return
      pending = queued().filter((event: Session) => !drop.has(event.clientEventId))
      if (!folio.write(QUEUE, JSON.stringify(pending))) return
      if (drop.size < body.sessions.length) return
    }
  } catch (_) {
    // Keep the same event IDs for deduplicated delivery on the next foreground session.
  }
}

// Mirrors the 45 s idle cutoff and 60 s slices in packages/dto/src/reading.ts.
// The server splits spans at local midnight.
export class Activity {
  private start: number = 0
  private last: number = 0
  private chapter: number = 0
  private paragraph: number = 0
  private book: string = ''

  touch(book: string, chapter: number, paragraph: number): void {
    const now = Date.now()
    this.tick()
    if (!this.start) this.start = now
    this.last = now
    this.book = book
    this.chapter = chapter
    this.paragraph = paragraph
  }

  tick(close: boolean = false): void {
    if (!this.start) return
    const now = Date.now()
    const idle = this.last + 45000
    if (!close && now < idle && now < this.start + 60000) return
    const end = Math.min(now, idle)
    const seconds = Math.floor((end - this.start) / 1000)
    const start = this.start
    this.start = !close && now < idle ? end : 0
    if (seconds < 1 || seconds > 14400) return
    const event: Session = {
      clientEventId: util.generateRandomUUID(), bookId: this.book,
      chapterIndex: this.chapter, paragraphIndex: this.paragraph,
      startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString(),
      timeZone: i18n.getTimeZone().getID(), activeSeconds: seconds
    }
    const queue = queued()
    queue.push(event)
    folio.write(QUEUE, JSON.stringify(queue))
    flushSessions()
  }
}
