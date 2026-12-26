import { common } from '@kit.AbilityKit'
import { buffer, util } from '@kit.ArkTS'
import { BusinessError } from '@kit.BasicServicesKit'
import { fileIo as fs, hash } from '@kit.CoreFileKit'
import { cryptoFramework } from '@kit.CryptoArchitectureKit'
import { Book, Chapter, ChapterList, ChapterSummary, Match, SearchResponse } from './Models'
import { checkBookId, checkRevision, matchText } from './Rules'
import { AgentTransfer, forgetTask } from './AgentTransfer'
import { ApiError, Cancellation, Session } from './Transport'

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
  paused?: boolean
}

interface DownloadJob {
  version: string
  listing: Cancellation
  transfer: AgentTransfer
  state: DownloadState
  result: Promise<void>
}

export type DownloadListener = (active: DownloadState[], libraryChanged: boolean) => void

// Never serialize the agent configuration or bearer token. The OS owns the
// task, while these fields bind its private segment to one account/revision.
interface Checkpoint {
  book: Book
  tid: string
  nonce: string
  offset: number
  status: number
}

function fileLength(path: string): number {
  try {
    return fs.statSync(path).size
  } catch (error) {
    if ((error as BusinessError).code === 13900002) return 0
    throw new Error('无法读取续传文件')
  }
}

// Append raw bytes, including any partial UTF-8 character at the boundary.
// A fresh segment keeps error responses and stale callbacks out of the prefix.
async function appendSegment(path: string, segment: string, bytes: number, job: AgentTransfer): Promise<void> {
  try {
    const source = fs.openSync(segment, fs.OpenMode.READ_ONLY)
    try {
      const target = fs.openSync(path, fs.OpenMode.WRITE_ONLY | fs.OpenMode.APPEND)
      try {
        const block = new ArrayBuffer(256 * 1024)
        while (bytes > 0) {
          const size = await fs.read(source.fd, block, { length: Math.min(block.byteLength, bytes) })
          job.ensureActive()
          if (size <= 0 || await fs.write(target.fd, block, { length: size }) !== size) {
            throw new Error('续传文件写入失败，请检查可用空间')
          }
          job.ensureActive()
          bytes -= size
        }
      } finally {
        fs.closeSync(target)
      }
    } finally {
      fs.closeSync(source)
    }
  } catch (_) {
    job.ensureActive()
    throw new Error('续传文件写入失败，请检查可用空间')
  }
}

export class Storage {
  private context: common.UIAbilityContext
  private pending: Map<string, Checkpoint> = new Map()
  private dir: string
  private books: string
  private saved: Map<string, Book> = new Map()
  private downloads: Map<string, DownloadJob> = new Map()
  private listeners: Set<DownloadListener> = new Set()
  private cachedRevision: string = ''
  private cachedIndex: ChapterSummary[] = []

