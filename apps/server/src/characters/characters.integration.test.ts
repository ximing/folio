import { DEFAULT_TRANSLATION_SETTINGS } from '@folio/dto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { ingestNormalizedBook } from '../books/books.service.js';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { translationSettings } from '../db/schema.js';
import { closeIsolatedDb, createIsolatedDb, dropIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';

const { dispatch } = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock('undici', async (actual) => ({ ...(await actual<typeof import('undici')>()), fetch: dispatch }));

const apiKey = randomBytes(24).toString('hex');
const settings = {
  ...DEFAULT_TRANSLATION_SETTINGS,
  model: 'demo-characters',
  apiKey,
  providerId: 'custom',
  baseUrl: 'https://reader.example.org/v1',
};

function userText(body: string): string {
  const messages = JSON.parse(body).messages as { content?: string }[];
  return String(messages[1]?.content ?? '');
}

function modelJson(content: unknown) {
  return Response.json({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(content) } }],
  });
}

describe.runIf(inject('isolatedDb').available)('spoiler-safe character graphs', () => {
  const original = { ...config };
  const calls: string[] = [];
  let db: IsolatedDb;
  let app: FastifyInstance;
  let owner: { headers: { authorization: string }; id: string };
  let other: { headers: { authorization: string }; id: string };
  let bare: { headers: { authorization: string }; id: string };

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
  const extract = (bookId: string) => `/api/books/${bookId}/characters/extract`;

  beforeAll(async () => {
    db = await createIsolatedDb('folio_cast');
    config.DATA_DIR = await mkdtemp(join(tmpdir(), 'folio-characters-'));
    config.BOOK_STORAGE_DRIVER = 'local';
    config.TRANSLATION_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    app = await buildApp({ db: db.db });
    owner = await account();
    other = await account();
    bare = await account();
    dispatch.mockImplementation(async (_url: URL, init: RequestInit) => {
      const body = String(init.body ?? '');
      calls.push(body);
      const text = userText(body);
      if (text.includes('后文暗号')) {
        return modelJson({
          characters: [{
            name: '后文暗号', aliases: [], paragraphIndex: 6, summary: '后文暗号出现。',
            excerpts: [{ paragraphIndex: 6, text: '后文暗号出现。' }],
          }],
          relations: [],
        });
      }
      if (text.includes('林夏在门口')) {
        return modelJson({
          characters: [{
            name: '林夏', aliases: [], paragraphIndex: 0, summary: '段零林夏在门口。',
            excerpts: [{ paragraphIndex: 0, text: '段零林夏在门口。' }],
          }],
          relations: [],
        });
      }
      if (text.includes('林夏')) {
        return modelJson({
          characters: [
            {
              name: '林夏', aliases: ['阿宁', '陈锋'], paragraphIndex: 1,
              summary: '林夏后来遇到义父。',
              excerpts: [
                { paragraphIndex: 1, text: '阿宁把伞递给林夏。' },
                { paragraphIndex: 1, text: '陈锋的真名' },
              ],
            },
            {
              name: '周晚', aliases: [], paragraphIndex: 1, summary: '周晚站在廊下。',
              excerpts: [{ paragraphIndex: 1, text: '周晚站在廊下。' }],
            },
            { name: '路人甲', paragraphIndex: 0, summary: '不在原文' },
            { name: '陈锋', paragraphIndex: 0, summary: '说出了真名' },
            { name: '义父', paragraphIndex: 1, summary: '站在门口' },
          ],
          relations: [
            {
              from: '林夏', to: '周晚', label: '朋友', paragraphIndex: 1,
              description: '周晚站在廊下。义父知情。', excerpt: '阿宁把伞递给林夏。',
            },
          ],
        });
      }
      if (text.includes('陈锋')) {
        return modelJson({
          characters: [{
            name: '陈锋', aliases: [], paragraphIndex: 0, summary: '陈锋说出了真名。',
            excerpts: [{ paragraphIndex: 0, text: '陈锋说出了真名。' }],
          }],
          relations: [{
            from: '陈锋', to: '义父', label: '亲人', paragraphIndex: 1,
            description: '义父站在门口。', excerpt: '义父站在门口。',
          }],
        });
      }
      return modelJson({ characters: [], relations: [] });
    });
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

  it('rejects anonymous and foreign readers, and does not call the model without progress or settings', async () => {
    const bookId = await bookFor(owner.id, '权限样本', '第一章 权限\n\n这本只用来检查未登录和他人书架。');
    expect((await app.inject({ url: graph(bookId) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: extract(bookId), payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ url: graph(bookId), headers: other.headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: extract(bookId), headers: other.headers, payload: {} })).statusCode).toBe(404);

    const bareBook = await bookFor(bare.id, '无模型', '第一章 空白\n\n只有一句已经读过的话。');
    await saveProgress(bare, bareBook, 0, 0);
    const bareGraph = await app.inject({ url: graph(bareBook), headers: bare.headers });
    expect(bareGraph.json()).toMatchObject({ modelConfigured: false, blocked: null, characters: [] });
    const barePost = await app.inject({ method: 'POST', url: extract(bareBook), headers: bare.headers, payload: {} });
    expect(barePost.statusCode).toBe(409);
    expect(barePost.json().error.code).toBe('CHARACTER_MODEL_MISSING');

    const saved = await app.inject({
      method: 'PUT', url: '/api/me/translation', headers: owner.headers, payload: settings,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain(apiKey);
    const [sealed] = await db.db.select().from(translationSettings).where(eq(translationSettings.userId, owner.id));
    expect(sealed?.sealed).not.toContain(apiKey);

    const unread = await bookFor(owner.id, '还没翻开', '第一章 封面\n\n这页还没有进度。');
    const unreadGraph = await app.inject({ url: graph(unread), headers: owner.headers });
    expect(unreadGraph.json()).toMatchObject({ blocked: 'nothing_read', view: null, chapters: [] });
    const unreadPost = await app.inject({ method: 'POST', url: extract(unread), headers: owner.headers, payload: {} });
    expect(unreadPost.statusCode).toBe(400);
    expect(unreadPost.json().error.code).toBe('CHARACTER_NOTHING_READ');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('drops leaked later names and does not resend earlier chapter text', async () => {
    const story = ['第一章 初见', '林夏走进雨里。', '阿宁把伞递给林夏。周晚站在廊下。', '第二章 夜话', '陈锋说出了真名。', '义父站在门口。'].join('\n\n');
    const bookId = await bookFor(owner.id, '双章', story);
    await saveProgress(owner, bookId, 0, 1);
    calls.length = 0;
    const created = await app.inject({ method: 'POST', url: extract(bookId), headers: owner.headers, payload: {} });
    expect(created.statusCode).toBe(200);
    expect(created.body).not.toContain(apiKey);
    const first = created.json();
    expect(first.generatedChunks).toBe(1);
    expect(first.characters.map((character: { name: string }) => character.name)).toEqual(['林夏', '周晚']);
    expect(first.characters[0].aliases).toContain('阿宁');
    expect(first.relations.map((relation: { label: string }) => relation.label)).toEqual(['朋友']);
    expect(first.chapters.map((chapter: { title: string }) => chapter.title)).toEqual(['第一章 初见']);
    expect(first.atProgress).toBe(true);
    const hidden = JSON.stringify(first);
    for (const token of ['陈锋', '义父', '真名', '路人甲', '第二章']) expect(hidden).not.toContain(token);
    expect(calls).toHaveLength(1);
    const prompt = userText(calls[0] ?? '');
    expect(prompt).toContain('林夏走进雨里。');
    for (const token of ['陈锋', '真名', '义父']) expect(prompt).not.toContain(token);

    const beforeGet = calls.length;
    const loaded = await app.inject({ url: graph(bookId), headers: owner.headers });
    expect(loaded.statusCode).toBe(200);
    expect(loaded.json().generatedChunks).toBe(0);
    expect(calls).toHaveLength(beforeGet);

    const cached = await app.inject({ method: 'POST', url: extract(bookId), headers: owner.headers, payload: {} });
    expect(cached.json().generatedChunks).toBe(0);
    expect(calls).toHaveLength(beforeGet);

    const refreshed = await app.inject({
      method: 'POST', url: extract(bookId), headers: owner.headers, payload: { refresh: true },
    });
    expect(refreshed.json().generatedChunks).toBe(1);
    expect(calls).toHaveLength(beforeGet + 1);
    expect(userText(calls.at(-1) ?? '')).not.toContain('陈锋');

    await saveProgress(owner, bookId, 1, 1);
    const lookedBack = await app.inject({
      url: graph(bookId, '?chapterIndex=0'), headers: owner.headers,
    });
    const back = lookedBack.json();
    expect(back.atProgress).toBe(false);
    expect(back.progress).toMatchObject({ chapterIndex: 1, paragraphIndex: 1 });
    expect(back.chapters.map((chapter: { title: string }) => chapter.title)).toEqual(['第一章 初见']);
    expect(JSON.stringify(back)).not.toContain('陈锋');
    expect(calls).toHaveLength(beforeGet + 1);

    const later = await app.inject({ method: 'POST', url: extract(bookId), headers: owner.headers, payload: {} });
    expect(later.statusCode).toBe(200);
    expect(later.json().generatedChunks).toBe(1);
    expect(calls).toHaveLength(beforeGet + 2);
    const laterPrompt = userText(calls.at(-1) ?? '');
    expect(laterPrompt).toContain('陈锋说出了真名。');
    expect(laterPrompt).not.toContain('林夏走进雨里。');
    expect(later.json().characters.some((character: { name: string }) => character.name === '陈锋')).toBe(true);

    const stillEarly = await app.inject({
      url: graph(bookId, '?chapterIndex=0'), headers: owner.headers,
    });
    expect(JSON.stringify(stillEarly.json())).not.toContain('陈锋');
    expect(stillEarly.json().characters.some((character: { name: string }) => character.name === '林夏')).toBe(true);
  });

  it('keeps a short earlier extract visible and hides a window that runs past the lookback', async () => {
    const lines = [
      '第一章 长章',
      '段零林夏在门口。',
      '段一继续走路。',
      '段二还在雨里。',
      '段三普通句子。',
      '段四普通句子。',
      '段五普通句子。',
      '段六后文暗号出现。',
      '段七收束。',
      '段八新的内容。',
      '段九最后一句。',
    ];
    const bookId = await bookFor(owner.id, '长章', lines.join('\n\n'));
    await saveProgress(owner, bookId, 0, 2);
    const mark = calls.length;
    const early = await app.inject({ method: 'POST', url: extract(bookId), headers: owner.headers, payload: {} });
    expect(early.statusCode).toBe(200);
    expect(userText(calls[mark] ?? '')).not.toContain('后文暗号');
    expect(early.json().characters.map((character: { name: string }) => character.name)).toEqual(['林夏']);

    await saveProgress(owner, bookId, 0, 9);
    const forward = await app.inject({ url: graph(bookId), headers: owner.headers });
    expect(forward.json().characters.some((character: { name: string }) => character.name === '林夏')).toBe(true);
    const generated = await app.inject({ method: 'POST', url: extract(bookId), headers: owner.headers, payload: {} });
    expect(generated.statusCode).toBe(200);
    expect(generated.json().characters.some((character: { name: string }) => character.name === '后文暗号')).toBe(true);

    await saveProgress(owner, bookId, 0, 2);
    const back = await app.inject({ url: graph(bookId), headers: owner.headers });
    const names = back.json().characters.map((character: { name: string }) => character.name);
    expect(names).toContain('林夏');
    expect(names).not.toContain('后文暗号');
    expect(JSON.stringify(back.json())).not.toContain('后文暗号');
  });

  it('generates at most three chunks and then the remainder, without calling the model on GET', async () => {
    const bookId = await bookFor(owner.id, '四章', [
      '第一章 甲', '甲段记号甲一。',
      '第二章 乙', '乙段记号乙二。',
      '第三章 丙', '丙段记号丙三。',
      '第四章 丁', '丁段记号丁四。',
    ].join('\n\n'));
    await saveProgress(owner, bookId, 3, 0);
    const mark = calls.length;
    const first = await app.inject({ method: 'POST', url: extract(bookId), headers: owner.headers, payload: {} });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ generatedChunks: 3, remainingChunks: 1 });
    const batch = calls.slice(mark);
    expect(batch).toHaveLength(3);
    expect(userText(batch[0] ?? '')).toContain('甲一');
    expect(userText(batch[0] ?? '')).not.toContain('乙二');
    expect(userText(batch[1] ?? '')).toContain('乙二');
    expect(userText(batch[1] ?? '')).not.toContain('甲一');
    expect(userText(batch[2] ?? '')).toContain('丙三');
    expect(userText(batch[2] ?? '')).not.toContain('丁四');
    const beforeGet = calls.length;
    await app.inject({ url: graph(bookId), headers: owner.headers });
    expect(calls).toHaveLength(beforeGet);
    const rest = await app.inject({ method: 'POST', url: extract(bookId), headers: owner.headers, payload: {} });
    expect(rest.json()).toMatchObject({ generatedChunks: 1, remainingChunks: 0 });
    expect(userText(calls.at(-1) ?? '')).toContain('丁四');
    expect(userText(calls.at(-1) ?? '')).not.toContain('甲一');
  });

  it('returns a sanitized model failure and stores nothing from the bad response', async () => {
    const bookId = await bookFor(owner.id, '失败样本', '第一章 试探\n\n这句话只用于失败。');
    await saveProgress(owner, bookId, 0, 0);
    dispatch.mockImplementationOnce(async () => Response.json({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'not-json' } }],
    }));
    const failed = await app.inject({ method: 'POST', url: extract(bookId), headers: owner.headers, payload: {} });
    expect(failed.statusCode).toBe(502);
    expect(failed.json().error.code).toBe('CHARACTER_MODEL_FAILED');
    expect(failed.body).not.toContain(apiKey);
    const graphReply = await app.inject({ url: graph(bookId), headers: owner.headers });
    expect(graphReply.json().characters).toEqual([]);
    expect(graphReply.json().coveredChunks).toBe(0);
  });
});
