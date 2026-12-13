import { gunzipSync } from 'node:zlib';
import iconv from 'iconv-lite';
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

export const DEFAULT_TIMEOUT = 8;
export const DEFAULT_RETRIES = 2;
export const DEFAULT_RETRY_DELAY = 0.5;
export const DEFAULT_BUDGET = 12;
export const DEFAULT_DELAY = 0.3;
export const DEFAULT_JITTER_RATIO = 0.2;
export const DEFAULT_CIRCUIT_THRESHOLD = 10;
export const DEFAULT_CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_BACKOFF_MULTIPLIER = 4;

export const RETRY_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
const BACKOFF_STATUS_CODES = new Set([429, 502, 503]);

export class SourceUnavailableError extends Error {
  readonly statusCode?: number;
  readonly responseSnippet?: string;

  constructor(
    message: string,
    options?: {
      statusCode?: number;
      responseSnippet?: string;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'SourceUnavailableError';
    this.statusCode = options?.statusCode;
    this.responseSnippet = options?.responseSnippet;
  }
}

export class SourceCircuitOpenError extends SourceUnavailableError {
  readonly sourceKey: string;
  readonly retryAfterMs: number;

  constructor(sourceKey: string, retryAfterMs: number) {
    const retrySec = Math.max(1, Math.ceil(retryAfterMs / 1000));
    super(`Source "${sourceKey}" circuit open; retry after ${retrySec}s`, {
      statusCode: 503,
    });
    this.name = 'SourceCircuitOpenError';
    this.sourceKey = sourceKey;
    this.retryAfterMs = retryAfterMs;
  }
}

export class SourceRateLimitedError extends SourceUnavailableError {
  readonly consecutiveFailures: number;

  constructor(
    message: string,
    options?: {
      consecutiveFailures?: number;
      statusCode?: number;
      responseSnippet?: string;
      cause?: unknown;
    },
  ) {
    super(message, {
      statusCode: options?.statusCode ?? 429,
      responseSnippet: options?.responseSnippet,
      cause: options?.cause,
    });
    this.name = 'SourceRateLimitedError';
    this.consecutiveFailures = options?.consecutiveFailures ?? 0;
  }
}

export class ChapterMissingError extends Error {
  readonly url?: string;
  readonly reason?: string;

  constructor(
    message: string,
    options?: {
      url?: string;
      reason?: string;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ChapterMissingError';
    this.url = options?.url;
    this.reason = options?.reason;
  }
}

export interface SourceRateLimiterOptions {
  jitterRatio?: number;
  circuitThreshold?: number;
  circuitCooldownMs?: number;
  maxBackoffMultiplier?: number;
  successesToDecay?: number;
}

export class SourceRateLimiter {
  readonly key: string;
  readonly jitterRatio: number;
  readonly circuitThreshold: number;
  readonly circuitCooldownMs: number;
  readonly maxBackoffMultiplier: number;
  readonly successesToDecay: number;

  private nextAllowedAt = 0;
  private nextSearchAllowedAt = 0;
  private backoffMultiplier = 1;
  private consecutiveFailures = 0;
  private consecutiveSuccesses = 0;
  private circuitOpenUntil = 0;

  constructor(key: string, options: SourceRateLimiterOptions = {}) {
    this.key = key;
    this.jitterRatio = Math.max(0, Math.min(1, options.jitterRatio ?? DEFAULT_JITTER_RATIO));
    this.circuitThreshold = Math.max(
      1,
      Math.floor(options.circuitThreshold ?? DEFAULT_CIRCUIT_THRESHOLD),
    );
    this.circuitCooldownMs = Math.max(
      0,
      Math.floor(options.circuitCooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS),
    );
    this.maxBackoffMultiplier = Math.max(
      1,
      options.maxBackoffMultiplier ?? DEFAULT_MAX_BACKOFF_MULTIPLIER,
    );
    this.successesToDecay = Math.max(1, Math.floor(options.successesToDecay ?? 3));
  }

  checkCircuit(now = Date.now()): void {
    if (this.circuitOpenUntil > now) {
      throw new SourceCircuitOpenError(this.key, this.circuitOpenUntil - now);
    }
    if (this.circuitOpenUntil > 0 && now >= this.circuitOpenUntil) {
      this.circuitOpenUntil = 0;
      this.consecutiveFailures = 0;
    }
  }

