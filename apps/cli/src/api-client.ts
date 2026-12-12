import { createWriteStream, existsSync, statSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  errorResponseSchema,
  type Book,
  type BookListQuery,
  type BookListResponse,
  type CatalogCrawlState,
  type CatalogEntryListQuery,
  type CatalogEntryListResponse,
  type CatalogFeedInfo,
  type CatalogFeedListResponse,
  type CatalogSummary,
  type CategoryCount,
  type CreateSyncBatchInput,
  type CreateSyncJobInput,
  type RetrySyncJobInput,
  type SourceSearchQuery,
  type SourceSearchResponse,
  type StartCatalogCrawlInput,
  type SyncBatch,
  type SyncBatchDetail,
  type SyncBatchListResponse,
  type SyncDuplicatePolicy,
  type SyncJob,
  type SyncJobChapterFailure,
  type SyncJobChapterFailureListResponse,
  type SyncJobListQuery,
  type SyncJobListResponse,
  type UpdateCatalogCrawlInput,
  type User,
} from '@folio/dto';
import { normalizeServerUrl } from './config.js';

export type OnDuplicatePolicy = 'error' | 'replace' | 'keep';

export type CreateSyncBatchRequest = Omit<CreateSyncBatchInput, 'duplicatePolicy'> & {
  duplicatePolicy?: SyncDuplicatePolicy;
};

export interface FolioClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export interface UploadBookInput {
  filePath: string;
  title?: string;
  author?: string;
  description?: string;
  tags?: string[];
  coverPath?: string;
  onDuplicate?: OnDuplicatePolicy;
}

export interface DownloadBookResult {
  filePath: string;
  filename: string;
  bytesWritten: number;
}

export interface DeleteBookResult {
  deleted: boolean;
  id: string;
}

export class FolioApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'FolioApiError';
    this.status = status;
    this.code = code;
  }
}

function inferCoverMimeType(coverPath: string): string {
  const ext = path.extname(coverPath).toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    default:
      return 'application/octet-stream';
  }
}

export function parseContentDispositionFilename(
  headerValue: string | null,
  fallback: string,
): string {
  if (!headerValue) {
    return fallback;
  }

  const starMatch = headerValue.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i);
  if (starMatch?.[1]) {
    try {
      const decoded = path.basename(decodeURIComponent(starMatch[1].trim().replace(/^["']|["']$/g, '')));
      if (decoded && decoded !== '.' && decoded !== '..') {
        return decoded;
      }
    } catch {
      // fall through to standard filename parsing
    }
  }

  const quotedMatch = headerValue.match(/filename\s*=\s*"([^"]+)"/i);
  if (quotedMatch?.[1]) {
    const clean = path.basename(quotedMatch[1].trim());
    if (clean && clean !== '.' && clean !== '..') {
      return clean;
    }
  }

  const plainMatch = headerValue.match(/filename\s*=\s*([^;\s]+)/i);
  if (plainMatch?.[1]) {
    const clean = path.basename(plainMatch[1].trim());
    if (clean && clean !== '.' && clean !== '..') {
      return clean;
    }
  }

  return fallback;
}

async function parseErrorResponse(res: Response): Promise<FolioApiError> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    return new FolioApiError(
      res.status,
      `HTTP_${res.status}`,
      res.statusText || `HTTP ${res.status}`,
    );
  }

  if (rawText) {
    try {
      const json: unknown = JSON.parse(rawText);
      const parsed = errorResponseSchema.safeParse(json);
      if (parsed.success) {
        return new FolioApiError(
          res.status,
          parsed.data.error.code,
          parsed.data.error.message,
        );
      }
      if (
        json &&
        typeof json === 'object' &&
        'message' in json &&
        typeof (json as { message?: unknown }).message === 'string'
      ) {
        const record = json as { code?: unknown; message: string };
        return new FolioApiError(
          res.status,
          typeof record.code === 'string' ? record.code : `HTTP_${res.status}`,
          record.message,
        );
      }
    } catch {
      // non-JSON response body
    }
  }

  return new FolioApiError(
    res.status,
    `HTTP_${res.status}`,
    rawText.trim() || res.statusText || `Request failed with status ${res.status}`,
  );
}

