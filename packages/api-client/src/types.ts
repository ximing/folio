export type AuthMode = 'bearer' | 'cookie';

export interface AuthTokens {
  accessToken: string;
  refreshToken?: string;
}

export interface TokenStore {
  getAccessToken(): Promise<string | null> | string | null;
  getRefreshToken(): Promise<string | null> | string | null;
  setTokens(tokens: AuthTokens): Promise<void> | void;
  clear(): Promise<void> | void;
}

/** Client error compatible with `{ error: { code, message, details? } }` and plain error bodies. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export interface FolioClientOptions {
  /** API root, e.g. `''` (web same-origin) or `'https://folio.example.com'`. */
  baseUrl: string;
  authMode: AuthMode;
  tokenStore?: TokenStore;
  fetchImpl?: typeof fetch;
  onAuthFailure?: (error: ApiError) => void | Promise<void>;
}
