import type {
  AppAndroidReleaseResponse,
  AuthResponse,
  Book,
  BookDetail,
  BookListQuery,
  BookListResponse,
  BookTranslationPreference,
  BookTranslationPreferenceInput,
  CachedTranslations,
  CachedTranslationsInput,
  CategoryCount,
  ChangePasswordInput,
  ChapterDetail,
  ChapterListResponse,
  CreateSyncJobInput,
  AddCharacterExcerptInput,
  CharacterGraph,
  CharacterViewQuery,
  CreateCharacterCardInput,
  CreateCharacterLinkInput,
  UpdateCharacterCardInput,
  InBookSearchResponse,
  LoginInput,
  OidcAccount,
  OidcMobileExchangeInput,
  OidcStatus,
  ReadingCalendar,
  ReadingDay,
  ReadingProgress,
  ReadingSessionBatch,
  ReadingSessionBatchResult,
  ReadingSummary,
  ReadingYear,
  RegisterInput,
  RetrySyncJobInput,
  SourceInfo,
  SourceSearchQuery,
  SourceSearchResponse,
  SyncJob,
  SyncJobChapterFailure,
  SyncJobChapterFailureListResponse,
  SyncJobListQuery,
  SyncJobListResponse,
  TagCount,
  TranslationSettings,
  TranslationSettingsInput,
  TranslationBatchInput,
  TranslationBatchResult,
  UpdateBookInput,
  UpdateProfileInput,
  UpdateReadingProgressInput,
  User,
} from '@folio/dto';
import { Http, type QueryValue } from './http.js';
import type { AuthMode, FolioClientOptions } from './types.js';

export interface FolioClient {
  readonly baseUrl: string;
  readonly authMode: AuthMode;

  // --- Auth & OIDC ---
  login(input: LoginInput): Promise<AuthResponse>;
  register(input: RegisterInput): Promise<AuthResponse>;
  refresh(): Promise<AuthResponse>;
  logout(): Promise<void>;
  me(): Promise<User>;
  getOidcStatus(): Promise<OidcStatus>;
  getOidcAccount(): Promise<OidcAccount>;
  exchangeMobileOidcCode(input: OidcMobileExchangeInput | string): Promise<AuthResponse>;
  getOidcMobileStartUrl(): string;
  updateProfile(input: UpdateProfileInput): Promise<User>;
  changePassword(input: ChangePasswordInput): Promise<AuthResponse>;

  getTranslationSettings(): Promise<TranslationSettings | null>;
  saveTranslationSettings(input: TranslationSettingsInput): Promise<TranslationSettings>;
  testTranslationSettings(input: TranslationSettingsInput): Promise<{ translation: string }>;
  deleteTranslationSettings(): Promise<void>;
  getBookTranslationPreference(id: string): Promise<BookTranslationPreference | null>;
  saveBookTranslationPreference(id: string, input: BookTranslationPreferenceInput): Promise<BookTranslationPreference>;
  clearBookTranslations(id: string): Promise<void>;
  getCachedTranslations(id: string, index: number, input: CachedTranslationsInput, signal?: AbortSignal): Promise<CachedTranslations>;
  translateBatch(id: string, index: number, input: TranslationBatchInput, signal?: AbortSignal): Promise<TranslationBatchResult>;

