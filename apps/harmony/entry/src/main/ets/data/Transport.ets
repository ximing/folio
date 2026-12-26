import { util } from '@kit.ArkTS'
import { asset } from '@kit.AssetStoreKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { rcp } from '@kit.RemoteCommunicationKit'
import { User } from './Models'

export interface Credentials {
  base: string
  userId: string
  accessToken: string
  refreshToken: string
}

export interface AuthResponse {
  user: User
  accessToken: string
  refreshToken?: string
}

interface RefreshBody {
  refreshToken: string
}

interface ErrorResponse {
  error?: ErrorDetail
  message?: string
}

interface ErrorDetail {
  message?: string
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// Bind the origin and account to the secret itself. Preferences, local book
// snapshots and UI state never contain access credentials or user passwords.
function alias(): asset.AssetMap {
  const fields: asset.AssetMap = new Map()
  fields.set(asset.Tag.ALIAS, util.TextEncoder.create().encodeInto('folio.session.v1'))
  return fields
}

export function restoreCredentials(): Credentials | null {
  const fields = alias()
  fields.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL)
  try {
    const entries = asset.querySync(fields)
    if (!entries.length) return null
    const bytes = entries[0].get(asset.Tag.SECRET) as Uint8Array
    return JSON.parse(util.TextDecoder.create().decodeToString(bytes)) as Credentials
  } catch (e) {
    if ((e as BusinessError).code === asset.ErrorCode.NOT_FOUND) return null
    throw new Error('无法读取安全凭据，请解锁设备或重新登录')
  }
}

export function storeCredentials(values: Credentials): void {
  if (!values.accessToken || !values.userId || /[\r\n]/.test(values.accessToken)) {
    throw new Error('登录响应缺少有效令牌')
  }
  const fields = alias()
  fields.set(asset.Tag.SECRET, util.TextEncoder.create().encodeInto(JSON.stringify(values)))
  fields.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_UNLOCKED)
  fields.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE)
  try {
    asset.addSync(fields)
  } catch (e) {
    throw new Error('设备无法安全保存令牌，请解锁设备后重试')
  }
}

export function removeCredentials(): void {
  try {
    asset.removeSync(alias())
  } catch (e) {
    if ((e as BusinessError).code !== asset.ErrorCode.NOT_FOUND) {
      throw new Error('无法移除安全凭据，请解锁后重试')
    }
  }
}

function responseError(status: number, text: string): ApiError {
  let message = '请求失败（' + status.toString() + '）'
  try {
    const info = JSON.parse(text) as ErrorResponse
    message = info.error?.message || info.message || message
  } catch (e) {
    // A reverse proxy's HTML error page does not belong in the UI.
  }
  return new ApiError(status, message)
}

// One request at a time per handle. Token refresh is shared across
// requests, so cancelling a reader operation never cancels a refresh.
export class Cancellation {
  cancelled: boolean = false
  private job?: rcp.Session

  ensureActive(): void {
    if (this.cancelled) throw new Error('请求已取消')
  }

  bind(job?: rcp.Session): void {
    this.job = job
  }

  cancel(): void {
    this.cancelled = true
    try {
      this.job?.cancel()
    } catch (_) {
      // The transfer can finish between the UI event and the cancellation.
    }
  }
}

export class Transfer extends Cancellation {
  path: string
  progress: (done: number, total: number) => void

  constructor(path: string, progress: (done: number, total: number) => void) {
    super()
    this.path = path
    this.progress = progress
  }
}

// Keep the picked document out of ArkTS memory. Each authenticated attempt
// gets a fresh multipart body and RCP generates its matching boundary.
export class TextUpload {
  private path: string
  private filename: string
  private title: string
  private author: string

