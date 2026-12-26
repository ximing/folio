import { common } from '@kit.AbilityKit'
import { Book, Chapter, ChapterList, ChapterSummary, Match, OidcStatus, Progress, SearchResponse, User } from './Models'
import { ChapterCache } from './ChapterCache'
import { ProgressStore } from './ProgressStore'
import { checkBookId, normalizeBase } from './Rules'
import { accountDirectory, makeDirectory, readText, replaceText, Storage } from './Storage'
import { AuthResponse, Cancellation, Credentials, restoreCredentials, send, Session, storeCredentials } from './Transport'

export { normalizeBase } from './Rules'
export { ApiError, Cancellation } from './Transport'

interface PasswordInput {
  email: string
  password: string
}

interface ExchangeInput {
  code: string
}

const DEFAULT_SERVER = 'https://folio.aimo.plus'

class Folio {
  baseUrl: string = DEFAULT_SERVER
  user: User | null = null
  private root: string = ''
  private session: Session | null = null
  private files: Storage | null = null
  private recent: ChapterCache | null = null
  private progress: ProgressStore | null = null

  get expired(): boolean {
    return this.session?.expired ?? false
  }

  async init(context: common.UIAbilityContext): Promise<User | null> {
    if (this.user) return this.user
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
    const files = new Storage(dir)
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

  login(base: string, email: string, password: string, register: boolean = false): Promise<User> {
    const input: PasswordInput = { email: email.trim().toLowerCase(), password: password }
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

  async logout(): Promise<void> {
    this.cancelDownload()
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

  withProgress(book: Book): Book {
    return this.progress?.merge(book) ?? book
  }

  async saveProgress(book: Book, p: Progress): Promise<void> {
    if (this.user?.id === book.userId) await this.progress?.save(book.id, p)
  }

  async sync(): Promise<void> {
    await this.progress?.sync()
  }

  offlineBooks(): Book[] {
    return (this.files?.booksOnDisk() ?? []).map((book: Book) => this.withProgress(book))
  }

  isOffline(book: Book): boolean {
    return this.files?.has(book) ?? false
  }

  async download(book: Book, progress: (done: number, total: number) => void): Promise<void> {
    const recent = this.recent
    await this.library().download(this.connection(), book, progress)
    try {
      recent?.clear(book.id)
    } catch (_) {
      // The verified full-book copy already supersedes chapter cache entries.
    }
  }

  cancelDownload(): void {
    this.files?.cancel()
  }

  async remove(book: Book): Promise<void> {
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
    if (!Number.isSafeInteger(index) || index < 0 || index >= book.chapterCount) throw new Error('章节编号无效')
    if (this.isOffline(book)) return this.library().chapter(book, index)
    const path = '/api/books/' + checkBookId(book.id) + '/chapters/' + index
    if (!this.recent) return this.request<Chapter>(path)
    const session = this.connection()
    return this.recent.get(book, index, () => session.request<Chapter>(path))
  }

  prefetchNeighbors(book: Book, index: number): void {
    if (!this.recent || this.expired || this.isOffline(book)) return
    for (const next of [index + 1, index + 2, index - 1]) {
      if (next >= 0 && next < book.chapterCount) this.chapter(book, next).catch(() => {})
    }
  }

  async chapters(book: Book): Promise<ChapterSummary[]> {
    if (this.isOffline(book)) return this.library().index(book)
    const result = await this.request<ChapterList>('/api/books/' + checkBookId(book.id) + '/chapters')
    return result.chapters
  }

  async search(book: Book, q: string): Promise<Match[]> {
    const query = q.trim()
    if (!query) return []
    if (this.isOffline(book)) return this.library().search(book, query)
    const path = '/api/books/' + checkBookId(book.id) + '/search?q=' + encodeURIComponent(query)
    return (await this.request<SearchResponse>(path)).matches
  }
}

export const folio = new Folio()
