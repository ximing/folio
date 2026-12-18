import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../app.js';
import { ingestNormalizedBook } from '../books/books.service.js';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { closeIsolatedDb, createIsolatedDb, dropIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';

describe.runIf(inject('isolatedDb').available)('reader-authored character cards', () => {
  const original = { ...config };
  let db: IsolatedDb;
  let app: FastifyInstance;
  let owner: { headers: { authorization: string }; id: string };
  let other: { headers: { authorization: string }; id: string };

  async function account() {
    const reply = await app.inject({
      url: '/api/auth/register',
      method: 'POST',
      payload: { email: `${randomUUID()}@example.org`, password: randomUUID() },
    });
    expect(reply.statusCode).toBe(201);
    const body = reply.json();
    return { headers: { authorization: `Bearer ${body.accessToken}` }, id: body.user.id as string };
  }

  async function bookFor(userId: string, title: string, utf8Content: string) {
    const book = await ingestNormalizedBook({ userId, title, utf8Content });
    return book.id;
  }

  async function saveProgress(
    user: { headers: { authorization: string } },
    bookId: string,
    chapterIndex: number,
    paragraphIndex: number,
  ) {
    const reply = await app.inject({
      method: 'PUT',
      url: `/api/books/${bookId}/progress`,
      headers: user.headers,
      payload: { chapterIndex, paragraphIndex, scrollRatio: 0 },
    });
    expect(reply.statusCode).toBe(200);
  }

  const graph = (bookId: string, query = '') => `/api/books/${bookId}/characters${query}`;

  beforeAll(async () => {
    db = await createIsolatedDb('folio_cast');
    config.DATA_DIR = await mkdtemp(join(tmpdir(), 'folio-characters-'));
    config.BOOK_STORAGE_DRIVER = 'local';
    app = await buildApp({ db: db.db });
    owner = await account();
    other = await account();
  });

  afterAll(async () => {
    await app?.close();
    setDb(null);
    if (config.DATA_DIR !== original.DATA_DIR) await rm(config.DATA_DIR, { recursive: true, force: true });
    Object.assign(config, original);
    if (db) {
      await closeIsolatedDb(db);
      await dropIsolatedDb(db.schemaName);
    }
  });

  it('hides other readers and an unopened book', async () => {
    const bookId = await bookFor(owner.id, '权限样本', '第一章 权限\n\n这本只用来检查未登录和他人书架。');
    expect((await app.inject({ url: graph(bookId) })).statusCode).toBe(401);
    expect((await app.inject({
      method: 'POST',
      url: graph(bookId),
      payload: { name: '路人', chapterIndex: 0, paragraphIndex: 0, excerpt: '他人' },
    })).statusCode).toBe(401);
    expect((await app.inject({ url: graph(bookId), headers: other.headers })).statusCode).toBe(404);

    const unread = await bookFor(owner.id, '还没翻开', '第一章 封面\n\n这页还没有进度。');
    const unreadGraph = await app.inject({ url: graph(unread), headers: owner.headers });
    expect(unreadGraph.json()).toMatchObject({ blocked: 'nothing_read', view: null, characters: [] });
    const unreadPost = await app.inject({
      method: 'POST',
      url: graph(unread),
      headers: owner.headers,
      payload: { name: '封面', chapterIndex: 0, paragraphIndex: 0, excerpt: '这页还没有进度。' },
    });
    expect(unreadPost.statusCode).toBe(400);
    expect(unreadPost.json().error.code).toBe('CHARACTER_NOTHING_READ');
  });

  it('keeps a highlighted card inside the reading position and hides it on lookback', async () => {
    const story = ['第一章 初见', '林夏走进雨里。', '周晚撑着伞。', '第二章 夜话', '陈锋说出了真名。'].join('\n\n');
    const bookId = await bookFor(owner.id, '双章', story);
    await saveProgress(owner, bookId, 0, 0);

    const ahead = await app.inject({
      method: 'POST',
      url: graph(bookId),
      headers: owner.headers,
      payload: { name: '周晚', chapterIndex: 0, paragraphIndex: 1, excerpt: '周晚撑着伞。' },
    });
    expect(ahead.statusCode).toBe(400);
    expect(ahead.json().error.code).toBe('CHARACTER_NOT_READ');

    const invented = await app.inject({
      method: 'POST',
      url: graph(bookId),
      headers: owner.headers,
      payload: { name: '林夏', chapterIndex: 0, paragraphIndex: 0, excerpt: '后文里的身份' },
    });
    expect(invented.statusCode).toBe(400);
    expect(invented.json().error.code).toBe('CHARACTER_EXCERPT_INVALID');

    const created = await app.inject({
      method: 'POST',
      url: `${graph(bookId)}?chapterIndex=0&paragraphIndex=0`,
      headers: owner.headers,
      payload: {
        name: ' 林夏 ',
        aliases: ['林夏', '阿宁'],
        note: '雨里见面',
        chapterIndex: 0,
        paragraphIndex: 0,
        excerpt: '林夏走进雨里。',
      },
    });
    expect(created.statusCode).toBe(200);
    const first = created.json();
    expect(first.characters.map((character: { name: string }) => character.name)).toEqual(['林夏']);
    expect(first.characters[0].aliases).toEqual(['阿宁']);
    expect(first.characters[0].note).toBe('雨里见面');
    expect(first.characters[0].excerpts[0].text).toBe('林夏走进雨里。');
    expect(JSON.stringify(first)).not.toContain('周晚');
    expect(JSON.stringify(first)).not.toContain('陈锋');
    const cardId = first.characters[0].id as string;

    await saveProgress(owner, bookId, 1, 0);
    const later = await app.inject({
      method: 'POST',
      url: `${graph(bookId)}?chapterIndex=1&paragraphIndex=0`,
      headers: owner.headers,
      payload: { name: '陈锋', chapterIndex: 1, paragraphIndex: 0, excerpt: '陈锋说出了真名。' },
    });
    expect(later.statusCode).toBe(200);
    expect(later.json().characters.map((character: { name: string }) => character.name)).toEqual(['林夏', '陈锋']);

    const lookback = await app.inject({
      url: `${graph(bookId)}?chapterIndex=0&paragraphIndex=0`,
      headers: owner.headers,
    });
    const early = lookback.json();
    expect(early.characters.map((character: { name: string }) => character.name)).toEqual(['林夏']);
    expect(early.chapters.map((chapter: { title: string }) => chapter.title)).not.toContain('夜话');
    expect(JSON.stringify(early)).not.toContain('陈锋');

    const renamed = await app.inject({
      method: 'PATCH',
      url: `${graph(bookId)}/${cardId}?chapterIndex=0&paragraphIndex=0`,
      headers: owner.headers,
      payload: { note: '撑伞的人还没记' },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().characters[0].note).toBe('撑伞的人还没记');

    const removed = await app.inject({
      method: 'DELETE',
      url: `${graph(bookId)}/${cardId}?chapterIndex=1&paragraphIndex=0`,
      headers: owner.headers,
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().characters.map((character: { name: string }) => character.name)).toEqual(['陈锋']);
  });

  it('draws a relation only after both cards are inside the view', async () => {
    const story = ['第一章 初见', '林夏走进雨里。', '周晚撑着伞。'].join('\n\n');
    const bookId = await bookFor(owner.id, '同伞', story);
    await saveProgress(owner, bookId, 0, 1);
    const summer = await app.inject({
      method: 'POST',
      url: graph(bookId),
      headers: owner.headers,
      payload: { name: '林夏', chapterIndex: 0, paragraphIndex: 0, excerpt: '林夏走进雨里。' },
    });
    const zhou = await app.inject({
      method: 'POST',
      url: graph(bookId),
      headers: owner.headers,
      payload: { name: '周晚', chapterIndex: 0, paragraphIndex: 1, excerpt: '周晚撑着伞。' },
    });
    expect(summer.statusCode).toBe(200);
    expect(zhou.statusCode).toBe(200);
    const fromId = summer.json().characters[0].id as string;
    const toId = zhou.json().characters.find((character: { name: string }) => character.name === '周晚').id as string;

    const earlyLink = await app.inject({
      method: 'POST',
      url: `${graph(bookId)}/relations?chapterIndex=0&paragraphIndex=0`,
      headers: owner.headers,
      payload: { fromId, toId, label: '同路', note: '还没见面' },
    });
    expect(earlyLink.statusCode).toBe(400);
    expect(earlyLink.json().error.code).toBe('CHARACTER_LINK_INVALID');

    const linked = await app.inject({
      method: 'POST',
      url: `${graph(bookId)}/relations?chapterIndex=0&paragraphIndex=1`,
      headers: owner.headers,
      payload: { fromId, toId, label: '同路', note: '一把伞' },
    });
    expect(linked.statusCode).toBe(200);
    expect(linked.json().relations).toEqual([
      expect.objectContaining({ fromName: '林夏', toName: '周晚', label: '同路', note: '一把伞' }),
    ]);
    const linkId = linked.json().relations[0].id as string;

    const hidden = await app.inject({
      url: `${graph(bookId)}?chapterIndex=0&paragraphIndex=0`,
      headers: owner.headers,
    });
    expect(hidden.json().relations).toEqual([]);
    expect(hidden.json().characters.map((character: { name: string }) => character.name)).toEqual(['林夏']);

    const detached = await app.inject({
      method: 'DELETE',
      url: `${graph(bookId)}/relations/${linkId}?chapterIndex=0&paragraphIndex=1`,
      headers: owner.headers,
    });
    expect(detached.statusCode).toBe(200);
    expect(detached.json().relations).toEqual([]);
  });
});
