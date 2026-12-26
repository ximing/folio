import { util } from '@kit.ArkTS'
import { fileIo as fs } from '@kit.CoreFileKit'
import { Book, Chapter } from './Models'
import { discard, listFiles, makeDirectory, replaceText, revision } from './Storage'

const MEMORY_CHAPTERS = 24
const DISK_CHAPTERS = 128
const CHAPTER_BYTES = 512 * 1024

function validChapter(value: Chapter, bookId: string, index: number, count: number): boolean {
  return !!value && value.bookId === bookId && value.index === index && value.totalChapters === count &&
    typeof value.title === 'string' && typeof value.content === 'string'
}

// One instance per signed-in account, under its server-specific directory.
// This is a read-through cache, not a declaration that a book is fully offline.
export class ChapterCache {
  private memory: Map<string, Chapter> = new Map()
  private pending: Map<string, Promise<Chapter>> = new Map()
  private disk: Map<string, string> = new Map()
  private dir: string = ''
  private serial: number = 0

  constructor(account: string) {
    try {
      const dir = makeDirectory(account + '/chapters')
      // An ordered filename makes the disk bound survive restart without a
      // second mutable index. A partial file never counts as a valid chapter.
      for (const name of listFiles(dir).sort()) {
        if (name.endsWith('.part')) {
          discard(dir + '/' + name)
          continue
        }
        if (!/^[0-9]{12}_[a-f0-9-]{36}-[a-f0-9]{64}-[0-9]+-[0-9]+$/i.test(name)) continue
        const key = name.substring(13)
        this.serial = Number(name.substring(0, 12))
        this.disk.set(key, dir + '/' + name)
      }
      this.dir = dir
    } catch (_) {
      // A missing or unwritable cache must not prevent login or reading.
      this.disk.clear()
    }
  }

  private touch(key: string, chapter: Chapter): void {
    this.memory.delete(key)
    this.memory.set(key, chapter)
    if (this.memory.size > MEMORY_CHAPTERS) this.memory.delete(Array.from(this.memory.keys())[0])
  }

  private remember(key: string, chapter: Chapter): void {
    if (chapter.content.length > CHAPTER_BYTES) return
    try {
      const encoded = JSON.stringify(chapter)
      if (encoded.length > CHAPTER_BYTES || util.TextEncoder.create().encodeInto(encoded).length > CHAPTER_BYTES) return
      this.touch(key, chapter)
      if (!this.dir) return
      while (this.disk.size >= DISK_CHAPTERS) {
        const first = Array.from(this.disk.keys())[0]
        this.dropFile(first)
      }
      const file = this.dir + '/' + (++this.serial).toString().padStart(12, '0') + '_' + key
      replaceText(file, encoded)
      this.disk.set(key, file)
    } catch (_) {
      // Disk pressure must not discard the current network response.
    }
  }

  private dropFile(key: string): void {
    const file = this.disk.get(key)
    if (file) discard(file)
    this.disk.delete(key)
  }

  clear(bookId: string = ''): void {
    const prefix = bookId ? bookId + '-' : ''
    // Detach outstanding loads before deleting files. A late completion can
    // still be displayed by a reader but cannot refill a cleared cache.
    for (const key of Array.from(this.pending.keys())) {
      if (key.startsWith(prefix)) this.pending.delete(key)
    }
    for (const key of Array.from(this.memory.keys())) {
      if (key.startsWith(prefix)) this.memory.delete(key)
    }
    for (const key of Array.from(this.disk.keys())) {
      if (key.startsWith(prefix)) this.dropFile(key)
    }
  }

  get(book: Book, index: number, fetch: () => Promise<Chapter>): Promise<Chapter> {
    const id = book.id
    const count = book.chapterCount
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error('章节数量无效')
    const key = revision(book) + '-' + count + '-' + index
    const hit = this.memory.get(key)
    if (hit) {
      this.touch(key, hit)
      return Promise.resolve(hit)
    }
    const active = this.pending.get(key)
    if (active) return active
    const file = this.disk.get(key)
    const task: Promise<Chapter> = this.load(key, file, id, index, count, fetch).then((chapter: Chapter): Chapter => {
      if (this.pending.get(key) === task && validChapter(chapter, id, index, count)) {
        if (file && this.disk.get(key) === file) this.touch(key, chapter)
        else this.remember(key, chapter)
      }
      return chapter
    }).finally(() => {
      if (this.pending.get(key) === task) this.pending.delete(key)
    })
    this.pending.set(key, task)
    return task
  }

  private async load(key: string, file: string | undefined, id: string, index: number, count: number,
    fetch: () => Promise<Chapter>): Promise<Chapter> {
    if (file) {
      try {
        if (fs.statSync(file).size <= CHAPTER_BYTES) {
          const chapter = JSON.parse(await fs.readText(file)) as Chapter
          if (validChapter(chapter, id, index, count)) return chapter
        }
      } catch (_) {
        // The file may have been evicted or damaged.
      }
      if (this.disk.get(key) === file) {
        try {
          this.dropFile(key)
        } catch (_) {}
      }
    }
    return fetch()
  }
}