  // --- Books ---
  listBooks(query?: Partial<BookListQuery>): Promise<BookListResponse>;
  getBook(id: string): Promise<BookDetail>;
  updateBook(id: string, input: UpdateBookInput): Promise<Book>;
  deleteBook(id: string): Promise<void>;
  listTags(): Promise<TagCount[]>;
  listCategories(): Promise<CategoryCount[]>;
  listMissingChapters(id: string): Promise<SyncJobChapterFailure[]>;
  listChapters(id: string): Promise<ChapterListResponse>;
  getChapter(id: string, index: number): Promise<ChapterDetail>;
  searchInBook(id: string, q: string, limit?: number): Promise<InBookSearchResponse>;
  updateReadingProgress(id: string, input: UpdateReadingProgressInput): Promise<ReadingProgress>;
  submitReadingSessions(input: ReadingSessionBatch): Promise<ReadingSessionBatchResult>;
  getReadingSummary(timeZone: string): Promise<ReadingSummary>;
  getReadingCalendar(year: number, month: number, timeZone: string): Promise<ReadingCalendar>;
  getReadingDay(date: string, timeZone: string): Promise<ReadingDay>;
  getReadingYear(year: number, timeZone: string): Promise<ReadingYear>;
  getCharacterGraph(id: string, query?: CharacterViewQuery): Promise<CharacterGraph>;
  createCharacterCard(id: string, input: CreateCharacterCardInput, query?: CharacterViewQuery): Promise<CharacterGraph>;
  updateCharacterCard(id: string, cardId: string, input: UpdateCharacterCardInput, query?: CharacterViewQuery): Promise<CharacterGraph>;
  deleteCharacterCard(id: string, cardId: string, query?: CharacterViewQuery): Promise<CharacterGraph>;
  addCharacterExcerpt(id: string, cardId: string, input: AddCharacterExcerptInput, query?: CharacterViewQuery): Promise<CharacterGraph>;
  deleteCharacterExcerpt(id: string, cardId: string, excerptId: string, query?: CharacterViewQuery): Promise<CharacterGraph>;
  createCharacterLink(id: string, input: CreateCharacterLinkInput, query?: CharacterViewQuery): Promise<CharacterGraph>;
  deleteCharacterLink(id: string, linkId: string, query?: CharacterViewQuery): Promise<CharacterGraph>;
  getBookDownloadUrl(id: string): string;
  getAuthHeaders(): Promise<Record<string, string>>;

  // --- Sources & Sync ---
  listSources(): Promise<SourceInfo[]>;
  searchSources(
    query: SourceSearchQuery | string,
    sourceIds?: string[],
  ): Promise<SourceSearchResponse>;
  listSyncJobs(query?: Partial<SyncJobListQuery>): Promise<SyncJobListResponse>;
  createSyncJob(input: CreateSyncJobInput): Promise<SyncJob>;
  getSyncJob(id: string): Promise<SyncJob>;
  cancelSyncJob(id: string): Promise<SyncJob>;
  retrySyncJob(id: string, input?: Partial<RetrySyncJobInput>): Promise<SyncJob>;
  listSyncJobFailures(id: string): Promise<SyncJobChapterFailure[]>;

  // --- App Release ---
  getAndroidRelease(): Promise<AppAndroidReleaseResponse>;
}

function buildBookListQuery(query?: Partial<BookListQuery>): Record<string, QueryValue> | undefined {
  if (!query) return undefined;
  const out: Record<string, QueryValue> = {};
  if (query.q?.trim()) out.q = query.q.trim();
  if (query.title?.trim()) out.title = query.title.trim();
  if (query.author?.trim()) out.author = query.author.trim();
  if (query.tag?.trim()) out.tag = query.tag.trim();
  if (query.tags !== undefined) {
    if (Array.isArray(query.tags)) {
      const cleaned = query.tags.map((t) => t.trim()).filter((t) => t.length > 0);
      if (cleaned.length > 0) out.tags = cleaned;
    } else if (query.tags.trim()) {
      out.tags = query.tags.trim();
    }
  }
  if (query.category) out.category = query.category;
  if (query.serialStatus) out.serialStatus = query.serialStatus;
  if (query.hasMissingChapters !== undefined) out.hasMissingChapters = query.hasMissingChapters;
  if (query.sort) out.sort = query.sort;
  if (query.limit !== undefined) out.limit = query.limit;
  if (query.offset !== undefined) out.offset = query.offset;
  return out;
}

function characterPath(id: string): string {
  return `/api/books/${encodeURIComponent(id)}/characters`;
}

function characterQuery(query?: CharacterViewQuery) {
  return {
    chapterIndex: query?.chapterIndex,
    paragraphIndex: query?.paragraphIndex,
  };
}

