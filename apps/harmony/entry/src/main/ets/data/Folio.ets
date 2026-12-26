import { common } from '@kit.AbilityKit'
import { Book, Chapter, ChapterList, ChapterSummary, OidcStatus, Progress, SearchResponse, User } from './Models'
import { ChapterCache } from './ChapterCache'
import { ProgressStore } from './ProgressStore'
import { checkBookId, normalizeBase } from './Rules'
import { accountDirectory, DownloadListener, makeDirectory, readText, replaceText, Storage } from './Storage'
import { AuthResponse, Cancellation, Credentials, restoreCredentials, send, Session, storeCredentials, FileUpload } from './Transport'

export { DownloadState } from './Storage'
export { normalizeBase } from './Rules'
export { ApiError, Cancellation } from './Transport'

interface PasswordInput {
  email: string
  password: string
  displayName?: string
}

interface ExchangeInput {
  code: string
}

export const DEFAULT_SERVER = 'https://folio.aimo.plus'

class Folio {
  baseUrl: string = DEFAULT_SERVER
  user: User | null = null
  private root: string = ''
  private context?: common.UIAbilityContext
  private uploads: Set<Cancellation> = new Set()
  private session: Session | null = null
  private files: Storage | null = null
  private recent: ChapterCache | null = null
  private progress: ProgressStore | null = null

  get expired(): boolean {
    return this.session?.expired ?? false
  }

  async init(context: common.UIAbilityContext): Promise<User | null> {
    if (this.user) return this.user
    this.context = context
    this.root = makeDirectory(context.filesDir + '/folio')
    this.baseUrl = normalizeBase(readText(this.root + '/server', DEFAULT_SERVER))
    const auth = restoreCredentials()
    if (!auth) return null
    const base = normalizeBase(auth.base)
    const account = accountDirectory(this.root, base, auth.userId)
    const profile = readText(account + '/profile')
    if (!profile) return null
    const user = JSON.parse(profile) as User
    if (auth.userId !== user.id || auth.base !== base) return null
    return this.open(auth, user, false)
  }

  private open(auth: Credentials, user: User, persist: boolean): User {
    if (this.user) throw new Error('已有登录账号，请先退出')
    const dir = accountDirectory(this.root, auth.base, user.id)
    if (!this.context) throw new Error('请先初始化书库')
    const files = new Storage(dir, this.context)
    const session = new Session(auth)
    const progress = new ProgressStore(dir, session)
    if (persist) {
      replaceText(dir + '/profile', JSON.stringify(user))
      replaceText(this.root + '/server', auth.base)
      storeCredentials(auth)
    }
    this.baseUrl = auth.base
    this.files = files
    this.recent = new ChapterCache(dir)
    this.session = session
    this.progress = progress
    this.user = user
    files.restoreDownloads(session, user.id)
    return user
  }

  private async authenticate(origin: string, path: string, input: Object): Promise<User> {
    const base = normalizeBase(origin)
    const result = await send<AuthResponse>(base, path, 'POST', '', input)
    return this.open({
      base: base, userId: result.user.id, accessToken: result.accessToken, refreshToken: result.refreshToken ?? ''
    }, result.user, true)
  }

  status(base: string): Promise<OidcStatus> {
    return send<OidcStatus>(normalizeBase(base), '/api/auth/oidc/status', 'GET')
  }

  login(base: string, email: string, password: string, register: boolean = false, displayName: string = ''): Promise<User> {
    const input: PasswordInput = { email: email.trim().toLowerCase(), password: password }
    if (register && displayName.trim()) input.displayName = displayName.trim()
    return this.authenticate(base, register ? '/api/auth/register' : '/api/auth/login', input)
  }

  exchange(base: string, code: string): Promise<User> {
    const input: ExchangeInput = { code: code.trim() }
    return this.authenticate(base, '/api/auth/oidc/mobile-exchange', input)
  }

  async pat(origin: string, token: string): Promise<User> {
    const base = normalizeBase(origin)
    const value = token.trim()
    if (!value.startsWith('flo_') || /\s/.test(value)) throw new Error('请输入有效的个人访问令牌')
    const user = await send<User>(base, '/api/auth/me', 'GET', value)
    return this.open({ base: base, userId: user.id, accessToken: value, refreshToken: '' }, user, true)
  }

