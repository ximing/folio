import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../api';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Web API client', () => {
  it('always uses credentials include and never sets an Authorization header', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        id: 'u-1',
        email: 'reader@example.com',
        displayName: '席铭',
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    );

    const client = createApiClient({ fetchImpl: fetchMock });
    const me = await client.getMe();

    expect(me.email).toBe('reader@example.com');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/auth/me');
    expect(init?.credentials).toBe('include');
    const headers = new Headers(init?.headers);
    expect(headers.has('Authorization')).toBe(false);
  });

  it('unwraps both direct User and wrapped { user } responses', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        user: {
          id: 'u-2',
          email: 'wrapped@example.com',
          displayName: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      }),
    );

    const client = createApiClient({ fetchImpl: fetchMock });
    const me = await client.getMe();
    expect(me.id).toBe('u-2');
  });

  it('parses structured backend error envelopes into ApiError', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        { error: { code: 'DUPLICATE_BOOK', message: '书架中已存在相同内容的书籍' } },
        409,
      ),
    );

    const client = createApiClient({ fetchImpl: fetchMock });
    await expect(client.getBook('00000000-0000-0000-0000-000000000001')).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'DUPLICATE_BOOK',
      message: '书架中已存在相同内容的书籍',
    } satisfies Partial<ApiError>);
  });

  it('attempts a single cookie refresh and retries when receiving 401', async () => {
    let booksCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === '/api/auth/refresh') {
        return jsonResponse({ user: { id: 'u-1', email: 'a@b.com', displayName: null, createdAt: '' } });
      }
      if (url.startsWith('/api/books')) {
        booksCalls += 1;
        if (booksCalls === 1) {
          return jsonResponse({ error: { code: 'INVALID_TOKEN', message: '登录已过期' } }, 401);
        }
        return jsonResponse({ items: [], total: 0, limit: 24, offset: 0 });
      }
      return new Response(null, { status: 404 });
    });

    const client = createApiClient({ fetchImpl: fetchMock });
    const result = await client.listBooks({ q: '三体', tags: ['科幻', '经典'], sort: 'last_read_desc' });

    expect(result.total).toBe(0);
    expect(booksCalls).toBe(2);
    const firstUrl = String(fetchMock.mock.calls[0]![0]);
    expect(firstUrl).toContain('q=%E4%B8%89%E4%BD%93');
    expect(firstUrl).toContain('tags=%E7%A7%91%E5%B9%BB');
    expect(firstUrl).toContain('tags=%E7%BB%8F%E5%85%B8');
    expect(firstUrl).toContain('sort=last_read_desc');
  });

  it('defensively unwraps SyncJob from both { job } and direct SyncJob payloads', async () => {
    const sampleJob = {
      id: 'j-1',
      userId: 'u-1',
      bookId: null,
      sourceId: 'src-1',
      sourceName: '测试书源',
      sourceUrl: 'https://example.com/book/1',
      title: '测试小说',
      author: '作者',
      tags: [],
      status: 'pending',
      totalChapters: 0,
      fetchedChapters: 0,
      failedChapters: 0,
      errorMessage: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      finishedAt: null,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ job: sampleJob }, 201))
      .mockResolvedValueOnce(jsonResponse(sampleJob, 200));

    const client = createApiClient({ fetchImpl: fetchMock });
    const created = await client.createSyncJob({ url: 'https://example.com/book/1' });
    const fetched = await client.getSyncJob('j-1');

    expect(created.id).toBe('j-1');
    expect(fetched.id).toBe('j-1');
  });
});