  isCircuitOpen(now = Date.now()): boolean {
    return this.circuitOpenUntil > now;
  }

  getRetryAfterMs(now = Date.now()): number {
    return Math.max(0, this.circuitOpenUntil - now);
  }

  getBackoffMultiplier(): number {
    return this.backoffMultiplier;
  }

  getConsecutiveFailures(): number {
    return this.consecutiveFailures;
  }

  private applyJitter(baseMs: number, jitterOverride?: number): number {
    const ratio = jitterOverride ?? this.jitterRatio;
    if (ratio <= 0 || baseMs <= 0) {
      return Math.max(0, baseMs);
    }
    const factor = 1 + (Math.random() * 2 - 1) * ratio;
    return Math.max(0, Math.round(baseMs * factor));
  }

  async pace(
    baseDelayMs: number,
    signal?: AbortSignal,
    jitterRatioOverride?: number,
  ): Promise<void> {
    this.checkCircuit();
    const effectiveDelayMs = baseDelayMs * this.backoffMultiplier;
    if (effectiveDelayMs <= 0) {
      return;
    }
    const stepMs = this.applyJitter(effectiveDelayMs, jitterRatioOverride);
    const now = Date.now();
    const scheduledAt = Math.max(now, this.nextAllowedAt);
    this.nextAllowedAt = scheduledAt + stepMs;
    const waitMs = scheduledAt - now;
    if (waitMs > 0) {
      await sleep(waitMs, signal);
    }
  }

  async paceSearch(
    searchDelayMs: number,
    signal?: AbortSignal,
    jitterRatioOverride?: number,
  ): Promise<void> {
    this.checkCircuit();
    if (searchDelayMs <= 0) {
      return;
    }
    const stepMs = this.applyJitter(searchDelayMs, jitterRatioOverride);
    const now = Date.now();
    const scheduledAt = Math.max(now, this.nextSearchAllowedAt);
    this.nextSearchAllowedAt = scheduledAt + stepMs;
    const waitMs = scheduledAt - now;
    if (waitMs > 0) {
      await sleep(waitMs, signal);
    }
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
    if (this.backoffMultiplier > 1) {
      this.consecutiveSuccesses += 1;
      if (this.consecutiveSuccesses >= this.successesToDecay) {
        this.backoffMultiplier = Math.max(1, this.backoffMultiplier / 2);
        this.consecutiveSuccesses = 0;
      }
    }
  }

  recordFailure(options?: { backoff?: boolean; now?: number }): void {
    const now = options?.now ?? Date.now();
    this.consecutiveSuccesses = 0;
    this.consecutiveFailures += 1;
    if (options?.backoff !== false) {
      this.backoffMultiplier = Math.min(
        this.maxBackoffMultiplier,
        this.backoffMultiplier * 2,
      );
    }
    if (this.consecutiveFailures >= this.circuitThreshold) {
      this.circuitOpenUntil = now + this.circuitCooldownMs;
    }
  }

  reset(): void {
    this.nextAllowedAt = 0;
    this.nextSearchAllowedAt = 0;
    this.backoffMultiplier = 1;
    this.consecutiveFailures = 0;
    this.consecutiveSuccesses = 0;
    this.circuitOpenUntil = 0;
  }
}

const sourceLimiterRegistry = new Map<string, SourceRateLimiter>();

export function getSourceLimiter(
  key: string,
  options?: SourceRateLimiterOptions,
): SourceRateLimiter {
  let limiter = sourceLimiterRegistry.get(key);
  if (!limiter) {
    limiter = new SourceRateLimiter(key, options);
    sourceLimiterRegistry.set(key, limiter);
  }
  return limiter;
}

export function getOpenCircuitSourceKeys(now = Date.now()): string[] {
  const open: string[] = [];
  for (const [key, limiter] of sourceLimiterRegistry.entries()) {
    if (limiter.isCircuitOpen(now)) {
      open.push(key);
    }
  }
  return open;
}

export function resetSourceLimiters(): void {
  sourceLimiterRegistry.clear();
}

export interface RawHttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface RawHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | Buffer;
  url?: string;
}

export type RawHttpTransport = (req: RawHttpRequest) => Promise<RawHttpResponse>;

export interface HttpClientOptions {
  proxy?: string;
  timeout?: number;
  delay?: number;
  retries?: number;
  retryDelay?: number;
  budget?: number;
  encoding?: string;
  headers?: Record<string, string>;
  transport?: RawHttpTransport;
  sourceKey?: string;
  jitterRatio?: number;
}

export interface HttpRequestOptions {
  method?: 'GET' | 'POST';
  data?: Record<string, string>;
  referer?: string;
  headers?: Record<string, string>;
  encoding?: string;
  signal?: AbortSignal;
}

const sharedDirectAgent = new Agent({
  allowH2: false,
  connections: 64,
});

function normalizeCharset(raw: string | undefined | null): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = raw.trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (!cleaned || cleaned === 'auto') {
    return null;
  }
  if (
    cleaned === 'gb2312' ||
    cleaned === 'gbk' ||
    cleaned === 'gb18030' ||
    cleaned === 'x-gbk' ||
    cleaned === 'cp936' ||
    cleaned === 'gb_2312' ||
    cleaned === 'gb_2312-80'
  ) {
    return 'gb18030';
  }
  if (cleaned === 'utf8' || cleaned === 'utf-8') {
    return 'utf-8';
  }
  return iconv.encodingExists(cleaned) ? cleaned : null;
}

