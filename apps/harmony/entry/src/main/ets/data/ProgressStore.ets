import { Book, Progress } from './Models'
import { newer, checkBookId } from './Rules'
import { listFiles, makeDirectory, readText, replaceText } from './Storage'
import { Session } from './Transport'

interface Entry {
  value: Progress
  pending: boolean
}

interface ProgressInput {
  chapterIndex: number
  paragraphIndex?: number
  paragraphOffset?: number
  scrollRatio: number
}

export class ProgressStore {
  private dir: string
  private session: Session
  private entries: Map<string, Entry> = new Map()
  private jobs: Map<string, Promise<void>> = new Map()

  constructor(account: string, session: Session) {
    this.dir = makeDirectory(account + '/progress')
    this.session = session
    listFiles(this.dir).forEach((id: string) => {
      try {
        const entry = JSON.parse(readText(this.dir + '/' + checkBookId(id))) as Entry
        if (entry.value) this.entries.set(id, entry)
      } catch (_) {
        // Ignore incomplete files after an interrupted write.
      }
    })
  }

  private store(id: string, value: Progress, pending: boolean): void {
    const entry: Entry = { value: value, pending: pending }
    replaceText(this.dir + '/' + checkBookId(id), JSON.stringify(entry))
    this.entries.set(id, entry)
  }

  merge(book: Book): Book {
    const local = this.entries.get(book.id)
    const latest = newer(local?.value ?? null, book.readingProgress)
    if (!latest) return book
    if (latest === book.readingProgress && local?.value.updatedAt !== latest.updatedAt) {
      try {
        this.store(book.id, latest, false)
      } catch (_) {
        // A full disk should not block online reading.
      }
    }
    if (latest === book.readingProgress) return book
    const result = JSON.parse(JSON.stringify(book)) as Book
    result.readingProgress = latest
    return result
  }

  async save(id: string, progress: Progress): Promise<void> {
    this.store(id, progress, true)
    const active = this.jobs.get(id)
    if (active) {
      await active
      const latest = this.entries.get(id)
      if (!latest?.pending || latest.value !== progress) return
    }
    await this.schedule(id, false)
  }

  async sync(): Promise<void> {
    const ids = Array.from(this.entries.keys())
    for (const id of ids) {
      if (this.entries.get(id)?.pending) await this.schedule(id, true)
    }
  }

  private schedule(id: string, retry: boolean): Promise<void> {
    const active = this.jobs.get(id)
    if (active) return active
    const run = this.drain(id, retry).finally(() => { this.jobs.delete(id) })
    this.jobs.set(id, run)
    return run
  }

  private async drain(id: string, retry: boolean): Promise<void> {
    const path = '/api/books/' + checkBookId(id)
    let current = this.entries.get(id)
    // Only one PUT per book at a time. While it runs, coalesce further scroll
    // events into a single newer entry instead of replaying stale positions.
    while (current?.pending) {
      const p = current.value
      try {
        if (retry) {
          // Another device may have advanced while this device was offline.
          const remote = (await this.session.request<Book>(path)).readingProgress
          if (remote && newer(p, remote) === remote) {
            if (current === this.entries.get(id)) this.store(id, remote, false)
            current = this.entries.get(id)
            continue
          }
          if (current !== this.entries.get(id)) {
            current = this.entries.get(id)
            continue
          }
        }
        const body: ProgressInput = {
          chapterIndex: p.chapterIndex, scrollRatio: p.scrollRatio,
          paragraphIndex: p.paragraphIndex, paragraphOffset: p.paragraphOffset
        }
        const saved = await this.session.request<Progress>(path + '/progress', 'PUT', body)
        if (current === this.entries.get(id)) this.store(id, saved, false)
      } catch (_) {
        // The durable entry stays pending. Retry on the next foreground/refresh.
        return
      }
      current = this.entries.get(id)
      retry = false
    }
  }
}
