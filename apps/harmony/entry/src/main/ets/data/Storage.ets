import { buffer, util } from '@kit.ArkTS'
import { BusinessError } from '@kit.BasicServicesKit'
import { fileIo as fs, hash } from '@kit.CoreFileKit'
import { cryptoFramework } from '@kit.CryptoArchitectureKit'
import { Book, Chapter, ChapterList, ChapterSummary, Match, SearchResponse } from './Models'
import { checkBookId, checkRevision, matchText } from './Rules'
import { Cancellation, Session, Transfer } from './Transport'

export function keyHash(key: string): string {
  try {
    const md = cryptoFramework.createMd('SHA256')
    md.updateSync({ data: util.TextEncoder.create().encodeInto(key) })
    return buffer.from(md.digestSync().data).toString('hex')
  } catch (_) {
    throw new Error('无法打开本地书库，请重启应用')
  }
}

export function readText(path: string, fallback: string = ''): string {
  try {
    return fs.readTextSync(path)
  } catch (_) {
    return fallback
  }
}

export function discard(path: string): void {
  try {
    if (fs.accessSync(path)) fs.unlinkSync(path)
  } catch (error) {
    if ((error as BusinessError).code !== 13900002) throw new Error('文件清理失败')
  }
}

export function replaceText(path: string, text: string): void {
  const temp = path + '.part'
  try {
    const file = fs.openSync(temp, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.WRITE_ONLY)
    try {
      const bytes = util.TextEncoder.create().encodeInto(text)
      if (bytes.length > 0 && fs.writeSync(file.fd, bytes.buffer) !== bytes.length) {
        throw new Error('无法写入，请检查可用空间')
      }
    } finally {
      fs.closeSync(file)
    }
    fs.renameSync(temp, path)
  } catch (_) {
    discard(temp)
    throw new Error('无法写入，请检查可用空间')
  }
}

export function makeDirectory(path: string): string {
  try {
    fs.mkdirSync(path, true)
    return path
  } catch (error) {
    if ((error as BusinessError).code === 13900015) return path
    throw new Error('无法创建本地书库，请检查可用空间')
  }
}

export function accountDirectory(root: string, base: string, userId: string): string {
  return makeDirectory(root + '/' + keyHash(base + '\n' + userId))
}

async function chapterText(path: string, summary: ChapterSummary): Promise<string> {
  if (!summary.byteLength) return ''
  try {
    return await fs.readText(path, { offset: summary.byteOffset, length: summary.byteLength })
  } catch (_) {
    throw new Error('无法读取离线正文，请重新缓存')
  }
}

export function listFiles(path: string): string[] {
  try {
    return fs.listFileSync(path)
  } catch (_) {
    throw new Error('无法读取本地书库目录')
  }
}

export function revision(book: Book): string {
  if (!/^[a-f0-9]{64}$/.test(book.contentSha256)) throw new Error('无效的书籍版本')
  return checkBookId(book.id) + '-' + book.contentSha256
}

export interface DownloadState {
  bookId: string
  title: string
  percent: number
}

interface DownloadJob {
  version: string
  listing: Cancellation
  transfer: Transfer
  state: DownloadState
  result: Promise<void>
}

export type DownloadListener = (active: DownloadState[], libraryChanged: boolean) => void

// A cancelled request can finish writing after the same account retries.
let nextTransferId = 0

export class Storage {
  private dir: string
  private books: string
  private saved: Map<string, Book> = new Map()
  private downloads: Map<string, DownloadJob> = new Map()
  private listeners: Set<DownloadListener> = new Set()
  private cachedRevision: string = ''
  private cachedIndex: ChapterSummary[] = []

  constructor(dir: string) {
    this.dir = dir
    this.books = makeDirectory(dir + '/books')
    makeDirectory(dir + '/settings')
    makeDirectory(dir + '/cache')
    // One small manifest per book. Read the much larger TOC only on demand.
    listFiles(this.books).forEach((name: string) => {
      try {
        if (name.endsWith('.part')) discard(this.books + '/' + name)
        if (!name.endsWith('.json')) return
        const book = JSON.parse(fs.readTextSync(this.books + '/' + name)) as Book
        const prefix = this.books + '/' + revision(book)
        if (name === book.id + '.json' && fs.accessSync(prefix + '.toc') &&
          fs.statSync(prefix + '.txt').size === book.fileSizeBytes) {
          this.saved.set(book.id, book)
        }
      } catch (_) {
        // An interrupted or damaged download should not hide other books.
      }
    })
  }

