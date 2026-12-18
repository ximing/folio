import type { AuthResponse, User } from '@folio/dto';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  createFolioClient,
  type AuthTokens,
  type TokenStore,
} from '../src/index.js';

const SAMPLE_USER: User = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'ada@example.com',
  displayName: 'Ada',
  avatarUrl: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

function makeMemoryStore(initial?: AuthTokens | null) {
  let tokens: AuthTokens | null = initial ?? null;
  let cleared = false;
  const store: TokenStore & {
    get tokens(): AuthTokens | null;
    get cleared(): boolean;
  } = {
    get tokens() {
      return tokens;
    },
    get cleared() {
      return cleared;
    },
    getAccessToken: () => tokens?.accessToken ?? null,
    getRefreshToken: () => tokens?.refreshToken ?? null,
    setTokens: (next) => {
      tokens = { ...next };
      cleared = false;
    },
    clear: () => {
      tokens = null;
      cleared = true;
    },
  };
  return store;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function headerOf(init: RequestInit | undefined, name: string): string {
  const headers = init?.headers;
  if (!headers) return '';
  if (headers instanceof Headers) return headers.get(name) ?? '';
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return found?.[1] ?? '';
  }
  const rec = headers as Record<string, string>;
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === name.toLowerCase()) return v;
  }
  return '';
}