  async refreshProfile(): Promise<User> {
    const owner = this.user
    if (!owner) throw new Error('请先登录')
    const profile = await this.request<User>('/api/auth/me')
    if (owner !== this.user || profile.id !== owner.id) throw new Error('账号已切换')
    const dir = accountDirectory(this.root, this.baseUrl, owner.id)
    replaceText(dir + '/profile', JSON.stringify(profile))
    // In-flight operations use reference identity to detect an account switch.
    owner.email = profile.email
    owner.displayName = profile.displayName
    owner.avatarUrl = profile.avatarUrl
    owner.createdAt = profile.createdAt
    return profile
  }

  async logout(): Promise<void> {
    this.uploads.forEach((operation: Cancellation) => operation.cancel())
    this.files?.cancel()
    await this.session?.close()
    this.session = null
    this.user = null
    this.files = null
    this.recent = null
    this.progress = null
  }

  private connection(): Session {
    if (!this.session) throw new Error('请先登录')
    return this.session
  }

  private library(): Storage {
    if (!this.files) throw new Error('请先登录')
    return this.files
  }

  async request<T>(path: string, method: string = 'GET', body?: Object, operation?: Cancellation): Promise<T> {
    return this.connection().request<T>(path, method, body, operation)
  }

  read(key: string, fallback: string = ''): string {
    try {
      return this.files ? readText(this.files.keyPath(key), fallback) : fallback
    } catch (_) {
      return fallback
    }
  }

  write(key: string, value: string): boolean {
    if (!this.files) return false
    try {
      replaceText(this.files.keyPath(key), value)
      return true
    } catch (_) {
      // Best-effort display preferences and cache. Progress, credentials and
      // book downloads use separate storage paths that surface write errors.
      return false
    }
  }

  private requireOwner(book: Book): void {
    if (!this.user || this.user.id !== book.userId) throw new Error('账号已切换')
  }

  // Session guards HTTP responses, but local file reads and cache hits can
  // also complete after logout or a subsequent login to a different server.
  private async localResult<T>(pending: Promise<T>): Promise<T> {
    const owner = this.user
    const result = await pending
    if (!owner || owner !== this.user) throw new Error('账号已切换')
    return result
  }

  withProgress(book: Book): Book {
    if (this.user?.id !== book.userId) return book
    return this.progress?.merge(book) ?? book
  }

  async saveProgress(book: Book, p: Progress): Promise<void> {
    if (this.user?.id === book.userId) await this.progress?.save(book.id, p)
  }

  async sync(): Promise<void> {
    await this.progress?.sync()
  }

  offlineBooks(): Book[] {
    return (this.files?.booksOnDisk() ?? []).filter((book: Book) => this.user?.id === book.userId)
      .map((book: Book) => this.withProgress(book))
  }

  isOffline(book: Book): boolean {
    return this.user?.id === book.userId && (this.files?.has(book) ?? false)
  }

  offlineVersion(book: Book): Book | null {
    if (this.user?.id !== book.userId) return null
    const saved = this.files?.offlineVersion(book)
    return saved ? this.withProgress(saved) : null
  }

  hasOfflineUpdate(book: Book): boolean {
    return this.offlineVersion(book) !== null && !this.isOffline(book)
  }

  updateOfflineMetadata(book: Book): void {
    if (this.user?.id === book.userId) this.files?.updateMetadata(book)
  }

  partialPercent(book: Book): number {
    return this.user?.id === book.userId ? (this.files?.partialPercent(book) ?? -1) : -1
  }

  checkDownloads(): void {
    this.files?.checkDownloads()
  }

  pauseDownload(bookId: string): Promise<void> {
    return this.library().pause(checkBookId(bookId), true)
  }

  resumeDownload(bookId: string): Promise<void> {
    return this.library().pause(checkBookId(bookId), false)
  }

  subscribeDownloads(listener: DownloadListener): () => void {
    if (this.files) return this.files.subscribeDownloads(listener)
    listener([], true)
    return () => {}
  }

  async uploadText(path: string, filename: string, title: string, author: string, operation: Cancellation,
    onDuplicate: string = 'error'): Promise<Book> {
    operation.ensureActive()
    const upload = new FileUpload(this.context?.cacheDir ?? '', path, filename, title, author, onDuplicate)
    return this.upload('/api/books/upload', upload, operation)
  }