  keyPath(key: string): string {
    const translated = /^translation-([0-9a-f-]{36})-/i.exec(key)
    const notebook = /^notebook:([0-9a-f-]{36}):/i.exec(key)
    let folder = '/settings/'
    if (translated) folder = '/cache/' + translated[1] + '-text-'
    if (notebook) folder = '/cache/' + notebook[1] + '-note-'
    if (key.startsWith('stats:')) folder = '/cache/stats-'
    return this.dir + folder + keyHash(key)
  }

  booksOnDisk(): Book[] {
    return Array.from(this.saved.values())
  }

  has(book: Book): boolean {
    const offline = this.saved.get(book.id)
    return !!offline && offline.userId === book.userId && offline.contentSha256 === book.contentSha256
  }

  private snapshot(): DownloadState[] {
    return Array.from(this.downloads.values()).map((job: DownloadJob): DownloadState => {
      return { bookId: job.state.bookId, title: job.state.title, percent: job.state.percent }
    })
  }

  subscribeDownloads(listener: DownloadListener): () => void {
    this.listeners.add(listener)
    listener(this.snapshot(), true)
    return () => { this.listeners.delete(listener) }
  }

  private publish(libraryChanged: boolean = false): void {
    this.listeners.forEach((listener: DownloadListener) => {
      try {
        listener(this.snapshot(), libraryChanged)
      } catch (_) {
        // A disappearing page must not interrupt another page's transfer.
      }
    })
  }

  private stopDownloads(id?: string): void {
    this.downloads.forEach((task: DownloadJob, key: string) => {
      if (id !== undefined && key !== id) return
      this.downloads.delete(key)
      task.listing.cancel()
      task.transfer.cancel()
    })
  }

  cancel(id?: string): void {
    this.stopDownloads(id)
    this.publish()
  }

  async download(session: Session, book: Book): Promise<void> {
    const version = revision(book)
    const id = book.id
    const current = this.downloads.get(id)
    if (current) {
      if (current.version !== version) throw new Error('另一个版本正在下载，请先取消')
      return current.result
    }
    if (this.has(book)) return

    const state: DownloadState = { bookId: id, title: book.title, percent: 0 }
    const listing = new Cancellation()
    const path = this.books + '/' + version + '-' + (++nextTransferId).toString() + '.part'
    const transfer = new Transfer(path, (bytes: number) => {
      // Reserve completion for the integrity check and atomic manifest commit.
      const percent = Math.min(99, Math.floor(100 * bytes / book.fileSizeBytes))
      if (percent > state.percent && this.downloads.get(id)?.state === state) {
        state.percent = percent
        this.publish()
      }
    })
    const result = this.fetchBook(session, book, listing, transfer).finally(() => {
      if (this.downloads.get(id)?.state === state) {
        this.downloads.delete(id)
        this.publish(true)
      }
    })
    this.downloads.set(id, { version: version, listing: listing, transfer: transfer, state: state, result: result })
    this.publish()
    return result
  }

  private async fetchBook(session: Session, book: Book, listing: Cancellation, job: Transfer): Promise<void> {
    const key = revision(book)
    const prefix = this.books + '/' + key
    const path = job.path
    try {
      const url = '/api/books/' + book.id
      const index = await session.request<ChapterList>(url + '/chapters', 'GET', undefined, listing)
      job.ensureActive()
      checkRevision(book, index)
      await session.request<void>(url + '/download', 'GET', undefined, job)
      job.ensureActive()
      const checksum = await hash.hash(path, 'sha256')
      job.ensureActive()
      if (fs.statSync(path).size !== book.fileSizeBytes || checksum.toLowerCase() !== book.contentSha256) {
        throw new Error('正文校验失败，请刷新书架后重试')
      }
      // Commit the manifest last. An interrupted update leaves the previous
      // revision available until the new file and its index are both ready.
      const old = this.saved.get(book.id)
      replaceText(prefix + '.toc', JSON.stringify(index))
      fs.renameSync(path, prefix + '.txt')
      replaceText(this.books + '/' + book.id + '.json', JSON.stringify(book))
      this.saved.set(book.id, book)
      this.cachedRevision = key
      this.cachedIndex = index.chapters
      if (old && revision(old) !== key) {
        discard(this.books + '/' + revision(old) + '.txt')
        discard(this.books + '/' + revision(old) + '.toc')
      }
    } catch (error) {
      job.ensureActive()
      if ((error as BusinessError).code) {
        throw new Error('离线缓存写入失败，请检查可用空间')
      }
      throw error as Error
    } finally {
      discard(path)
    }
  }