export function createFolioClient(options: FolioClientOptions): FolioClient {
  const http = new Http(options);

  return {
    baseUrl: http.baseUrl,
    authMode: http.authMode,

    // --- Auth & OIDC ---
    async login(input: LoginInput): Promise<AuthResponse> {
      const res = await http.request<AuthResponse>('/api/auth/login', {
        method: 'POST',
        body: input,
        skipAuth: true,
        skipAuthRefresh: true,
      });
      await http.persistAuthResponse(res);
      return res;
    },

    async register(input: RegisterInput): Promise<AuthResponse> {
      const res = await http.request<AuthResponse>('/api/auth/register', {
        method: 'POST',
        body: input,
        skipAuth: true,
        skipAuthRefresh: true,
      });
      await http.persistAuthResponse(res);
      return res;
    },

    refresh(): Promise<AuthResponse> {
      return http.refresh();
    },

    async logout(): Promise<void> {
      try {
        await http.request<void>('/api/auth/logout', {
          method: 'POST',
          skipAuthRefresh: true,
        });
      } finally {
        await http.clearTokens();
      }
    },

    me(): Promise<User> {
      return http.request<User>('/api/auth/me');
    },

    getOidcStatus(): Promise<OidcStatus> {
      return http.request<OidcStatus>('/api/auth/oidc/status', {
        skipAuth: true,
        skipAuthRefresh: true,
      });
    },

    getOidcAccount(): Promise<OidcAccount> {
      return http.request<OidcAccount>('/api/me/oidc');
    },

    async exchangeMobileOidcCode(input: OidcMobileExchangeInput | string): Promise<AuthResponse> {
      const body: OidcMobileExchangeInput =
        typeof input === 'string' ? { code: input } : { code: input.code };
      const res = await http.request<AuthResponse>('/api/auth/oidc/mobile-exchange', {
        method: 'POST',
        body,
        skipAuth: true,
        skipAuthRefresh: true,
      });
      await http.persistAuthResponse(res);
      return res;
    },

    getOidcMobileStartUrl(): string {
      return `${http.baseUrl}/api/auth/oidc/start?client=mobile`;
    },

    updateProfile(input: UpdateProfileInput): Promise<User> {
      return http.request<User>('/api/me', {
        method: 'PATCH',
        body: input,
      });
    },

    async changePassword(input: ChangePasswordInput): Promise<AuthResponse> {
      const res = await http.request<AuthResponse>('/api/me/password', {
        method: 'POST',
        body: input,
      });
      await http.persistAuthResponse(res);
      return res;
    },

    // --- Books ---
    getTranslationSettings() {
      return http.request<TranslationSettings | null>('/api/me/translation');
    },

    saveTranslationSettings(body: TranslationSettingsInput) {
      return http.request<TranslationSettings>('/api/me/translation', { method: 'PUT', body });
    },

    testTranslationSettings(body: TranslationSettingsInput) {
      return http.request<{ translation: string }>('/api/me/translation/test', { method: 'POST', body });
    },

    deleteTranslationSettings() {
      return http.request<void>('/api/me/translation', { method: 'DELETE' });
    },

    getBookTranslationPreference(id: string) {
      return http.request<BookTranslationPreference | null>(`/api/books/${encodeURIComponent(id)}/translation`);
    },

    saveBookTranslationPreference(id: string, { mode, sourceLanguage, targetLanguage }: BookTranslationPreferenceInput) {
      return http.request<BookTranslationPreference>(`/api/books/${encodeURIComponent(id)}/translation`, {
        method: 'PUT', body: { mode, sourceLanguage, targetLanguage },
      });
    },

    clearBookTranslations(id: string) {
      return http.request<void>(`/api/books/${encodeURIComponent(id)}/translations`, { method: 'DELETE' });
    },

    getCachedTranslations(id: string, index: number, body: CachedTranslationsInput, signal?: AbortSignal) {
      const { sourceLanguage, targetLanguage, chapterFingerprint } = body;
      return http.request<CachedTranslations>(
        `/api/books/${encodeURIComponent(id)}/chapters/${index}/translations`,
        { method: 'POST', body: { sourceLanguage, targetLanguage, chapterFingerprint }, signal },
      );
    },

    translateBatch(id: string, index: number, body: TranslationBatchInput, signal?: AbortSignal) {
      return http.request<TranslationBatchResult>(
        `/api/books/${encodeURIComponent(id)}/chapters/${index}/translate`,
        { method: 'POST', body, signal },
      );
    },

    listBooks(query?: Partial<BookListQuery>): Promise<BookListResponse> {
      return http.request<BookListResponse>('/api/books', {
        query: buildBookListQuery(query),
      });
    },

    getBook(id: string): Promise<BookDetail> {
      return http.request<BookDetail>(`/api/books/${encodeURIComponent(id)}`);
    },

    updateBook(id: string, input: UpdateBookInput): Promise<Book> {
      return http.request<Book>(`/api/books/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: input,
      });
    },

    deleteBook(id: string): Promise<void> {
      return http.request<void>(`/api/books/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },

    async listTags(): Promise<TagCount[]> {
      const data = await http.request<{ tags: TagCount[] }>('/api/books/tags');
      return data.tags ?? [];
    },

    async listCategories(): Promise<CategoryCount[]> {
      const data = await http.request<{ items: CategoryCount[] }>('/api/books/categories');
      return data.items ?? [];
    },

    async listMissingChapters(id: string): Promise<SyncJobChapterFailure[]> {
      const data = await http.request<SyncJobChapterFailureListResponse>(
        `/api/books/${encodeURIComponent(id)}/missing-chapters`,
      );
      return data.items ?? [];
    },

    listChapters(id: string): Promise<ChapterListResponse> {
      return http.request<ChapterListResponse>(`/api/books/${encodeURIComponent(id)}/chapters`);
    },

    getChapter(id: string, index: number): Promise<ChapterDetail> {
      return http.request<ChapterDetail>(
        `/api/books/${encodeURIComponent(id)}/chapters/${String(index)}`,
      );
    },

    searchInBook(id: string, q: string, limit?: number): Promise<InBookSearchResponse> {
      return http.request<InBookSearchResponse>(`/api/books/${encodeURIComponent(id)}/search`, {
        query: {
          q: q.trim(),
          limit,
        },
      });
    },

    updateReadingProgress(id: string, input: UpdateReadingProgressInput): Promise<ReadingProgress> {
      return http.request<ReadingProgress>(`/api/books/${encodeURIComponent(id)}/progress`, {
        method: 'PUT',
        body: input,
      });
    },

    submitReadingSessions(input: ReadingSessionBatch): Promise<ReadingSessionBatchResult> {
      return http.request<ReadingSessionBatchResult>('/api/reading/sessions', {
        method: 'POST',
        body: input,
      });
    },

    getReadingSummary(timeZone: string): Promise<ReadingSummary> {
      return http.request<ReadingSummary>('/api/reading/summary', { query: { timeZone } });
    },

    getReadingCalendar(year: number, month: number, timeZone: string): Promise<ReadingCalendar> {
      return http.request<ReadingCalendar>('/api/reading/calendar', {
        query: { year, month, timeZone },
      });
    },

    getReadingDay(date: string, timeZone: string): Promise<ReadingDay> {
      return http.request<ReadingDay>(`/api/reading/days/${encodeURIComponent(date)}`, {
        query: { timeZone },
      });
    },

    getReadingYear(year: number, timeZone: string): Promise<ReadingYear> {
      return http.request<ReadingYear>(`/api/reading/years/${encodeURIComponent(String(year))}`, {
        query: { timeZone },
      });
    },

    getCharacterGraph(id: string, query?: CharacterViewQuery): Promise<CharacterGraph> {
      return http.request<CharacterGraph>(characterPath(id), { query: characterQuery(query) });
    },

    createCharacterCard(id: string, input: CreateCharacterCardInput, query?: CharacterViewQuery): Promise<CharacterGraph> {
      return http.request<CharacterGraph>(characterPath(id), {
        method: 'POST',
        query: characterQuery(query),
        body: input,
      });
    },

    updateCharacterCard(id: string, cardId: string, input: UpdateCharacterCardInput, query?: CharacterViewQuery): Promise<CharacterGraph> {
      return http.request<CharacterGraph>(`${characterPath(id)}/${encodeURIComponent(cardId)}`, {
        method: 'PATCH',
        query: characterQuery(query),
        body: input,
      });
    },

    deleteCharacterCard(id: string, cardId: string, query?: CharacterViewQuery): Promise<CharacterGraph> {
      return http.request<CharacterGraph>(`${characterPath(id)}/${encodeURIComponent(cardId)}`, {
        method: 'DELETE',
        query: characterQuery(query),
      });
    },

    addCharacterExcerpt(id: string, cardId: string, input: AddCharacterExcerptInput, query?: CharacterViewQuery): Promise<CharacterGraph> {
      return http.request<CharacterGraph>(`${characterPath(id)}/${encodeURIComponent(cardId)}/excerpts`, {
        method: 'POST',
        query: characterQuery(query),
        body: input,
      });
    },

    deleteCharacterExcerpt(id: string, cardId: string, excerptId: string, query?: CharacterViewQuery): Promise<CharacterGraph> {
      return http.request<CharacterGraph>(
        `${characterPath(id)}/${encodeURIComponent(cardId)}/excerpts/${encodeURIComponent(excerptId)}`,
        { method: 'DELETE', query: characterQuery(query) },
      );
    },

    createCharacterLink(id: string, input: CreateCharacterLinkInput, query?: CharacterViewQuery): Promise<CharacterGraph> {
      return http.request<CharacterGraph>(`${characterPath(id)}/relations`, {
        method: 'POST',
        query: characterQuery(query),
        body: input,
      });
    },

    deleteCharacterLink(id: string, linkId: string, query?: CharacterViewQuery): Promise<CharacterGraph> {
      return http.request<CharacterGraph>(`${characterPath(id)}/relations/${encodeURIComponent(linkId)}`, {
        method: 'DELETE',
        query: characterQuery(query),
      });
    },

    getBookDownloadUrl(id: string): string {
      return `${http.baseUrl}/api/books/${encodeURIComponent(id)}/download`;
    },

    getAuthHeaders(): Promise<Record<string, string>> {
      return http.getAuthHeaders();
    },

    // --- Sources & Sync ---
    async listSources(): Promise<SourceInfo[]> {
      const data = await http.request<{ items: SourceInfo[] }>('/api/sources');
      return data.items ?? [];
    },

    searchSources(
      query: SourceSearchQuery | string,
      sourceIds?: string[],
    ): Promise<SourceSearchResponse> {
      const normalized: SourceSearchQuery =
        typeof query === 'string'
          ? { keyword: query, ...(sourceIds && sourceIds.length > 0 ? { sources: sourceIds } : {}) }
          : query;

      const params: Record<string, QueryValue> = {
        keyword: normalized.keyword.trim(),
      };
      if (normalized.sources !== undefined) {
        if (Array.isArray(normalized.sources)) {
          const cleaned = normalized.sources.map((s) => s.trim()).filter((s) => s.length > 0);
          if (cleaned.length > 0) params.sources = cleaned;
        } else if (normalized.sources.trim()) {
          params.sources = normalized.sources.trim();
        }
      }
      if (normalized.timeout !== undefined) params.timeout = normalized.timeout;
      if (normalized.retries !== undefined) params.retries = normalized.retries;
      if (normalized.budget !== undefined) params.budget = normalized.budget;

      return http.request<SourceSearchResponse>('/api/sources/search', { query: params });
    },

    listSyncJobs(query?: Partial<SyncJobListQuery>): Promise<SyncJobListResponse> {
      const params: Record<string, QueryValue> | undefined = query
        ? {
            status: query.status,
            sourceId: query.sourceId?.trim() || undefined,
            batchId: query.batchId?.trim() || undefined,
            page: query.page,
            pageSize: query.pageSize,
          }
        : undefined;
      return http.request<SyncJobListResponse>('/api/sources/sync-jobs', { query: params });
    },

    createSyncJob(input: CreateSyncJobInput): Promise<SyncJob> {
      return http.request<SyncJob>('/api/sources/sync-jobs', {
        method: 'POST',
        body: input,
      });
    },

    getSyncJob(id: string): Promise<SyncJob> {
      return http.request<SyncJob>(`/api/sources/sync-jobs/${encodeURIComponent(id)}`);
    },

    cancelSyncJob(id: string): Promise<SyncJob> {
      return http.request<SyncJob>(`/api/sources/sync-jobs/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
      });
    },

    retrySyncJob(id: string, input?: Partial<RetrySyncJobInput>): Promise<SyncJob> {
      const payload: RetrySyncJobInput = {
        mode: input?.mode ?? 'resume',
        ...(input?.sourceId ? { sourceId: input.sourceId } : {}),
        ...(input?.url ? { url: input.url } : {}),
      };
      return http.request<SyncJob>(`/api/sources/sync-jobs/${encodeURIComponent(id)}/retry`, {
        method: 'POST',
        body: payload,
      });
    },

    async listSyncJobFailures(id: string): Promise<SyncJobChapterFailure[]> {
      const data = await http.request<SyncJobChapterFailureListResponse>(
        `/api/sources/sync-jobs/${encodeURIComponent(id)}/failures`,
      );
      return data.items ?? [];
    },

    // --- App Release ---
    getAndroidRelease(): Promise<AppAndroidReleaseResponse> {
      return http.request<AppAndroidReleaseResponse>('/api/app/android', {
        skipAuth: true,
        skipAuthRefresh: true,
      });
    },
  };
}