export class FolioApiClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: FolioClientOptions) {
    if (!options.baseUrl?.trim()) {
      throw new Error('Server URL is required');
    }
    if (!options.apiKey?.trim()) {
      throw new Error('API key is required');
    }
    this.baseUrl = normalizeServerUrl(options.baseUrl);
    this.apiKey = options.apiKey.trim();
    this.fetchFn = options.fetchImpl ?? fetch;
  }

  private buildUrl(pathname: string, params?: URLSearchParams): string {
    const url = new URL(`${this.baseUrl}${pathname}`);
    if (params) {
      url.search = params.toString();
    }
    return url.toString();
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      ...extra,
    };
  }

  private async requestJson<T>(
    method: string,
    pathname: string,
    options?: {
      params?: URLSearchParams;
      body?: BodyInit;
      headers?: Record<string, string>;
    },
  ): Promise<T> {
    const res = await this.fetchFn(this.buildUrl(pathname, options?.params), {
      method,
      headers: this.authHeaders(options?.headers),
      body: options?.body,
    });

    if (!res.ok) {
      throw await parseErrorResponse(res);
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

  async whoami(): Promise<User> {
    const data = await this.requestJson<User | { user: User }>('GET', '/api/auth/me');
    if (data && typeof data === 'object' && 'user' in data && data.user) {
      return data.user;
    }
    return data as User;
  }

  async listBooks(query: Partial<BookListQuery> = {}): Promise<BookListResponse> {
    const params = new URLSearchParams();
    if (query.q !== undefined && query.q !== '') params.set('q', query.q);
    if (query.title !== undefined && query.title !== '') params.set('title', query.title);
    if (query.author !== undefined && query.author !== '') params.set('author', query.author);
    if (query.tag !== undefined && query.tag !== '') params.set('tag', query.tag);
    if (query.tags !== undefined) {
      if (Array.isArray(query.tags)) {
        for (const tag of query.tags) {
          if (tag) params.append('tags', tag);
        }
      } else if (query.tags !== '') {
        params.set('tags', query.tags);
      }
    }
    if (query.category !== undefined) params.set('category', query.category);
    if (query.serialStatus !== undefined) params.set('serialStatus', query.serialStatus);
    if (query.hasMissingChapters !== undefined) {
      params.set('hasMissingChapters', String(query.hasMissingChapters));
    }
    if (query.sort !== undefined) params.set('sort', query.sort);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));

    return this.requestJson<BookListResponse>('GET', '/api/books', { params });
  }

  async listCategories(): Promise<CategoryCount[]> {
    const data = await this.requestJson<{ items: CategoryCount[] } | CategoryCount[]>(
      'GET',
      '/api/books/categories',
    );
    return Array.isArray(data) ? data : (data.items ?? []);
  }

  async uploadBook(input: UploadBookInput): Promise<Book> {
    const form = new FormData();

    const fileBytes = await readFile(input.filePath);
    const fileBlob = new Blob([fileBytes], { type: 'text/plain; charset=utf-8' });
    form.append('file', fileBlob, path.basename(input.filePath));

    if (input.coverPath) {
      const coverBytes = await readFile(input.coverPath);
      const coverBlob = new Blob([coverBytes], { type: inferCoverMimeType(input.coverPath) });
      form.append('cover', coverBlob, path.basename(input.coverPath));
    }

    if (input.title !== undefined) {
      form.append('title', input.title);
    }
    if (input.author !== undefined) {
      form.append('author', input.author);
    }
    if (input.description !== undefined) {
      form.append('description', input.description);
    }
    if (input.onDuplicate !== undefined) {
      form.append('onDuplicate', input.onDuplicate);
    }
    if (input.tags && input.tags.length > 0) {
      for (const tag of input.tags) {
        form.append('tags', tag);
      }
    }

    const data = await this.requestJson<Book | { book: Book }>('POST', '/api/books/upload', {
      body: form,
    });
    if (data && typeof data === 'object' && 'book' in data && data.book) {
      return data.book;
    }
    return data as Book;
  }

  async downloadBook(bookId: string, outPath?: string): Promise<DownloadBookResult> {
    const res = await this.fetchFn(
      this.buildUrl(`/api/books/${encodeURIComponent(bookId)}/download`),
      {
        method: 'GET',
        headers: this.authHeaders(),
      },
    );

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    const contentDisposition = res.headers.get('content-disposition');
    const serverFilename = parseContentDispositionFilename(contentDisposition, `${bookId}.txt`);

    let destPath: string;
    if (!outPath) {
      destPath = path.resolve(process.cwd(), serverFilename);
      await mkdir(path.dirname(destPath), { recursive: true });
    } else {
      const looksLikeDir =
        outPath.endsWith('/') ||
        outPath.endsWith(path.sep) ||
        (existsSync(outPath) && statSync(outPath).isDirectory());

      if (looksLikeDir) {
        const dirPath = path.resolve(outPath);
        await mkdir(dirPath, { recursive: true });
        destPath = path.join(dirPath, serverFilename);
      } else {
        destPath = path.resolve(outPath);
        await mkdir(path.dirname(destPath), { recursive: true });
      }
    }

    if (res.body) {
      const nodeReadable = Readable.fromWeb(res.body as unknown as NodeReadableStream);
      await pipeline(nodeReadable, createWriteStream(destPath));
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      await writeFile(destPath, buf);
    }

    const fileStats = await stat(destPath);
    return {
      filePath: destPath,
      filename: path.basename(destPath),
      bytesWritten: fileStats.size,
    };
  }

  async deleteBook(bookId: string): Promise<DeleteBookResult> {
    await this.requestJson<unknown>('DELETE', `/api/books/${encodeURIComponent(bookId)}`);
    return { deleted: true, id: bookId };
  }

  async searchSources(
    keyword: string,
    opts: Omit<SourceSearchQuery, 'keyword'> = {},
  ): Promise<SourceSearchResponse> {
    const params = new URLSearchParams();
    params.set('keyword', keyword);
    if (opts.sources !== undefined) {
      if (Array.isArray(opts.sources)) {
        for (const sourceId of opts.sources) {
          if (sourceId) params.append('sources', sourceId);
        }
      } else if (opts.sources !== '') {
        params.set('sources', opts.sources);
      }
    }
    if (opts.timeout !== undefined) params.set('timeout', String(opts.timeout));
    if (opts.retries !== undefined) params.set('retries', String(opts.retries));
    if (opts.budget !== undefined) params.set('budget', String(opts.budget));

    return this.requestJson<SourceSearchResponse>('GET', '/api/sources/search', { params });
  }

  async listSyncJobs(query: Partial<SyncJobListQuery> = {}): Promise<SyncJobListResponse> {
    const params = new URLSearchParams();
    if (query.status !== undefined) params.set('status', query.status);
    if (query.sourceId !== undefined && query.sourceId !== '') params.set('sourceId', query.sourceId);
    if (query.batchId !== undefined && query.batchId !== '') params.set('batchId', query.batchId);
    if (query.page !== undefined) params.set('page', String(query.page));
    if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));

    const data = await this.requestJson<SyncJobListResponse | SyncJob[]>(
      'GET',
      '/api/sources/sync-jobs',
      { params },
    );
    if (Array.isArray(data)) {
      return {
        items: data,
        total: data.length,
        page: query.page ?? 1,
        pageSize: query.pageSize ?? Math.max(data.length, 50),
      };
    }
    return {
      items: data.items ?? [],
      total: data.total ?? (data.items?.length ?? 0),
      page: data.page ?? query.page ?? 1,
      pageSize: data.pageSize ?? query.pageSize ?? 50,
    };
  }

  async createSyncJob(input: CreateSyncJobInput): Promise<SyncJob> {
    const data = await this.requestJson<SyncJob | { job: SyncJob }>(
      'POST',
      '/api/sources/sync-jobs',
      {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      },
    );
    if (data && typeof data === 'object' && 'job' in data && data.job) {
      return data.job;
    }
    return data as SyncJob;
  }

  async getSyncJob(jobId: string): Promise<SyncJob> {
    const data = await this.requestJson<SyncJob | { job: SyncJob }>(
      'GET',
      `/api/sources/sync-jobs/${encodeURIComponent(jobId)}`,
    );
    if (data && typeof data === 'object' && 'job' in data && data.job) {
      return data.job;
    }
    return data as SyncJob;
  }

  async listSyncJobFailures(jobId: string): Promise<SyncJobChapterFailure[]> {
    const data = await this.requestJson<
      SyncJobChapterFailureListResponse | SyncJobChapterFailure[]
    >('GET', `/api/sources/sync-jobs/${encodeURIComponent(jobId)}/failures`);
    return Array.isArray(data) ? data : (data.items ?? []);
  }

  async retrySyncJob(jobId: string, input: Partial<RetrySyncJobInput> = {}): Promise<SyncJob> {
    const payload: RetrySyncJobInput = {
      mode: input.mode ?? 'resume',
      ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      ...(input.url ? { url: input.url } : {}),
    };
    const data = await this.requestJson<SyncJob | { job: SyncJob }>(
      'POST',
      `/api/sources/sync-jobs/${encodeURIComponent(jobId)}/retry`,
      {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    if (data && typeof data === 'object' && 'job' in data && data.job) {
      return data.job;
    }
    return data as SyncJob;
  }

  async createSyncBatch(input: CreateSyncBatchRequest): Promise<SyncBatchDetail> {
    const payload: CreateSyncBatchInput = {
      ...input,
      duplicatePolicy: input.duplicatePolicy ?? 'upgrade_if_better',
    };
    return this.requestJson<SyncBatchDetail>('POST', '/api/sources/sync-batches', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async listSyncBatches(): Promise<SyncBatch[]> {
    const data = await this.requestJson<SyncBatchListResponse | SyncBatch[]>(
      'GET',
      '/api/sources/sync-batches',
    );
    return Array.isArray(data) ? data : (data.items ?? []);
  }

  async getSyncBatch(batchId: string): Promise<SyncBatchDetail> {
    return this.requestJson<SyncBatchDetail>(
      'GET',
      `/api/sources/sync-batches/${encodeURIComponent(batchId)}`,
    );
  }

  async listCatalogFeeds(): Promise<CatalogFeedInfo[]> {
    const data = await this.requestJson<CatalogFeedListResponse | CatalogFeedInfo[]>(
      'GET',
      '/api/sources/catalog/feeds',
    );
    return Array.isArray(data) ? data : (data.items ?? []);
  }

  async getCatalogSummary(): Promise<CatalogSummary> {
    return this.requestJson<CatalogSummary>('GET', '/api/sources/catalog/summary');
  }

  async startCatalogCrawls(input: Partial<StartCatalogCrawlInput> = {}): Promise<CatalogSummary> {
    return this.requestJson<CatalogSummary>('POST', '/api/sources/catalog/crawls', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  async pauseAllCatalogCrawls(): Promise<CatalogSummary> {
    return this.requestJson<CatalogSummary>('POST', '/api/sources/catalog/crawls/pause-all');
  }

  async updateCatalogCrawl(
    id: string,
    input: UpdateCatalogCrawlInput,
  ): Promise<CatalogCrawlState> {
    return this.requestJson<CatalogCrawlState>(
      'PATCH',
      `/api/sources/catalog/crawls/${encodeURIComponent(id)}`,
      {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      },
    );
  }

  async listCatalogEntries(
    query: Partial<CatalogEntryListQuery> = {},
  ): Promise<CatalogEntryListResponse> {
    const params = new URLSearchParams();
    if (query.q !== undefined && query.q.trim() !== '') params.set('q', query.q.trim());
    if (query.sourceId !== undefined && query.sourceId.trim() !== '') {
      params.set('sourceId', query.sourceId.trim());
    }
    if (query.category !== undefined) params.set('category', query.category);
    if (query.status !== undefined) params.set('status', query.status);
    if (query.page !== undefined) params.set('page', String(query.page));
    if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));

    const data = await this.requestJson<CatalogEntryListResponse>(
      'GET',
      '/api/sources/catalog/entries',
      { params },
    );
    return {
      items: data.items ?? [],
      total: data.total ?? (data.items?.length ?? 0),
      page: data.page ?? query.page ?? 1,
      pageSize: data.pageSize ?? query.pageSize ?? 50,
    };
  }
}
