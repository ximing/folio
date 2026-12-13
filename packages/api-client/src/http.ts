import type { AuthResponse } from '@folio/dto';
import {
  ApiError,
  type AuthMode,
  type FolioClientOptions,
  type TokenStore,
} from './types.js';

export { ApiError };
export type { AuthMode, FolioClientOptions, TokenStore };

export type QueryValue = string | number | boolean | readonly string[] | undefined;

export interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, QueryValue>;
  /** true = do not attach Authorization header. */
  skipAuth?: boolean;
  /** true = 401 does not trigger refresh (auth endpoints; prevents loops). */
  skipAuthRefresh?: boolean;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  headers?: Record<string, string>;
}

const NOOP_TOKEN_STORE: TokenStore = {
  getAccessToken: () => null,
  getRefreshToken: () => null,
  setTokens: () => undefined,
  clear: () => undefined,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isPersonalAccessToken(token: string): boolean {
  return token.startsWith('flo_');
}

function buildUrl(baseUrl: string, path: string, query?: RequestOptions['query']): string {
  const url = `${baseUrl}${path}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== '') params.append(key, item);
      }
    } else {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs === '' ? url : `${url}?${qs}`;
}

export async function parseApiError(res: Response): Promise<ApiError> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    return new ApiError(
      res.status,
      `HTTP_${String(res.status)}`,
      res.statusText || `请求失败（${String(res.status)}）`,
    );
  }

  if (rawText !== '') {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (isRecord(parsed)) {
        if (isRecord(parsed.error)) {
          const err = parsed.error;
          const code = typeof err.code === 'string' ? err.code : `HTTP_${String(res.status)}`;
          const message =
            typeof err.message === 'string' && err.message.trim() !== ''
              ? err.message
              : `请求失败（${String(res.status)}）`;
          return new ApiError(res.status, code, message, err.details);
        }
        if (typeof parsed.message === 'string' && parsed.message.trim() !== '') {
          const code = typeof parsed.code === 'string' ? parsed.code : `HTTP_${String(res.status)}`;
          return new ApiError(res.status, code, parsed.message, parsed.details);
        }
      }
    } catch {
      // Non-JSON response body
    }
  }

  return new ApiError(
    res.status,
    `HTTP_${String(res.status)}`,
    rawText.trim() || res.statusText || `请求失败（${String(res.status)}）`,
  );
}

async function parseBody<T>(res: Response): Promise<T> {
  if (res.status === 204) {
    return undefined as T;
  }
  const text = await res.text();
  if (text.trim() === '') {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

async function settle(result: Promise<void> | void): Promise<void> {
  try {
    await result;
  } catch {
    // Store / callback failures must not mask ApiError.
  }
}

function wrapNetwork(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  return new ApiError(0, 'NETWORK_ERROR', err instanceof Error ? err.message : '网络错误');
}

function isAuthRejection(err: ApiError): boolean {
  return err.status === 401 || err.status === 403;
}

function isAuthResponseShape(value: unknown): value is AuthResponse {
  return isRecord(value) && isRecord(value.user);
}

/** Low-level HTTP transport: Bearer/Cookie auth, single-flight 401 refresh, replay once. */
export class Http {
  readonly baseUrl: string;
  readonly authMode: AuthMode;
  private readonly tokenStore: TokenStore;
  private readonly fetchImpl: typeof fetch;
  private readonly onAuthFailure?: (error: ApiError) => void | Promise<void>;
  private refreshPromise: Promise<AuthResponse> | null = null;

  constructor(options: FolioClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.authMode = options.authMode;
    this.tokenStore = options.tokenStore ?? NOOP_TOKEN_STORE;
    this.fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
    this.onAuthFailure = options.onAuthFailure;
  }

  async getAuthHeaders(): Promise<Record<string, string>> {
    const token = await this.tokenStore.getAccessToken();
    if (token !== null && token !== '') {
      return { Authorization: `Bearer ${token}` };
    }
    return {};
  }

  async persistAuthResponse(res: AuthResponse): Promise<void> {
    if (this.authMode !== 'bearer') return;
    if (typeof res.accessToken === 'string' && res.accessToken !== '') {
      await this.tokenStore.setTokens({
        accessToken: res.accessToken,
        ...(typeof res.refreshToken === 'string' && res.refreshToken !== ''
          ? { refreshToken: res.refreshToken }
          : {}),
      });
    }
  }

  async clearTokens(): Promise<void> {
    await settle(this.tokenStore.clear());
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const res = await this.send(path, options);
    return parseBody<T>(res);
  }

  /** Single-flight refresh: concurrent 401s share one POST /api/auth/refresh call. */
  refresh(): Promise<AuthResponse> {
    if (this.refreshPromise === null) {
      this.refreshPromise = this.doRefresh().finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  private async send(path: string, options: RequestOptions = {}): Promise<Response> {
    const initialToken =
      options.skipAuth === true ? undefined : await this.readStoredAccessToken();
    const first = await this.doFetch(path, options, initialToken);

    if (first.status === 401 && (await this.shouldAttemptRefresh(options, initialToken))) {
      const refreshed = await this.refresh();
      const replayToken =
        this.authMode === 'bearer' ? refreshed.accessToken : await this.readStoredAccessToken();
      const second = await this.doFetch(path, options, replayToken);
      if (!second.ok) {
        const err = await parseApiError(second);
        if (second.status === 401) {
          await settle(this.tokenStore.clear());
          await settle(this.onAuthFailure?.(err));
        }
        throw err;
      }
      return second;
    }

    if (!first.ok) {
      throw await parseApiError(first);
    }
    return first;
  }

  private async readStoredAccessToken(): Promise<string | undefined> {
    const stored = await this.tokenStore.getAccessToken();
    return stored !== null && stored !== '' ? stored : undefined;
  }

  private async shouldAttemptRefresh(
    options: RequestOptions,
    usedToken: string | undefined,
  ): Promise<boolean> {
    if (options.skipAuth === true || options.skipAuthRefresh === true) {
      return false;
    }
    if (usedToken !== undefined && isPersonalAccessToken(usedToken)) {
      return false;
    }
    if (this.authMode === 'cookie') {
      return true;
    }
    const refreshToken = await this.tokenStore.getRefreshToken();
    return refreshToken !== null && refreshToken !== '';
  }

  private async doFetch(
    path: string,
    options: RequestOptions,
    token?: string,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (options.headers !== undefined) {
      for (const [key, value] of Object.entries(options.headers)) {
        headers[key] = value;
      }
    }
    if (token !== undefined && token !== '') {
      headers.Authorization = `Bearer ${token}`;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const init: RequestInit = {
      method: options.method ?? 'GET',
      headers,
      credentials: options.credentials ?? (this.authMode === 'cookie' ? 'include' : 'omit'),
    };
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
    }
    if (options.signal !== undefined) {
      init.signal = options.signal;
    }
    try {
      return await this.fetchImpl(buildUrl(this.baseUrl, path, options.query), init);
    } catch (err) {
      throw wrapNetwork(err);
    }
  }

  private async doRefresh(): Promise<AuthResponse> {
    const refreshOpts: RequestOptions = {
      method: 'POST',
      skipAuth: true,
      skipAuthRefresh: true,
    };

    let currentRefreshToken: string | undefined;
    if (this.authMode === 'cookie') {
      refreshOpts.body = {};
    } else {
      const stored = await this.tokenStore.getRefreshToken();
      if (stored === null || stored === '') {
        const err = new ApiError(401, 'INVALID_TOKEN', '登录已过期');
        await settle(this.tokenStore.clear());
        await settle(this.onAuthFailure?.(err));
        throw err;
      }
      currentRefreshToken = stored;
      refreshOpts.body = { refreshToken: stored };
    }

    const res = await this.doFetch('/api/auth/refresh', refreshOpts);
    if (!res.ok) {
      const err = await parseApiError(res);
      if (isAuthRejection(err)) {
        await settle(this.tokenStore.clear());
        await settle(this.onAuthFailure?.(err));
      }
      throw err;
    }

    const data = await parseBody<unknown>(res);
    if (!isAuthResponseShape(data)) {
      throw new ApiError(0, 'INVALID_RESPONSE', '响应格式错误');
    }

    if (this.authMode === 'bearer') {
      if (typeof data.accessToken !== 'string' || data.accessToken === '') {
        throw new ApiError(0, 'INVALID_RESPONSE', '响应缺少访问令牌');
      }
      await this.tokenStore.setTokens({
        accessToken: data.accessToken,
        refreshToken:
          typeof data.refreshToken === 'string' && data.refreshToken !== ''
            ? data.refreshToken
            : currentRefreshToken,
      });
    }

    return data;
  }
}