  constructor(cacheDir: string, path: string, filename: string, title: string, author: string) {
    const name = /^folio-import-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt$/i
    if (!cacheDir || !path.startsWith(cacheDir + '/') || !name.test(path.slice(cacheDir.length + 1))) {
      throw new Error('导入文件路径无效')
    }
    if (!/\.txt$/i.test(filename) || /[\/\\"\x00-\x1f\x7f]/.test(filename)) {
      throw new Error('请选择有效的 TXT 文件')
    }
    this.path = path
    this.filename = filename
    this.title = title.trim()
    this.author = author.trim()
    if (this.title.length > 200 || this.author.length > 120) {
      throw new Error('书名最多 200 个字符，作者最多 120 个字符')
    }
  }

  form(): rcp.MultipartForm {
    let valid = false
    try {
      const info = fs.lstatSync(this.path)
      valid = info.isFile() && info.size > 0
    } catch (_) {
      throw new Error('导入文件不可用，请重新选择')
    }
    if (!valid) throw new Error('导入文件为空或无效，请重新选择')
    const file: rcp.FormFieldFileValue = {
      contentOrPath: this.path, contentType: 'text/plain', remoteFileName: this.filename
    }
    const fields: rcp.MultipartFormFields = { file: file, onDuplicate: 'error' }
    if (this.title) fields['title'] = this.title
    if (this.author) fields['author'] = this.author
    return new rcp.MultipartForm(fields)
  }
}

export async function send<T>(base: string, path: string, method: string, token: string = '',
  body?: Object, operation?: Cancellation): Promise<T> {
  if (!path.startsWith('/api/')) throw new Error('接口路径无效')
  operation?.ensureActive()
  const headers: rcp.RequestHeaders = {}
  if (token) headers['authorization'] = 'Bearer ' + token
  let content: rcp.RequestContent | undefined = undefined
  if (body instanceof TextUpload) {
    content = body.form()
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json'
    content = JSON.stringify(body)
  }
  const request = new rcp.Request(base + path, method, headers, content)
  const largeTransfer = operation instanceof Transfer || body instanceof TextUpload
  const config: rcp.Configuration = {
    transfer: {
      autoRedirect: false,
      timeout: { connectMs: 10000, transferMs: largeTransfer ? 600000 : (path === '/api/auth/logout' ? 3000 : 120000) }
    },
    // Inspect 401 and API error bodies ourselves. TLS uses system trust.
    processing: { validateResponse: (_response: rcp.Response): boolean => true }
  }
  if (operation instanceof Transfer) {
    const current = operation
    config.tracing = {
      httpEventsHandler: {
        onDownloadProgress: (total: number, done: number): void => {
          if (!current.cancelled) current.progress(done, total)
        }
      }
    }
    request.destination = { kind: 'file', file: operation.path, keepLocal: false }
  }
  request.configuration = config
  let session: rcp.Session | undefined
  let response: rcp.Response
  try {
    session = rcp.createSession()
    operation?.bind(session)
    response = await session.fetch(request)
  } catch (e) {
    operation?.ensureActive()
    throw new ApiError(0, '连接失败，请检查网络和服务器地址')
  } finally {
    operation?.bind()
    session?.close()
  }
  operation?.ensureActive()
  const raw = response.body ? response.toString() ?? '' : ''
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw responseError(response.statusCode, raw)
  }
  try {
    return JSON.parse(raw || 'null') as T
  } catch (e) {
    throw new ApiError(response.statusCode, '无法解析服务器响应')
  }
}

// Each login gets a new instance. No response from the previous account can
// overwrite the next account's credentials, including a refresh in flight.
export class Session {
  private credentials: Credentials
  private refreshJob: Promise<void> | null = null
  private closed: boolean = false
  expired: boolean = false

  constructor(credentials: Credentials) {
    this.credentials = credentials
  }

  async close(): Promise<void> {
    removeCredentials()
    this.closed = true
    const auth = this.credentials
    if (!this.expired && !auth.accessToken.startsWith('flo_')) {
      // Server logout revokes existing sessions. Await it before a rapid
      // sign-in can issue fresh tokens, but allow local logout while offline.
      await send<void>(auth.base, '/api/auth/logout', 'POST', auth.accessToken).catch(() => {})
    }
  }

  private ensureActive(): void {
    if (this.closed) throw new Error('账号已切换')
    if (this.expired) throw new ApiError(401, '登录已过期，请重新登录')
  }

  private async refresh(): Promise<void> {
    const auth = this.credentials
    const body: RefreshBody = { refreshToken: auth.refreshToken }
    try {
      const next = await send<AuthResponse>(auth.base, '/api/auth/refresh', 'POST', '', body)
      this.ensureActive()
      if (next.user.id !== auth.userId) throw new ApiError(401, '账号不匹配')
      const updated: Credentials = {
        base: auth.base, userId: auth.userId, accessToken: next.accessToken,
        refreshToken: next.refreshToken || auth.refreshToken
      }
      storeCredentials(updated)
      this.credentials = updated
    } catch (e) {
      const status = (e as ApiError).status
      if (status === 401 || status === 403) {
        this.expired = true
        this.ensureActive()
      }
      throw e as Error
    }
  }

  async request<T>(path: string, method: string = 'GET', body?: Object, operation?: Cancellation): Promise<T> {
    this.ensureActive()
    for (let attempt = 0; attempt < 2; attempt++) {
      const auth = this.credentials
      try {
        const value = await send<T>(auth.base, path, method, auth.accessToken, body, operation)
        this.ensureActive()
        return value
      } catch (e) {
        this.ensureActive()
        if ((e as ApiError).status !== 401) throw e as Error
        if (attempt > 0 || !auth.refreshToken || auth.accessToken.startsWith('flo_')) {
          this.expired = true
          this.ensureActive()
        }
        // A slow first request can return 401 after a peer already refreshed.
        if (auth === this.credentials) {
          if (!this.refreshJob) {
            this.refreshJob = this.refresh().finally(() => { this.refreshJob = null })
          }
          await this.refreshJob
        }
        this.ensureActive()
      }
    }
    throw new ApiError(401, '登录已过期')
  }
}
