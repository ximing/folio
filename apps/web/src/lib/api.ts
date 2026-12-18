import type {
  AccessTokenItem,
  AuthResponse,
  Book,
  BookDetail,
  BookTranslationPreference,
  BookTranslationPreferenceInput,
  CachedTranslations,
  CachedTranslationsInput,
  BookListQuery,
  BookListResponse,
  CatalogCrawlState,
  CatalogEntryListQuery,
  CatalogEntryListResponse,
  CatalogFeedInfo,
  CatalogFeedListResponse,
  CatalogSummary,
  AddCharacterExcerptInput,
  CharacterGraph,
  CharacterViewQuery,
  CreateCharacterCardInput,
  CreateCharacterLinkInput,
  CategoryCount,
  ChangePasswordInput,
  ChapterDetail,
  ChapterListResponse,
  CreateAccessTokenInput,
  CreateAccessTokenResponse,
  CreateSyncBatchInput,
  CreateSyncJobInput,
  UpdateCharacterCardInput,
  InBookSearchResponse,
  LoginInput,
  OidcAccount,
  OidcStatus,
  ReadingCalendar,
  ReadingDay,
  ReadingProgress,
  ReadingSessionBatchResult,
  ReadingSessionInput,
  ReadingSummary,
  ReadingYear,
  RegisterInput,
  RetrySyncJobInput,
  SourceInfo,
  SourceSearchResponse,
  StartCatalogCrawlInput,
  SyncBatch,
  SyncBatchDetail,
  SyncBatchListResponse,
  SyncDuplicatePolicy,
  SyncJob,
  SyncJobChapterFailure,
  SyncJobChapterFailureListResponse,
  SyncJobListQuery,
  SyncJobListResponse,
  TagCount,
  TranslationBatchInput,
  TranslationBatchResult,
  TranslationSettings,
  TranslationSettingsInput,
  UpdateBookInput,
  UpdateCatalogCrawlInput,
  UpdateProfileInput,
  UpdateReadingProgressInput,
  User,
} from '@folio/dto';
import {
  characterGraphSchema,
  readingCalendarSchema,
  readingDaySchema,
  readingSessionBatchResultSchema,
  readingSummarySchema,
  readingYearSchema,
} from '@folio/dto';

export type CreateSyncBatchRequest = Omit<CreateSyncBatchInput, 'duplicatePolicy'> & {
  duplicatePolicy?: SyncDuplicatePolicy;
};

export type OnDuplicatePolicy = 'error' | 'replace' | 'keep';

export interface UploadBookFormInput {
  file: File;
  cover?: File | null;
  title?: string;
  author?: string;
  description?: string;
  tags?: string[];
  onDuplicate?: OnDuplicatePolicy;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function parseApiError(res: Response): Promise<ApiError> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    return new ApiError(res.status, `HTTP_${res.status}`, res.statusText || `请求失败 (${res.status})`);
  }

  if (rawText) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>;
        if (rec.error && typeof rec.error === 'object') {
          const err = rec.error as Record<string, unknown>;
          const code = typeof err.code === 'string' ? err.code : `HTTP_${res.status}`;
          const message =
            typeof err.message === 'string' && err.message.trim()
              ? err.message
              : `请求失败 (${res.status})`;
          return new ApiError(res.status, code, message, err.details);
        }
        if (typeof rec.message === 'string' && rec.message.trim()) {
          const code = typeof rec.code === 'string' ? rec.code : `HTTP_${res.status}`;
          return new ApiError(res.status, code, rec.message);
        }
      }
    } catch {
      // Non-JSON response body
    }
  }

  return new ApiError(
    res.status,
    `HTTP_${res.status}`,
    rawText.trim() || res.statusText || `请求失败 (${res.status})`,
  );
}

export interface ApiClientOptions {
  fetchImpl?: typeof fetch;
}

const NO_REFRESH_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
  '/api/auth/oidc/status',
]);

function characterUrl(id: string, query: CharacterViewQuery = {}, suffix = ''): string {
  return withQuery(`/api/books/${encodeURIComponent(id)}/characters${suffix}`, {
    chapterIndex: query.chapterIndex,
    paragraphIndex: query.paragraphIndex,
  });
}