  async exportText(book: Book, targetUri: string, valid: () => boolean): Promise<void> {
    if (!targetUri.startsWith('file://') || targetUri.length <= 7) throw new Error('无效的保存位置')
    if (!valid() || !this.has(book)) throw new Error('离线版本已变更，请重新保存')
    const source = this.books + '/' + revision(book) + '.txt'
    try {
      // A cache hit may have survived a restart. Verify before opening the selected file.
      const digest = await hash.hash(source, 'sha256')
      if (digest.toLowerCase() !== book.contentSha256) throw new Error('正文校验失败，请清理本书缓存后重试')
      if (!valid() || !this.has(book)) throw new Error('离线版本已变更，请重新保存')
      const target = await fs.open(targetUri, fs.OpenMode.READ_WRITE)
      try {
        if (!valid() || !this.has(book)) throw new Error('离线版本已变更，请重新保存')
        await fs.copyFile(source, target.fd)
        if ((await fs.stat(target.fd)).size !== book.fileSizeBytes) throw new Error('保存不完整，请检查可用空间')
      } finally {
        await fs.close(target)
      }
    } catch (error) {
      if ((error as BusinessError).code) throw new Error('无法保存 TXT，请检查可用空间或更换位置')
      throw error as Error
    }
  }

  async remove(book: Book): Promise<void> {
    const id = checkBookId(book.id)
    this.stopDownloads(id)
    this.saved.delete(id)
    this.cachedRevision = ''
    this.cachedIndex = []
    listFiles(this.books).forEach((name: string) => {
      if (name.startsWith(id + '-') || name === id + '.json') discard(this.books + '/' + name)
    })
    this.publish(true)
    await this.clearCache(id + '-')
  }

  async clearTranslations(bookId: string): Promise<void> {
    await this.clearCache(checkBookId(bookId) + '-text-')
  }

  private async clearCache(prefix: string): Promise<void> {
    const dir = this.dir + '/cache'
    try {
      for (const name of listFiles(dir)) {
        if (name.startsWith(prefix)) await fs.unlink(dir + '/' + name)
      }
    } catch (_) {
      throw new Error('无法清理缓存，请稍后再试')
    }
  }

  async clear(): Promise<void> {
    this.stopDownloads()
    this.saved.clear()
    this.cachedRevision = ''
    this.cachedIndex = []
    listFiles(this.books).forEach((name: string) => discard(this.books + '/' + name))
    this.publish(true)
    await this.clearCache('')
  }

  async index(book: Book): Promise<ChapterSummary[]> {
    const key = revision(book)
    if (key !== this.cachedRevision) {
      try {
        const data = JSON.parse(await fs.readText(this.books + '/' + key + '.toc')) as ChapterList
        checkRevision(book, data)
        this.cachedRevision = key
        this.cachedIndex = data.chapters
      } catch (_) {
        throw new Error('无法读取离线目录，请重新缓存')
      }
    }
    return this.cachedIndex
  }

  async chapter(book: Book, index: number): Promise<Chapter> {
    const toc = await this.index(book)
    const item = toc[index]
    if (!item) throw new Error('目录中没有这一章')
    const text = await chapterText(this.books + '/' + revision(book) + '.txt', item)
    return {
      bookId: book.id, index: index, title: item.title, content: text, wordCount: item.wordCount,
      prevIndex: index > 0 ? index - 1 : null,
      nextIndex: index + 1 < toc.length ? index + 1 : null,
      totalChapters: toc.length
    }
  }

  async search(book: Book, query: string, operation?: Cancellation): Promise<SearchResponse> {
    const toc = await this.index(book)
    const path = this.books + '/' + revision(book) + '.txt'
    const matches: Match[] = []
    let total = 0
    let truncated = false
    operation?.ensureActive()
    for (const item of toc) {
      const text = await chapterText(path, item)
      operation?.ensureActive()
      const match = matchText(item, text, query)
      if (!match) continue
      total += match.matchCount
      if (matches.length < 50) matches.push(match)
      else truncated = true
    }
    return { bookId: book.id, query: query, matches: matches, totalMatches: total, truncated: truncated }
  }
}