describe('@folio/api-client', () => {
  it('injects Bearer access token and exposes getAuthHeaders / URL helpers', async () => {
    const store = makeMemoryStore({ accessToken: 'jwt-access-1', refreshToken: 'jwt-refresh-1' });
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return jsonResponse(200, SAMPLE_USER);
    };

    const client = createFolioClient({
      baseUrl: 'https://folio.example.com/',
      authMode: 'bearer',
      tokenStore: store,
      fetchImpl,
    });

    const user = await client.me();
    expect(user.email).toBe('ada@example.com');
    expect(calls[0]?.url).toBe('https://folio.example.com/api/auth/me');
    expect(headerOf(calls[0]?.init, 'Authorization')).toBe('Bearer jwt-access-1');
    expect(calls[0]?.init?.credentials).toBe('omit');

    expect(await client.getAuthHeaders()).toEqual({ Authorization: 'Bearer jwt-access-1' });
    expect(client.getOidcMobileStartUrl()).toBe(
      'https://folio.example.com/api/auth/oidc/start?client=mobile',
    );
    expect(client.getBookDownloadUrl('book-1')).toBe(
      'https://folio.example.com/api/books/book-1/download',
    );
  });

  it('performs single-flight refresh on concurrent 401s, updates tokens, and replays', async () => {
    const store = makeMemoryStore({ accessToken: 'expired-at', refreshToken: 'rt-1' });
    let refreshCount = 0;
    const calls: Array<{ url: string; auth: string; body?: string }> = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const auth = headerOf(init, 'Authorization');
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, auth, body });

      if (url.endsWith('/api/auth/refresh')) {
        refreshCount += 1;
        // Small async delay to ensure concurrent 401s coalesce into one refresh
        await new Promise((r) => setTimeout(r, 15));
        const res: AuthResponse = {
          user: SAMPLE_USER,
          accessToken: 'fresh-at',
          refreshToken: 'rt-2',
        };
        return jsonResponse(200, res);
      }

      if (auth !== 'Bearer fresh-at') {
        return jsonResponse(401, {
          error: { code: 'INVALID_TOKEN', message: '登录已过期' },
        });
      }

      if (url.endsWith('/api/auth/me')) return jsonResponse(200, SAMPLE_USER);
      return jsonResponse(200, { tags: [{ name: '科幻', count: 3 }] });
    };

    const client = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      tokenStore: store,
      fetchImpl,
    });

    const [me, tags] = await Promise.all([client.me(), client.listTags()]);
    expect(me.id).toBe(SAMPLE_USER.id);
    expect(tags).toEqual([{ name: '科幻', count: 3 }]);
    expect(refreshCount).toBe(1);
    expect(store.tokens).toEqual({ accessToken: 'fresh-at', refreshToken: 'rt-2' });

    const refreshCall = calls.find((c) => c.url.endsWith('/api/auth/refresh'));
    expect(refreshCall?.auth).toBe('');
    expect(JSON.parse(refreshCall?.body ?? '{}')).toEqual({ refreshToken: 'rt-1' });
  });

  it('clears tokenStore and invokes onAuthFailure once when refresh fails with 401', async () => {
    const store = makeMemoryStore({ accessToken: 'expired-at', refreshToken: 'dead-rt' });
    const onAuthFailure = vi.fn();

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse(401, {
          error: { code: 'INVALID_TOKEN', message: '刷新令牌失效' },
        });
      }
      return jsonResponse(401, {
        error: { code: 'INVALID_TOKEN', message: '访问令牌过期' },
      });
    };

    const client = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      tokenStore: store,
      fetchImpl,
      onAuthFailure,
    });

    const results = await Promise.allSettled([client.me(), client.listTags()]);
    expect(results[0]?.status).toBe('rejected');
    expect(results[1]?.status).toBe('rejected');
    if (results[0]?.status === 'rejected') {
      expect(results[0].reason).toBeInstanceOf(ApiError);
      expect(results[0].reason).toMatchObject({
        status: 401,
        code: 'INVALID_TOKEN',
        message: '刷新令牌失效',
      });
    }
    expect(store.cleared).toBe(true);
    expect(store.tokens).toBeNull();
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
  });

  it('does NOT attempt refresh on 401 when using a flo_ PAT', async () => {
    const store = makeMemoryStore({
      accessToken: 'flo_abcdefghijklmnopqrstuvwxyz0123456789ABCD',
      refreshToken: 'should-not-be-used',
    });
    const onAuthFailure = vi.fn();
    let refreshCount = 0;

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/refresh')) {
        refreshCount += 1;
        return jsonResponse(200, { user: SAMPLE_USER, accessToken: 'x', refreshToken: 'y' });
      }
      return jsonResponse(401, {
        error: { code: 'INVALID_TOKEN', message: '无效访问令牌' },
      });
    };

    const client = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      tokenStore: store,
      fetchImpl,
      onAuthFailure,
    });

    await expect(client.me()).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_TOKEN',
    });
    expect(refreshCount).toBe(0);
    expect(store.cleared).toBe(false);
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  it('parses server error envelopes, plain JSON errors, text errors, and network failures', async () => {
    const clientEnvelope = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      fetchImpl: async () =>
        jsonResponse(400, {
          error: { code: 'VALIDATION_ERROR', message: '参数无效', details: [{ path: ['title'] }] },
        }),
    });
    await expect(clientEnvelope.me()).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: '参数无效',
      details: [{ path: ['title'] }],
    });

    const clientPlain = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      fetchImpl: async () => jsonResponse(422, { code: 'BAD_INPUT', message: '格式错误' }),
    });
    await expect(clientPlain.me()).rejects.toMatchObject({
      status: 422,
      code: 'BAD_INPUT',
      message: '格式错误',
    });

    const clientText = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      fetchImpl: async () => new Response('Bad Gateway', { status: 502 }),
    });
    await expect(clientText.me()).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
      message: 'Bad Gateway',
    });

    const clientNet = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await expect(clientNet.me()).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Failed to fetch',
    });
  });

  it('routes auth, OIDC, books, sources, sync jobs, and app release endpoints properly', async () => {
    const store = makeMemoryStore();
    const seen: Array<{ method: string; url: string; body?: unknown }> = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      seen.push({ method, url, body });

      if (url.endsWith('/api/auth/login') || url.endsWith('/api/auth/oidc/mobile-exchange')) {
        return jsonResponse(200, {
          user: SAMPLE_USER,
          accessToken: 'at-1',
          refreshToken: 'rt-1',
        });
      }
      if (url.endsWith('/api/auth/logout') || (method === 'DELETE' && url.includes('/api/books/'))) {
        return new Response(null, { status: 204 });
      }
      if (url.endsWith('/api/books/tags')) return jsonResponse(200, { tags: [] });
      if (url.endsWith('/api/books/categories')) return jsonResponse(200, { items: [] });
      if (url.endsWith('/missing-chapters') || url.endsWith('/failures')) {
        return jsonResponse(200, { items: [] });
      }
      if (url.endsWith('/api/sources')) return jsonResponse(200, { items: [] });
      if (url.endsWith('/api/app/android')) return jsonResponse(200, { android: null });
      return jsonResponse(200, {});
    };

    const client = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      tokenStore: store,
      fetchImpl,
    });

    await client.exchangeMobileOidcCode({ code: 'one-time-exchange-code-123456' });
    expect(store.tokens).toEqual({ accessToken: 'at-1', refreshToken: 'rt-1' });

    await client.getOidcStatus();
    await client.getOidcAccount();
    await client.updateProfile({ displayName: 'Ada 2' });
    await client.listBooks({ q: '三体', tags: ['科幻', '经典'], sort: 'last_read_desc', limit: 20 });
    await client.getBook('b1');
    await client.updateBook('b1', { title: '新标题' });
    await client.listTags();
    await client.listCategories();
    await client.listMissingChapters('b1');
    await client.listChapters('b1');
    await client.getChapter('b1', 3);
    await client.searchInBook('b1', '黑暗森林', 30);
    await client.updateReadingProgress('b1', { chapterIndex: 3, scrollRatio: 0.5 });
    await client.deleteBook('b1');
    await client.listSources();
    await client.searchSources('诡秘之主', ['s1', 's2']);
    await client.listSyncJobs({ status: 'running', page: 2, pageSize: 10 });
    await client.createSyncJob({ url: 'https://src.example.com/book/1' });
    await client.getSyncJob('j1');
    await client.cancelSyncJob('j1');
    await client.retrySyncJob('j1', { mode: 'failed_chapters_only' });
    await client.listSyncJobFailures('j1');
    await client.getAndroidRelease();
    await client.logout();
    expect(store.cleared).toBe(true);

    expect(seen.map((c) => `${c.method} ${c.url.replace('https://folio.example.com', '')}`)).toEqual(
      [
        'POST /api/auth/oidc/mobile-exchange',
        'GET /api/auth/oidc/status',
        'GET /api/me/oidc',
        'PATCH /api/me',
        'GET /api/books?q=%E4%B8%89%E4%BD%93&tags=%E7%A7%91%E5%B9%BB&tags=%E7%BB%8F%E5%85%B8&sort=last_read_desc&limit=20',
        'GET /api/books/b1',
        'PATCH /api/books/b1',
        'GET /api/books/tags',
        'GET /api/books/categories',
        'GET /api/books/b1/missing-chapters',
        'GET /api/books/b1/chapters',
        'GET /api/books/b1/chapters/3',
        'GET /api/books/b1/search?q=%E9%BB%91%E6%9A%97%E6%A3%AE%E6%9E%97&limit=30',
        'PUT /api/books/b1/progress',
        'DELETE /api/books/b1',
        'GET /api/sources',
        'GET /api/sources/search?keyword=%E8%AF%A1%E7%A7%98%E4%B9%8B%E4%B8%BB&sources=s1&sources=s2',
        'GET /api/sources/sync-jobs?status=running&page=2&pageSize=10',
        'POST /api/sources/sync-jobs',
        'GET /api/sources/sync-jobs/j1',
        'POST /api/sources/sync-jobs/j1/cancel',
        'POST /api/sources/sync-jobs/j1/retry',
        'GET /api/sources/sync-jobs/j1/failures',
        'GET /api/app/android',
        'POST /api/auth/logout',
      ],
    );
  });

  it('routes reading stats and character graph endpoints', async () => {
    const store = makeMemoryStore({ accessToken: 'jwt-access-1', refreshToken: 'jwt-refresh-1' });
    const seen: Array<{ method: string; url: string; body?: unknown }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      seen.push({ method, url, body });
      return jsonResponse(200, {});
    };
    const client = createFolioClient({
      baseUrl: 'https://folio.example.com',
      authMode: 'bearer',
      tokenStore: store,
      fetchImpl,
    });
    const bookId = '11111111-1111-4111-8111-111111111111';
    await client.submitReadingSessions({
      sessions: [{
        clientEventId: '22222222-2222-4222-8222-222222222222',
        bookId,
        startedAt: '2026-12-18T15:00:00.000Z',
        endedAt: '2026-12-18T15:00:10.000Z',
        timeZone: 'Asia/Shanghai',
        activeSeconds: 10,
        chapterIndex: 0,
      }],
    });
    await client.getReadingSummary('Asia/Shanghai');
    await client.getReadingCalendar(2026, 12, 'Asia/Shanghai');
    await client.getReadingDay('2026-12-18', 'Asia/Shanghai');
    await client.getReadingYear(2026, 'Asia/Shanghai');
    await client.getCharacterGraph(bookId, { chapterIndex: 1, paragraphIndex: 2 });
    await client.createCharacterCard(bookId, {
      name: '林夏',
      chapterIndex: 1,
      paragraphIndex: 2,
      excerpt: '林夏走进雨里。',
    }, { chapterIndex: 1, paragraphIndex: 2 });
    expect(seen.map((call) => `${call.method} ${call.url.replace('https://folio.example.com', '')}`)).toEqual([
      'POST /api/reading/sessions',
      'GET /api/reading/summary?timeZone=Asia%2FShanghai',
      'GET /api/reading/calendar?year=2026&month=12&timeZone=Asia%2FShanghai',
      'GET /api/reading/days/2026-12-18?timeZone=Asia%2FShanghai',
      'GET /api/reading/years/2026?timeZone=Asia%2FShanghai',
      'GET /api/books/11111111-1111-4111-8111-111111111111/characters?chapterIndex=1&paragraphIndex=2',
      'POST /api/books/11111111-1111-4111-8111-111111111111/characters?chapterIndex=1&paragraphIndex=2',
    ]);
    expect(seen[0]?.body).toMatchObject({ sessions: [{ clientEventId: '22222222-2222-4222-8222-222222222222' }] });
    expect(seen[6]?.body).toEqual({
      name: '林夏',
      chapterIndex: 1,
      paragraphIndex: 2,
      excerpt: '林夏走进雨里。',
    });
  });
});