function withQuery(path: string, query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function parseContract<T>(schema: { safeParse: (data: unknown) => { success: true; data: T } | { success: false } }, data: unknown, message: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new ApiError(422, 'BAD_RESPONSE', message);
  return parsed.data;
}

function unwrapUser(data: User | { user: User }): User {
  if (data && typeof data === 'object' && 'user' in data && data.user) {
    return data.user;
  }
  return data as User;
}

function unwrapSyncJob(data: SyncJob | { job: SyncJob }): SyncJob {
  if (data && typeof data === 'object' && 'job' in data && data.job) {
    return data.job;
  }
  return data as SyncJob;
}

export function createApiClient(options: ApiClientOptions = {}) {
  const fetchFn: typeof fetch = options.fetchImpl ?? ((...args) => fetch(...args));
  let refreshPromise: Promise<boolean> | null = null;

  async function tryRefreshSession(): Promise<boolean> {
    if (!refreshPromise) {
      refreshPromise = (async () => {
        try {
          const res = await fetchFn('/api/auth/refresh', {
            method: 'POST',
            credentials: 'include',
          });
          return res.ok;
        } catch {
          return false;
        } finally {
          refreshPromise = null;
        }
      })();
    }
    return refreshPromise;
  }

  async function request<T>(
    method: string,
    path: string,
    opts?: {
      body?: BodyInit;
      json?: unknown;
      skipAuthRefresh?: boolean;
      keepalive?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<T> {
    const headers: Record<string, string> = {};
    let body = opts?.body;
    if (opts?.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }

    const doFetch = () =>
      fetchFn(path, {
        method,
        credentials: 'include',
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        signal: opts?.signal,
        keepalive: opts?.keepalive,
        body,
      });

    let res = await doFetch();

    const pathname = path.split('?')[0] ?? path;
    if (
      res.status === 401 &&
      !opts?.skipAuthRefresh &&
      !NO_REFRESH_PATHS.has(pathname) &&
      !(opts?.body instanceof FormData)
    ) {
      const refreshed = await tryRefreshSession();
      if (refreshed) {
        res = await doFetch();
      }
    }

    if (!res.ok) {
      throw await parseApiError(res);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    const text = await res.text();
    if (!text.trim()) {
      return undefined as T;
    }

    return JSON.parse(text) as T;
  }

  return {
    // --- Auth & OIDC ---
    async getMe(): Promise<User> {
      const data = await request<User | { user: User }>('GET', '/api/auth/me');
      return unwrapUser(data);
    },

    async login(input: LoginInput): Promise<User> {
      const data = await request<AuthResponse>('POST', '/api/auth/login', {
        json: input,
        skipAuthRefresh: true,
      });
      return data.user;
    },

    async register(input: RegisterInput): Promise<User> {
      const data = await request<AuthResponse>('POST', '/api/auth/register', {
        json: input,
        skipAuthRefresh: true,
      });
      return data.user;
    },

    async logout(): Promise<void> {
      await request<void>('POST', '/api/auth/logout', { skipAuthRefresh: true });
    },

    async getOidcStatus(): Promise<OidcStatus> {
      return request<OidcStatus>('GET', '/api/auth/oidc/status', { skipAuthRefresh: true });
    },

    async getOidcAccount(): Promise<OidcAccount> {
      return request<OidcAccount>('GET', '/api/me/oidc');
    },

    // --- Reading translation ---
    async getTranslationSettings() {
      return (await request<TranslationSettings | null>('GET', '/api/me/translation')) ?? null;
    },

    saveTranslationSettings(input: TranslationSettingsInput) {
      return request<TranslationSettings>('PUT', '/api/me/translation', { json: input });
    },

    testTranslationSettings(input: TranslationSettingsInput) {
      return request<{ translation: string }>('POST', '/api/me/translation/test', { json: input });
    },

    deleteTranslationSettings() {
      return request<void>('DELETE', '/api/me/translation');
    },

    async getBookTranslationPreference(bookId: string) {
      return (await request<BookTranslationPreference | null>('GET',
        '/api/books/' + encodeURIComponent(bookId) + '/translation')) ?? null;
    },

    saveBookTranslationPreference(bookId: string, input: BookTranslationPreferenceInput) {
      return request<BookTranslationPreference>('PUT',
        '/api/books/' + encodeURIComponent(bookId) + '/translation', { json: input });
    },

    clearBookTranslations(bookId: string) {
      return request<void>('DELETE', '/api/books/' + encodeURIComponent(bookId) + '/translations');
    },

    getCachedTranslations(bookId: string, index: number,
      { sourceLanguage, targetLanguage, chapterFingerprint }: CachedTranslationsInput,
      signal?: AbortSignal,
    ) {
      return request<CachedTranslations>('POST',
        '/api/books/' + encodeURIComponent(bookId) + '/chapters/' + index + '/translations',
        { json: { sourceLanguage, targetLanguage, chapterFingerprint }, signal },
      );
    },

    translateBatch(bookId: string, index: number, input: TranslationBatchInput, signal?: AbortSignal) {
      return request<TranslationBatchResult>(
        'POST',
        `/api/books/${encodeURIComponent(bookId)}/chapters/${index}/translate`,
        { json: input, signal },
      );
    },

    // --- Profile & APP Keys ---
    async updateProfile(input: UpdateProfileInput): Promise<User> {
      const data = await request<User | { user: User }>('PATCH', '/api/me', { json: input });
      return unwrapUser(data);
    },

    async changePassword(input: ChangePasswordInput): Promise<User> {
      const data = await request<AuthResponse>('POST', '/api/me/password', { json: input });
      return data.user;
    },

    async listAccessTokens(): Promise<AccessTokenItem[]> {
      const data = await request<{ items: AccessTokenItem[] } | AccessTokenItem[]>(
        'GET',
        '/api/tokens',
      );
      return Array.isArray(data) ? data : (data.items ?? []);
    },

    async createAccessToken(input: CreateAccessTokenInput): Promise<CreateAccessTokenResponse> {
      return request<CreateAccessTokenResponse>('POST', '/api/tokens', { json: input });
    },

    async deleteAccessToken(id: string): Promise<void> {
      await request<void>('DELETE', `/api/tokens/${encodeURIComponent(id)}`);
    },

    // --- Books ---
    async listBooks(query: Partial<BookListQuery> = {}): Promise<BookListResponse> {
      const params = new URLSearchParams();
      if (query.q?.trim()) params.set('q', query.q.trim());
      if (query.title?.trim()) params.set('title', query.title.trim());
      if (query.author?.trim()) params.set('author', query.author.trim());
      if (query.tag?.trim()) params.set('tag', query.tag.trim());
      if (query.tags !== undefined) {
        if (Array.isArray(query.tags)) {
          for (const tag of query.tags) {
            if (tag.trim()) params.append('tags', tag.trim());
          }
        } else if (query.tags.trim()) {
          params.set('tags', query.tags.trim());
        }
      }
      if (query.category) params.set('category', query.category);
      if (query.serialStatus) params.set('serialStatus', query.serialStatus);
      if (query.hasMissingChapters !== undefined) {
        params.set('hasMissingChapters', String(query.hasMissingChapters));
      }
      if (query.sort) params.set('sort', query.sort);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      if (query.offset !== undefined) params.set('offset', String(query.offset));
      const qs = params.toString();
      return request<BookListResponse>('GET', qs ? `/api/books?${qs}` : '/api/books');
    },

    async listBookTags(): Promise<TagCount[]> {
      const data = await request<{ tags: TagCount[] }>('GET', '/api/books/tags');
      return data.tags ?? [];
    },

    async listCategories(): Promise<CategoryCount[]> {
      const data = await request<{ items: CategoryCount[] } | CategoryCount[]>(
        'GET',
        '/api/books/categories',
      );
      return Array.isArray(data) ? data : (data.items ?? []);
    },

    async uploadBook(input: UploadBookFormInput): Promise<Book> {
      const form = new FormData();
      form.append('file', input.file, input.file.name);
      if (input.cover) {
        form.append('cover', input.cover, input.cover.name);
      }
      if (input.title !== undefined && input.title.trim()) {
        form.append('title', input.title.trim());
      }
      if (input.author !== undefined) {
        form.append('author', input.author.trim());
      }
      if (input.description !== undefined && input.description.trim()) {
        form.append('description', input.description.trim());
      }
      if (input.tags && input.tags.length > 0) {
        form.append('tags', JSON.stringify(input.tags));
      }
      if (input.onDuplicate) {
        form.append('onDuplicate', input.onDuplicate);
      }
      return request<Book>('POST', '/api/books/upload', { body: form });
    },

    async getBook(id: string): Promise<BookDetail> {
      return request<BookDetail>('GET', `/api/books/${encodeURIComponent(id)}`);
    },

    async listBookMissingChapters(bookId: string): Promise<SyncJobChapterFailure[]> {
      const data = await request<SyncJobChapterFailureListResponse | SyncJobChapterFailure[]>(
        'GET',
        `/api/books/${encodeURIComponent(bookId)}/missing-chapters`,
      );
      return Array.isArray(data) ? data : (data.items ?? []);
    },

    async updateBook(id: string, input: UpdateBookInput): Promise<Book> {
      return request<Book>('PATCH', `/api/books/${encodeURIComponent(id)}`, { json: input });
    },

    async deleteBook(id: string): Promise<void> {
      await request<void>('DELETE', `/api/books/${encodeURIComponent(id)}`);
    },

    async uploadBookCover(id: string, file: File): Promise<Book> {
      const form = new FormData();
      form.append('file', file, file.name);
      return request<Book>('POST', `/api/books/${encodeURIComponent(id)}/cover`, { body: form });
    },

    async deleteBookCover(id: string): Promise<Book> {
      return request<Book>('DELETE', `/api/books/${encodeURIComponent(id)}/cover`);
    },

    getBookDownloadUrl(id: string): string {
      return `/api/books/${encodeURIComponent(id)}/download`;
    },

    async listBookChapters(id: string): Promise<ChapterListResponse> {
      return request<ChapterListResponse>('GET', `/api/books/${encodeURIComponent(id)}/chapters`);
    },

    async getBookChapter(id: string, index: number): Promise<ChapterDetail> {
      return request<ChapterDetail>(
        'GET',
        `/api/books/${encodeURIComponent(id)}/chapters/${index}`,
      );
    },

    async searchBookContent(id: string, q: string, limit = 50): Promise<InBookSearchResponse> {
      const params = new URLSearchParams({ q: q.trim(), limit: String(limit) });
      return request<InBookSearchResponse>(
        'GET',
        `/api/books/${encodeURIComponent(id)}/search?${params.toString()}`,
      );
    },

    async updateReadingProgress(
      id: string,
      input: UpdateReadingProgressInput,
    ): Promise<ReadingProgress> {
      return request<ReadingProgress>('PUT', `/api/books/${encodeURIComponent(id)}/progress`, {
        json: input, keepalive: true,
      });
    },

    async submitReadingSessions(input: { sessions: ReadingSessionInput[] }): Promise<ReadingSessionBatchResult> {
      const data = await request<unknown>('POST', '/api/reading/sessions', {
        json: { sessions: input.sessions },
        keepalive: true,
      });
      return parseContract(readingSessionBatchResultSchema, data, '阅读记录响应无法识别');
    },

    async getReadingSummary(timeZone: string): Promise<ReadingSummary> {
      const data = await request<unknown>('GET', withQuery('/api/reading/summary', { timeZone }));
      return parseContract(readingSummarySchema, data, '阅读统计响应无法识别');
    },

    async getReadingCalendar(year: number, month: number, timeZone: string): Promise<ReadingCalendar> {
      const data = await request<unknown>('GET', withQuery('/api/reading/calendar', { year, month, timeZone }));
      return parseContract(readingCalendarSchema, data, '阅读日历响应无法识别');
    },

    async getReadingDay(date: string, timeZone: string): Promise<ReadingDay> {
      const data = await request<unknown>('GET', withQuery(`/api/reading/days/${encodeURIComponent(date)}`, { timeZone }));
      return parseContract(readingDaySchema, data, '当日阅读响应无法识别');
    },

    async getReadingYear(year: number, timeZone: string): Promise<ReadingYear> {
      const data = await request<unknown>('GET', withQuery(`/api/reading/years/${encodeURIComponent(String(year))}`, { timeZone }));
      return parseContract(readingYearSchema, data, '年度报告响应无法识别');
    },

    async getCharacterGraph(id: string, query: CharacterViewQuery = {}): Promise<CharacterGraph> {
      const data = await request<unknown>('GET', characterUrl(id, query));
      return parseContract(characterGraphSchema, data, '人物关系响应无法识别');
    },

    async createCharacterCard(id: string, input: CreateCharacterCardInput, query: CharacterViewQuery = {}): Promise<CharacterGraph> {
      const data = await request<unknown>('POST', characterUrl(id, query), { json: input });
      return parseContract(characterGraphSchema, data, '人物卡片响应无法识别');
    },

    async updateCharacterCard(id: string, cardId: string, input: UpdateCharacterCardInput, query: CharacterViewQuery = {}): Promise<CharacterGraph> {
      const data = await request<unknown>('PATCH', characterUrl(id, query, `/${encodeURIComponent(cardId)}`), { json: input });
      return parseContract(characterGraphSchema, data, '人物卡片响应无法识别');
    },

    async deleteCharacterCard(id: string, cardId: string, query: CharacterViewQuery = {}): Promise<CharacterGraph> {
      const data = await request<unknown>('DELETE', characterUrl(id, query, `/${encodeURIComponent(cardId)}`));
      return parseContract(characterGraphSchema, data, '人物卡片响应无法识别');
    },

    async addCharacterExcerpt(id: string, cardId: string, input: AddCharacterExcerptInput, query: CharacterViewQuery = {}): Promise<CharacterGraph> {
      const data = await request<unknown>(
        'POST',
        characterUrl(id, query, `/${encodeURIComponent(cardId)}/excerpts`),
        { json: input },
      );
      return parseContract(characterGraphSchema, data, '人物卡片响应无法识别');
    },

    async deleteCharacterExcerpt(id: string, cardId: string, excerptId: string, query: CharacterViewQuery = {}): Promise<CharacterGraph> {
      const data = await request<unknown>(
        'DELETE',
        characterUrl(id, query, `/${encodeURIComponent(cardId)}/excerpts/${encodeURIComponent(excerptId)}`),
      );
      return parseContract(characterGraphSchema, data, '人物卡片响应无法识别');
    },

    async createCharacterLink(id: string, input: CreateCharacterLinkInput, query: CharacterViewQuery = {}): Promise<CharacterGraph> {
      const data = await request<unknown>('POST', characterUrl(id, query, '/relations'), { json: input });
      return parseContract(characterGraphSchema, data, '人物关系响应无法识别');
    },

    async deleteCharacterLink(id: string, linkId: string, query: CharacterViewQuery = {}): Promise<CharacterGraph> {
      const data = await request<unknown>('DELETE', characterUrl(id, query, `/relations/${encodeURIComponent(linkId)}`));
      return parseContract(characterGraphSchema, data, '人物关系响应无法识别');
    },

    // --- Book Sources & Sync Jobs ---
    async listSources(): Promise<SourceInfo[]> {
      const data = await request<{ items: SourceInfo[] } | SourceInfo[]>('GET', '/api/sources');
      return Array.isArray(data) ? data : (data.items ?? []);
    },

    async searchSources(keyword: string, sourceIds?: string[]): Promise<SourceSearchResponse> {
      const params = new URLSearchParams({ keyword: keyword.trim() });
      if (sourceIds && sourceIds.length > 0) {
        for (const id of sourceIds) {
          if (id.trim()) params.append('sources', id.trim());
        }
      }
      return request<SourceSearchResponse>('GET', `/api/sources/search?${params.toString()}`);
    },

    async listSyncJobs(params?: Partial<SyncJobListQuery>): Promise<SyncJobListResponse> {
      const qs = new URLSearchParams();
      if (params?.status) qs.set('status', params.status);
      if (params?.sourceId?.trim()) qs.set('sourceId', params.sourceId.trim());
      if (params?.batchId?.trim()) qs.set('batchId', params.batchId.trim());
      if (params?.page !== undefined) qs.set('page', String(params.page));
      if (params?.pageSize !== undefined) qs.set('pageSize', String(params.pageSize));
      const queryStr = qs.toString();
      const data = await request<SyncJobListResponse | SyncJob[]>(
        'GET',
        queryStr ? `/api/sources/sync-jobs?${queryStr}` : '/api/sources/sync-jobs',
      );
      if (Array.isArray(data)) {
        return {
          items: data,
          total: data.length,
          page: params?.page ?? 1,
          pageSize: params?.pageSize ?? Math.max(data.length, 50),
        };
      }
      return {
        items: data.items ?? [],
        total: data.total ?? (data.items?.length ?? 0),
        page: data.page ?? params?.page ?? 1,
        pageSize: data.pageSize ?? params?.pageSize ?? 50,
      };
    },

    async createSyncJob(input: CreateSyncJobInput): Promise<SyncJob> {
      const data = await request<SyncJob | { job: SyncJob }>('POST', '/api/sources/sync-jobs', {
        json: input,
      });
      return unwrapSyncJob(data);
    },

    async getSyncJob(id: string): Promise<SyncJob> {
      const data = await request<SyncJob | { job: SyncJob }>(
        'GET',
        `/api/sources/sync-jobs/${encodeURIComponent(id)}`,
      );
      return unwrapSyncJob(data);
    },

    async cancelSyncJob(id: string): Promise<SyncJob> {
      const data = await request<SyncJob | { job: SyncJob }>(
        'POST',
        `/api/sources/sync-jobs/${encodeURIComponent(id)}/cancel`,
      );
      return unwrapSyncJob(data);
    },

    async listSyncJobFailures(jobId: string): Promise<SyncJobChapterFailure[]> {
      const data = await request<SyncJobChapterFailureListResponse | SyncJobChapterFailure[]>(
        'GET',
        `/api/sources/sync-jobs/${encodeURIComponent(jobId)}/failures`,
      );
      return Array.isArray(data) ? data : (data.items ?? []);
    },

    async retrySyncJob(jobId: string, input?: Partial<RetrySyncJobInput>): Promise<SyncJob> {
      const payload: RetrySyncJobInput = {
        mode: input?.mode ?? 'resume',
        ...(input?.sourceId ? { sourceId: input.sourceId } : {}),
        ...(input?.url ? { url: input.url } : {}),
      };
      const data = await request<SyncJob | { job: SyncJob }>(
        'POST',
        `/api/sources/sync-jobs/${encodeURIComponent(jobId)}/retry`,
        { json: payload },
      );
      return unwrapSyncJob(data);
    },

    async createSyncBatch(input: CreateSyncBatchRequest): Promise<SyncBatchDetail> {
      const payload: CreateSyncBatchInput = {
        ...input,
        duplicatePolicy: input.duplicatePolicy ?? 'upgrade_if_better',
      };
      return request<SyncBatchDetail>('POST', '/api/sources/sync-batches', {
        json: payload,
      });
    },

    async listSyncBatches(): Promise<SyncBatch[]> {
      const data = await request<SyncBatchListResponse | SyncBatch[]>(
        'GET',
        '/api/sources/sync-batches',
      );
      return Array.isArray(data) ? data : (data.items ?? []);
    },

    async getSyncBatch(batchId: string): Promise<SyncBatchDetail> {
      return request<SyncBatchDetail>(
        'GET',
        `/api/sources/sync-batches/${encodeURIComponent(batchId)}`,
      );
    },

    // --- Site-wide Catalog Crawl & Dedup Pool ---
    async listCatalogFeeds(): Promise<CatalogFeedInfo[]> {
      const data = await request<CatalogFeedListResponse | CatalogFeedInfo[]>(
        'GET',
        '/api/sources/catalog/feeds',
      );
      return Array.isArray(data) ? data : (data.items ?? []);
    },

    async getCatalogSummary(): Promise<CatalogSummary> {
      return request<CatalogSummary>('GET', '/api/sources/catalog/summary');
    },

    async startCatalogCrawls(
      input: Partial<StartCatalogCrawlInput> = {},
    ): Promise<CatalogSummary> {
      return request<CatalogSummary>('POST', '/api/sources/catalog/crawls', {
        json: input,
      });
    },

    async pauseAllCatalogCrawls(): Promise<CatalogSummary> {
      return request<CatalogSummary>('POST', '/api/sources/catalog/crawls/pause-all');
    },

    async updateCatalogCrawl(
      id: string,
      input: UpdateCatalogCrawlInput,
    ): Promise<CatalogCrawlState> {
      return request<CatalogCrawlState>(
        'PATCH',
        `/api/sources/catalog/crawls/${encodeURIComponent(id)}`,
        { json: input },
      );
    },

    async listCatalogEntries(
      params?: Partial<CatalogEntryListQuery>,
    ): Promise<CatalogEntryListResponse> {
      const qs = new URLSearchParams();
      if (params?.q?.trim()) qs.set('q', params.q.trim());
      if (params?.sourceId?.trim()) qs.set('sourceId', params.sourceId.trim());
      if (params?.category) qs.set('category', params.category);
      if (params?.status) qs.set('status', params.status);
      if (params?.page !== undefined) qs.set('page', String(params.page));
      if (params?.pageSize !== undefined) qs.set('pageSize', String(params.pageSize));
      const queryStr = qs.toString();
      const data = await request<CatalogEntryListResponse>(
        'GET',
        queryStr ? `/api/sources/catalog/entries?${queryStr}` : '/api/sources/catalog/entries',
      );
      return {
        items: data.items ?? [],
        total: data.total ?? (data.items?.length ?? 0),
        page: data.page ?? params?.page ?? 1,
        pageSize: data.pageSize ?? params?.pageSize ?? 50,
      };
    },
  };
}

export const api = createApiClient();