  constructor(dir: string, context: common.UIAbilityContext) {
    this.context = context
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

  offlineVersion(book: Book): Book | null {
    const saved = this.saved.get(book.id)
    return saved && saved.userId === book.userId ? saved : null
  }

  updateMetadata(book: Book): void {
    const saved = this.offlineVersion(book)
    if (!saved || saved.contentSha256 !== book.contentSha256 || saved.fileSizeBytes !== book.fileSizeBytes ||
      saved.chapterCount !== book.chapterCount || saved.updatedAt > book.updatedAt) return
    try {
      const text = JSON.stringify(book)
      if (JSON.stringify(saved) === text) return
      replaceText(this.books + '/' + checkBookId(book.id) + '.json', text)
      this.saved.set(book.id, book)
    } catch (_) {
      // A server edit already succeeded. Retain the last valid local manifest.
    }
  }

  restoreDownloads(session: Session, userId: string): void {
    const names = listFiles(this.books)
    const keep: Set<string> = new Set()
    for (const name of names) {
      if (!name.endsWith('.pending')) continue
      try {
        const data = JSON.parse(fs.readTextSync(this.books + '/' + name)) as Checkpoint
        const book = data.book
        const key = revision(book)
        if (name !== book.id + '.pending' || book.userId !== userId || this.has(book) ||
          !Number.isSafeInteger(data.offset) || data.offset < 0 || data.offset > book.fileSizeBytes ||
          !/^[a-z0-9_-]{0,128}$/i.test(data.tid) || !/^[a-f0-9-]{36}$/i.test(data.nonce)) continue
        if (!data.tid && !fileLength(this.books + '/' + key + '.partial')) continue
        this.pending.set(book.id, data)
        keep.add(name)
        keep.add(key + '.partial')
        if (data.tid) {
          keep.add(key + '-' + data.nonce + '.segment')
          this.download(session, book).catch(() => {})
        }
      } catch (_) {
        // A bad checkpoint must not hide completed books in the same library.
      }
    }
    for (const name of names) {
      if (!keep.has(name) && (name.endsWith('.segment') || name.endsWith('.partial') || name.endsWith('.pending'))) {
        try {
          discard(this.books + '/' + name)
        } catch (_) {
          // A stale temporary file must not block sign-in.
        }
      }
    }
  }

  partialPercent(book: Book): number {
    const data = this.pending.get(book.id)
    if (!data || data.book.userId !== book.userId || data.book.contentSha256 !== book.contentSha256) return -1
    try {
      const bytes = fileLength(this.books + '/' + revision(book) + '.partial')
      return bytes ? Math.min(99, Math.floor(bytes * 100 / book.fileSizeBytes)) : -1
    } catch (_) {
      return -1
    }
  }

  checkDownloads(): void {
    this.downloads.forEach((job: DownloadJob) => job.transfer.check().catch(() => {}))
  }

  async pause(id: string, paused: boolean): Promise<void> {
    const active = this.downloads.get(id)
    if (active) await active.transfer.pause(paused)
  }

  private resetPending(id: string): void {
    const data = this.pending.get(id)
    if (!data) return
    this.pending.delete(id)
    const path = this.books + '/' + revision(data.book)
    forgetTask(data.tid)
    try {
      discard(this.books + '/' + id + '.pending')
      discard(path + '.partial')
      discard(path + '-' + data.nonce + '.segment')
      if (!this.has(data.book)) discard(path + '.toc')
    } catch (_) {
      // The system may still hold the old file. Never block logout or the next
      // account's downloads. Orphaned segments are swept when opening storage.
    }
  }

  private snapshot(): DownloadState[] {
    return Array.from(this.downloads.values()).map((job: DownloadJob): DownloadState => {
      return { bookId: job.state.bookId, title: job.state.title, percent: job.state.percent, paused: job.state.paused }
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
      this.resetPending(key)
    })
    if (id !== undefined) this.resetPending(id)
  }

  cancel(id?: string): void {
    this.stopDownloads(id)
    this.publish(true)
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
    const checkpoint = this.pending.get(id)
    if (checkpoint && revision(checkpoint.book) !== version) this.resetPending(id)
    const state: DownloadState = { bookId: id, title: book.title, percent: Math.max(0, this.partialPercent(book)) }
    const listing = new Cancellation()
    const transfer = new AgentTransfer((bytes: number, paused: boolean) => {
      // Reserve completion for the integrity check and atomic manifest commit.
      const percent = Math.min(99, Math.floor(100 * bytes / book.fileSizeBytes))
      if ((percent !== state.percent || paused !== state.paused) && this.downloads.get(id)?.state === state) {
        state.percent = percent
        state.paused = paused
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

  private async transfer(base: string, token: string, data: Checkpoint, job: AgentTransfer,
    whole: boolean = false): Promise<void> {
    job.ensureActive()
    const book = data.book
    const prefix = this.books + '/' + revision(book)
    const partial = prefix + '.partial'
    const manifest = this.books + '/' + book.id + '.pending'
    if (!data.tid) {
      data.nonce = util.generateRandomUUID()
      data.offset = whole ? 0 : fileLength(partial)
      data.status = 0
    }
    const segment = prefix + '-' + data.nonce + '.segment'
    const response = await job.run(this.context, base + '/api/books/' + book.id + '/download',
      token, segment, book.contentSha256, data.offset, data.tid, data.status, (id: string, status: number) => {
        job.ensureActive()
        data.tid = id
        data.status = status
        replaceText(manifest, JSON.stringify(data))
      })
    let retryWhole = false
    try {
      job.ensureActive()
      const size = fileLength(segment)
      const status = response.status
      if (status === 401) throw new ApiError(401, '下载凭据已过期')
      if (data.offset > 0 && (status === 416 || (status === 200 && !response.complete))) {
        // Older servers may ignore Range. Some agent versions reject their
        // full 200 response before writing it. Retry once without a range.
        retryWhole = true
      } else if (status !== 200 && status !== 206 && status !== 0) {
        throw new ApiError(status, '无法下载此书，请刷新书架后重试')
      } else if (size > 0 && (status !== 0 || response.complete || size === book.fileSizeBytes)) {
        const ranged = data.offset > 0 && (status === 206 || status === 0)
        const expected = book.fileSizeBytes - (ranged ? data.offset : 0)
        if (size === book.fileSizeBytes) {
          fs.renameSync(segment, partial)
        } else if (size > expected || response.complete) {
          if (size !== expected) throw new Error('书籍版本已变化，请刷新书架')
          if (ranged && fileLength(partial) === data.offset) await appendSegment(partial, segment, size, job)
        } else if (ranged && fileLength(partial) === data.offset) {
          await appendSegment(partial, segment, size, job)
        } else if (!ranged && size > fileLength(partial)) {
          fs.renameSync(segment, partial)
        }
      }
    } catch (error) {
      if ((error as BusinessError).code) throw new Error('无法保存续传文件，请检查可用空间')
      throw error as Error
    } finally {
      forgetTask(data.tid)
      discard(segment)
      if (!job.cancelled) {
        data.tid = ''
        replaceText(manifest, JSON.stringify(data))
      }
    }
    job.ensureActive()
    if (retryWhole) return this.transfer(base, token, data, job, true)
    if (fileLength(partial) !== book.fileSizeBytes) {
      throw new Error('下载中断，请重新点击下载继续')
    }
  }

  private async fetchBook(session: Session, book: Book, listing: Cancellation, job: AgentTransfer): Promise<void> {
    const key = revision(book)
    const prefix = this.books + '/' + key
    const path = prefix + '.partial'
    try {
      let data = this.pending.get(book.id)
      let index: ChapterList
      if (data) {
        try {
          index = JSON.parse(fs.readTextSync(prefix + '.toc')) as ChapterList
          checkRevision(book, index)
        } catch (_) {
          this.resetPending(book.id)
          throw new Error('续传目录已失效，请重新下载')
        }
      } else {
        index = await session.request<ChapterList>('/api/books/' + book.id + '/chapters', 'GET', undefined, listing)
        job.ensureActive()
        checkRevision(book, index)
        replaceText(prefix + '.toc', JSON.stringify(index))
        data = { book: book, tid: '', nonce: '', offset: 0, status: 0 }
        this.pending.set(book.id, data)
      }
      const checkpoint = data
      if (checkpoint.tid || fileLength(path) !== book.fileSizeBytes) {
        await session.authorized<void>((base: string, token: string) => this.transfer(base, token, checkpoint, job))
      }
      job.ensureActive()
      const checksum = await hash.hash(path, 'sha256')
      job.ensureActive()
      if (fs.statSync(path).size !== book.fileSizeBytes || checksum.toLowerCase() !== book.contentSha256) {
        this.resetPending(book.id)
        throw new Error('正文校验失败，请刷新书架后重试')
      }
      // Publish only after the full byte count, chapter table and SHA match.
      const old = this.saved.get(book.id)
      fs.renameSync(path, prefix + '.txt')
      replaceText(this.books + '/' + book.id + '.json', JSON.stringify(book))
      this.saved.set(book.id, book)
      this.resetPending(book.id)
      this.cachedRevision = key
      this.cachedIndex = index.chapters
      if (old && revision(old) !== key) {
        discard(this.books + '/' + revision(old) + '.txt')
        discard(this.books + '/' + revision(old) + '.toc')
      }
    } catch (error) {
      job.ensureActive()
      if (this.partialPercent(book) < 0) this.resetPending(book.id)
      if ((error as BusinessError).code) throw new Error('离线缓存写入失败，请检查可用空间')
      throw error as Error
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
    this.pending.clear()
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