export function sniffCharset(content: Buffer, contentType?: string): string {
  if (contentType) {
    const headerMatch = /charset\s*=\s*["']?([a-z0-9_-]+)/i.exec(contentType);
    const normalized = normalizeCharset(headerMatch?.[1]);
    if (normalized) {
      return normalized;
    }
  }

  const head = content.subarray(0, 2048).toString('latin1');
  const metaCharset =
    /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_-]+)/i.exec(head) ??
    /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-z0-9_-]+)/i.exec(head);
  const fromMeta = normalizeCharset(metaCharset?.[1]);
  if (fromMeta) {
    return fromMeta;
  }

  return 'utf-8';
}

export function decodeBody(
  content: Uint8Array | Buffer,
  contentType = '',
  explicitEncoding?: string,
): string {
  let buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      buf = gunzipSync(buf);
    } catch {
      // Keep original buffer if it only looked like gzip magic bytes.
    }
  }

  const resolvedEncoding =
    normalizeCharset(explicitEncoding) ?? sniffCharset(buf, contentType);

  if (resolvedEncoding === 'utf-8') {
    return buf.toString('utf-8');
  }
  return iconv.decode(buf, resolvedEncoding);
}

function extractResponseSnippet(
  body: Uint8Array | Buffer,
  contentType?: string,
  explicitEncoding?: string,
): string | undefined {
  if (!body || body.length === 0) {
    return undefined;
  }
  try {
    const rawBuf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const slice = rawBuf.subarray(0, 4096);
    const decoded = decodeBody(slice, contentType, explicitEncoding);
    const collapsed = decoded.replace(/\s+/g, ' ').trim();
    if (!collapsed) {
      return undefined;
    }
    return collapsed.slice(0, 300);
  } catch {
    return undefined;
  }
}