  async uploadCover(book: Book, path: string, filename: string, operation: Cancellation): Promise<Book> {
    this.requireOwner(book)
    operation.ensureActive()
    const upload = new FileUpload(this.context?.cacheDir ?? '', path, filename, '', '', 'error', true)
    const result = await this.upload('/api/books/' + checkBookId(book.id) + '/cover', upload, operation)
    return this.coverResult(book, result)
  }

  async removeCover(book: Book): Promise<Book> {
    this.requireOwner(book)
    const result = await this.request<Book>('/api/books/' + checkBookId(book.id) + '/cover', 'DELETE')
    return this.coverResult(book, result)
  }

  private coverResult(book: Book, result: Book): Book {
    if (!result || book.id !== result.id) throw new Error('无法确认封面状态，请刷新书架')
    this.requireOwner(result)
    this.updateOfflineMetadata(result)
    return this.withProgress(result)
  }

  private async upload(url: string, upload: FileUpload, operation: Cancellation): Promise<Book> {
    this.uploads.add(operation)
    try {
      const book = await this.request<Book>(url, 'POST', upload, operation)
      operation.ensureActive()
      if (!book) throw new Error('无法确认导入结果，请刷新书架')
      this.requireOwner(book)
      checkBookId(book.id)
      return book
    } finally {
      this.uploads.delete(operation)
    }
  }

  async exportText(book: Book, targetUri: string): Promise<void> {
    const owner = this.user
    this.requireOwner(book)
    await this.library().exportText(book, targetUri, () => owner === this.user)
  }

  async download(book: Book): Promise<void> {
    this.requireOwner(book)
    const recent = this.recent
    await this.library().download(this.connection(), book)
    try {
      recent?.clear(book.id)
    } catch (_) {
      // The verified full-book copy already supersedes chapter cache entries.
    }
  }

  cancelDownload(bookId: string): void {
    this.files?.cancel(checkBookId(bookId))
  }

  async remove(book: Book): Promise<void> {
    this.requireOwner(book)
    const recent = this.recent
    await this.library().remove(book)
    recent?.clear(book.id)
  }

  async clear(): Promise<void> {
    const recent = this.recent
    await this.library().clear()
    recent?.clear()
  }

  async clearTranslations(bookId: string): Promise<void> {
    await this.library().clearTranslations(bookId)
  }

  async chapter(book: Book, index: number): Promise<Chapter> {
    this.requireOwner(book)
    if (!Number.isSafeInteger(index) || index < 0 || index >= book.chapterCount) throw new Error('章节编号无效')
    if (this.isOffline(book)) return this.localResult<Chapter>(this.library().chapter(book, index))
    const path = '/api/books/' + checkBookId(book.id) + '/chapters/' + index
    if (!this.recent) return this.request<Chapter>(path)
    const session = this.connection()
    return this.localResult<Chapter>(this.recent.get(book, index, () => session.request<Chapter>(path)))
  }

  prefetchNeighbors(book: Book, index: number): void {
    if (!this.recent || this.expired || this.isOffline(book)) return
    for (const next of [index + 1, index + 2, index - 1]) {
      if (next >= 0 && next < book.chapterCount) this.chapter(book, next).catch(() => {})
    }
  }

  async chapters(book: Book): Promise<ChapterSummary[]> {
    this.requireOwner(book)
    if (this.isOffline(book)) return this.localResult<ChapterSummary[]>(this.library().index(book))
    const result = await this.request<ChapterList>('/api/books/' + checkBookId(book.id) + '/chapters')
    return result.chapters
  }

  async search(book: Book, q: string, operation?: Cancellation): Promise<SearchResponse> {
    this.requireOwner(book)
    operation?.ensureActive()
    const query = q.trim()
    if (!query) return { bookId: book.id, query: query, matches: [], totalMatches: 0, truncated: false }
    if (query.length > 100) throw new Error('搜索内容最多 100 个字符')
    if (this.isOffline(book)) return this.localResult<SearchResponse>(this.library().search(book, query, operation))
    const path = '/api/books/' + checkBookId(book.id) + '/search?q=' + encodeURIComponent(query)
    return this.request<SearchResponse>(path, 'GET', undefined, operation)
  }
}

export const folio = new Folio()