function percentEncodeBuffer(buf: Buffer): string {
  let out = '';
  for (const byte of buf) {
    if (
      (byte >= 0x30 && byte <= 0x39) ||
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      byte === 0x2d ||
      byte === 0x5f ||
      byte === 0x2e ||
      byte === 0x7e
    ) {
      out += String.fromCharCode(byte);
    } else if (byte === 0x20) {
      out += '+';
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

export function encodeFormBody(data: Record<string, string>, encoding?: string): string {
  const normalized = normalizeCharset(encoding);
  if (!normalized || normalized === 'utf-8') {
    return new URLSearchParams(data).toString();
  }
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    const k = percentEncodeBuffer(iconv.encode(key, normalized));
    const v = percentEncodeBuffer(iconv.encode(value, normalized));
    pairs.push(`${k}=${v}`);
  }
  return pairs.join('&');
}

export function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error(
    typeof signal?.reason === 'string' ? signal.reason : 'Operation aborted',
  );
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.name === 'CancelledError')
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function shortReason(err: unknown): string {
  if (!err) {
    return 'time budget exceeded';
  }
  if (err instanceof SourceUnavailableError) {
    return err.message;
  }
  if (err instanceof Error) {
    return (err.message || err.name).slice(0, 140);
  }
  return String(err).slice(0, 140);
}

export class HttpClient {
  readonly timeoutMs: number;
  readonly delayMs: number;
  readonly retries: number;
  readonly retryDelayMs: number;
  readonly budgetMs: number;
  readonly encoding?: string;
  readonly sourceKey?: string;
  readonly jitterRatio: number;
  private readonly defaultHeaders: Record<string, string>;
  private readonly transport?: RawHttpTransport;
  private readonly dispatcher: Dispatcher;
  private readonly ownsDispatcher: boolean;
  private readonly limiter?: SourceRateLimiter;
  private nextAllowedAt = 0;

  constructor(options: HttpClientOptions = {}) {
    this.timeoutMs = Math.max(100, (options.timeout ?? DEFAULT_TIMEOUT) * 1000);
    this.delayMs = Math.max(0, (options.delay ?? DEFAULT_DELAY) * 1000);
    this.retries = Math.max(0, Math.floor(options.retries ?? DEFAULT_RETRIES));
    this.retryDelayMs = Math.max(0, (options.retryDelay ?? DEFAULT_RETRY_DELAY) * 1000);
    this.budgetMs = Math.max(100, (options.budget ?? DEFAULT_BUDGET) * 1000);
    this.encoding = options.encoding;
    this.transport = options.transport;
    this.sourceKey = options.sourceKey;
    this.jitterRatio =
      options.jitterRatio !== undefined
        ? Math.max(0, Math.min(1, options.jitterRatio))
        : options.transport
          ? 0
          : DEFAULT_JITTER_RATIO;

    // Only attach to the shared process-wide registry for real network clients
    // so unit tests with mocked transports remain isolated and deterministic.
    if (options.sourceKey && !options.transport) {
      this.limiter = getSourceLimiter(options.sourceKey, {
        jitterRatio: this.jitterRatio,
      });
    }

    this.defaultHeaders = {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      ...options.headers,
    };

    if (options.proxy) {
      this.dispatcher = new ProxyAgent(options.proxy);
      this.ownsDispatcher = true;
    } else {
      this.dispatcher = sharedDirectAgent;
      this.ownsDispatcher = false;
    }
  }

  async close(): Promise<void> {
    if (this.ownsDispatcher) {
      await this.dispatcher.close();
    }
  }

  private async pace(signal?: AbortSignal): Promise<void> {
    if (this.limiter) {
      await this.limiter.pace(this.delayMs, signal, this.jitterRatio);
      return;
    }
    if (this.delayMs <= 0) {
      return;
    }
    const factor =
      this.jitterRatio > 0 ? 1 + (Math.random() * 2 - 1) * this.jitterRatio : 1;
    const stepMs = Math.max(0, Math.round(this.delayMs * factor));
    const now = Date.now();
    const scheduledAt = Math.max(now, this.nextAllowedAt);
    this.nextAllowedAt = scheduledAt + stepMs;
    const waitMs = scheduledAt - now;
    if (waitMs > 0) {
      await sleep(waitMs, signal);
    }
  }

  private async executeRaw(req: RawHttpRequest): Promise<RawHttpResponse> {
    if (this.transport) {
      return this.transport(req);
    }

    const res = await undiciFetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      redirect: 'follow',
      signal: req.signal,
      dispatcher: this.dispatcher,
    });

    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    const arrayBuffer = await res.arrayBuffer();
    return {
      status: res.status,
      headers,
      body: Buffer.from(arrayBuffer),
      url: res.url,
    };
  }

  async request(url: string, options: HttpRequestOptions = {}): Promise<string> {
    const method = options.method ?? 'GET';
    const externalSignal = options.signal;
    const encoding = options.encoding ?? this.encoding;

    const headers: Record<string, string> = {
      ...this.defaultHeaders,
      ...options.headers,
    };
    if (options.referer) {
      headers.Referer = options.referer;
    }

    let body: string | undefined;
    if (method === 'POST' && options.data) {
      body = encodeFormBody(options.data, encoding);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
    }

    const maxAttempts = 1 + this.retries;
    const deadline = Date.now() + this.budgetMs;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (externalSignal?.aborted) {
        throw createAbortError(externalSignal);
      }

      this.limiter?.checkCircuit();

      const remainingBeforePace = deadline - Date.now();
      if (attempt > 0 && remainingBeforePace <= 50) {
        break;
      }

      await this.pace(externalSignal);

      if (externalSignal?.aborted) {
        throw createAbortError(externalSignal);
      }

      const remaining = deadline - Date.now();
      if (attempt > 0 && remaining <= 50) {
        break;
      }

      const clampedToBudget = remaining < this.timeoutMs;
      const attemptTimeoutMs = Math.max(
        50,
        Math.min(this.timeoutMs, Math.max(50, remaining)),
      );
      const timeoutController = new AbortController();
      const timeoutHandle = setTimeout(() => {
        timeoutController.abort(new Error(`Request timeout after ${attemptTimeoutMs}ms`));
      }, attemptTimeoutMs);

      const combinedSignal = externalSignal
        ? AbortSignal.any([externalSignal, timeoutController.signal])
        : timeoutController.signal;

      let response: RawHttpResponse;
      try {
        response = await this.executeRaw({
          method,
          url,
          headers,
          body,
          signal: combinedSignal,
        });
      } catch (err) {
        clearTimeout(timeoutHandle);
        if (externalSignal?.aborted) {
          throw createAbortError(externalSignal);
        }
        if (timeoutController.signal.aborted) {
          this.limiter?.recordFailure({ backoff: true });
          if (clampedToBudget && lastError) {
            const prevStatus =
              lastError instanceof SourceUnavailableError ? lastError.statusCode : undefined;
            const prevSnippet =
              lastError instanceof SourceUnavailableError ? lastError.responseSnippet : undefined;
            lastError = new SourceUnavailableError(
              `${shortReason(lastError)} (retry timed out after ${attemptTimeoutMs}ms budget limit)`,
              { statusCode: prevStatus, responseSnippet: prevSnippet, cause: lastError },
            );
          } else {
            lastError = new SourceUnavailableError(
              `Request timeout after ${attemptTimeoutMs}ms`,
              { cause: err },
            );
          }
        } else {
          this.limiter?.recordFailure({ backoff: false });
          lastError = err;
        }
        await this.waitBeforeRetry(attempt, maxAttempts, deadline, externalSignal);
        continue;
      } finally {
        clearTimeout(timeoutHandle);
      }

      const contentType =
        response.headers['content-type'] ?? response.headers['Content-Type'] ?? '';

      if (RETRY_STATUS_CODES.has(response.status)) {
        const responseSnippet = extractResponseSnippet(
          response.body,
          contentType,
          encoding,
        );
        this.limiter?.recordFailure({
          backoff: BACKOFF_STATUS_CODES.has(response.status),
        });
        lastError = new SourceUnavailableError(`HTTP ${response.status}`, {
          statusCode: response.status,
          responseSnippet,
        });
        await this.waitBeforeRetry(attempt, maxAttempts, deadline, externalSignal);
        continue;
      }

      if (response.status >= 400) {
        const responseSnippet = extractResponseSnippet(
          response.body,
          contentType,
          encoding,
        );
        if (response.status >= 500) {
          this.limiter?.recordFailure({ backoff: false });
        }
        throw new SourceUnavailableError(`HTTP ${response.status}`, {
          statusCode: response.status,
          responseSnippet,
        });
      }

      const decoded = decodeBody(response.body, contentType, encoding);
      if (decoded.trim().length === 0) {
        this.limiter?.recordFailure({ backoff: false });
      } else {
        this.limiter?.recordSuccess();
      }
      return decoded;
    }

    const statusCode =
      lastError instanceof SourceUnavailableError ? lastError.statusCode : undefined;
    const responseSnippet =
      lastError instanceof SourceUnavailableError ? lastError.responseSnippet : undefined;

    throw new SourceUnavailableError(
      `Unavailable after ${maxAttempts} attempt(s): ${shortReason(lastError)}`,
      { statusCode, responseSnippet, cause: lastError },
    );
  }

  private async waitBeforeRetry(
    attempt: number,
    maxAttempts: number,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (attempt + 1 >= maxAttempts) {
      return;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 50) {
      return;
    }
    const pause = Math.min(this.retryDelayMs * (attempt + 1), remaining - 50);
    if (pause > 0) {
      await sleep(pause, signal);
    }
  }

  async get(
    url: string,
    options: Omit<HttpRequestOptions, 'method' | 'data'> = {},
  ): Promise<string> {
    return this.request(url, { ...options, method: 'GET' });
  }

  async post(
    url: string,
    data: Record<string, string>,
    options: Omit<HttpRequestOptions, 'method' | 'data'> = {},
  ): Promise<string> {
    return this.request(url, { ...options, method: 'POST', data });
  }
}
