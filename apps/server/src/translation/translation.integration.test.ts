import { chapterFingerprint, DEFAULT_TRANSLATION_SETTINGS, TRANSLATION_SAMPLES } from '@folio/dto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { ingestNormalizedBook } from '../books/books.service.js';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { bookTranslationPreferences, translationSettings } from '../db/schema.js';
import { closeIsolatedDb, createIsolatedDb, dropIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';

const { dispatch } = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock('undici', async (actual) => ({ ...(await actual<typeof import('undici')>()), fetch: dispatch }));

const endpoint = '/api/me/translation';
const apiKey = randomBytes(30).toString('hex');
const options = {
  ...DEFAULT_TRANSLATION_SETTINGS, model: 'demo', apiKey,
  providerId: 'custom', baseUrl: 'https://reader.example.org/v1',
};
const withoutKey = { ...options, apiKey: undefined };
const source = ['窗外的雨停了。', '她翻开书的下一页。'];
const batch = { start: 0, paragraphs: source, sourceLanguage: 'zh', targetLanguage: 'en' };

describe.runIf(inject('isolatedDb').available)('private chapter translations', () => {
  const original = { ...config };
  let db: IsolatedDb;
  let app: FastifyInstance;
  let first: { headers: { authorization: string }; id: string };
  let second: typeof first;
  let url: string;
  let bookId: string;

  async function account() {
    const reply = await app.inject({
      url: '/api/auth/register', method: 'POST',
      payload: { email: randomUUID() + '@example.org', password: randomUUID() },
    });
    expect(reply.statusCode).toBe(201);
    const { accessToken, user } = reply.json();
    return { headers: { authorization: 'Bearer ' + accessToken }, id: user.id as string };
  }

  beforeAll(async () => {
    db = await createIsolatedDb('folio_translation');
    config.DATA_DIR = await mkdtemp(join(tmpdir(), 'folio-translation-'));
    config.BOOK_STORAGE_DRIVER = 'local';
    config.TRANSLATION_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    app = await buildApp({ db: db.db });
    first = await account();
    second = await account();
    const book = await ingestNormalizedBook({
      userId: first.id, title: '春雨', utf8Content: ['第一章 初见', ...source].join('\n\n'),
    });
    bookId = book.id;
    url = '/api/books/' + bookId + '/chapters/0/translate';
    dispatch.mockImplementation(async (_url: URL, init: RequestInit) => {
      const messages = JSON.parse(String(init.body)).messages;
      const lines: {id: number; text: string}[] = JSON.parse(messages[1].content);
      const translations = lines.reverse().map(({id, text}) => ({id, text: 'translated ' + text}));
      return Response.json({ choices: [{ finish_reason: 'stop', message: {
        role: 'assistant', content: JSON.stringify({ translations }),
      } }] });
    });
  });

  afterAll(async () => {
    await app?.close();
    setDb(null);
    if (config.DATA_DIR !== original.DATA_DIR) await rm(config.DATA_DIR, { recursive: true, force: true });
    Object.assign(config, original);
    config.TRANSLATION_ENCRYPTION_KEY = original.TRANSLATION_ENCRYPTION_KEY;
    await closeIsolatedDb(db);
    await dropIsolatedDb(db.schemaName);
  });

  const save = (user: typeof first, payload = options) =>
    app.inject({ url: endpoint, method: 'PUT', headers: user.headers, payload });
  const post = (user: typeof first, payload = batch) =>
    app.inject({ url, method: 'POST', headers: user.headers, payload });

  it('requires authentication and keeps test calls separate from saved credentials', async () => {
    expect((await app.inject({ url: endpoint })).statusCode).toBe(401);
    expect((await post(first)).statusCode).toBe(409);
    const test = await app.inject({ url: endpoint + '/test', method: 'POST', headers: first.headers, payload: options });
    expect(test.json()).toEqual({ translation: 'translated ' + TRANSLATION_SAMPLES.zh });
    expect((await app.inject({url: endpoint, headers: first.headers})).json()).toBeNull();
  });

  it('encrypts configuration, never returns the key, and requires a new key on provider changes', async () => {
    const saved = await save(first);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ apiKeySet: true, model: 'demo' });
    expect(saved.body).not.toContain(apiKey);
    const [row] = await db.db.select().from(translationSettings).where(eq(translationSettings.userId, first.id));
    expect(row!.sealed).not.toContain(apiKey);
    expect(row!.sealed).not.toContain(options.baseUrl);
    const get = await app.inject({url: endpoint, headers: first.headers});
    expect(get.json()).toEqual(saved.json());
    expect((await app.inject({url: endpoint, headers: second.headers})).json()).toBeNull();
    const write = (payload: object) => app.inject({ url: endpoint, method: 'PUT', headers: first.headers, payload });
    expect((await write({ ...withoutKey, model: 'other' })).statusCode).toBe(200);
    expect((await write({ ...withoutKey, baseUrl: 'https://other.example.org' })).statusCode).toBe(400);
    expect((await write({ ...options, parameters: { apiKey } })).body).not.toContain(apiKey);
    expect((await write({ ...options, parameters: { fetch: 'anything' } })).statusCode).toBe(400);
    expect((await write({ ...options, targetLanguage: 'zh' })).statusCode).toBe(400);
    expect((await write({ ...options, baseUrl: 'https://127.0.0.1' })).statusCode).toBe(400);
  });

  it('matches the owned revision, orders paragraphs, caches successful calls and separates languages', async () => {
    await save(first);
    await save(second);
    dispatch.mockClear();
    expect((await post(second)).statusCode).toBe(404);
    expect((await post(first, { ...batch, paragraphs: ['无关内容'] })).statusCode).toBe(409);
    expect((await post(first, { ...batch, targetLanguage: 'zh' })).statusCode).toBe(400);
    expect(dispatch).not.toHaveBeenCalled();
    const replies = await Promise.all([post(first), post(first)]);
    for (const reply of replies) {
      expect(reply.statusCode).toBe(200);
      expect(reply.json()).toEqual({ translations: source.map(line => 'translated ' + line) });
    }
    await post(first);
    expect(dispatch).toHaveBeenCalledTimes(1);
    await post(first, { ...batch, targetLanguage: 'fr' });
    expect(dispatch).toHaveBeenCalledTimes(2);
    await save(first, { ...options, model: 'new-model' });
    await post(first);
    expect(dispatch).toHaveBeenCalledTimes(3);
    await ingestNormalizedBook({ userId: first.id, existingBookId: bookId,
      utf8Content: '第一章 初见\n\n这次是新的内容。' });
    expect((await post(first)).statusCode).toBe(409);
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it('rejects a ciphertext moved to another account, and lets users remove configuration', async () => {
    await save(first);
    await save(second);
    const [row] = await db.db.select().from(translationSettings).where(eq(translationSettings.userId, first.id));
    await db.db.update(translationSettings).set({ sealed: row!.sealed }).where(eq(translationSettings.userId, second.id));
    expect((await app.inject({url: endpoint, headers: second.headers})).statusCode).toBe(503);
    expect((await app.inject({url: endpoint, method: 'DELETE', headers: first.headers})).statusCode).toBe(204);
    expect((await app.inject({url: endpoint, headers: first.headers})).json()).toBeNull();
  });

  it('persists per-book preferences and partial results across restarts, key rotation and edits', async () => {
    await save(first);
    await save(second);
    const title = '第一章 雨夜';
    const paragraphs = ['小猫从窗边跳下。', '时钟敲响了。', '窗外树影摇晃。'];
    const utf8Content = [title, ...paragraphs].join('\n\n');
    const { id } = await ingestNormalizedBook({ userId: first.id, title: '月下花园', utf8Content });
    const prefix = '/api/books/' + id;
    const preference = prefix + '/translation';
    const chapter = prefix + '/chapters/0';
    const direction = { sourceLanguage: 'zh', targetLanguage: 'en' };
    const payload = { ...direction, mode: 'bilingual' };
    const { headers } = first;
    const cached = (fingerprint?: string) => app.inject({
      headers, method: 'POST', url: chapter + '/translations',
      payload: { ...direction, chapterFingerprint: fingerprint },
    });
    const translate = (start: number, lines: string[], cacheKey: string) => app.inject({
      headers, method: 'POST', url: chapter + '/translate',
      payload: { ...direction, start, paragraphs: lines, cacheKey },
    });
    expect((await app.inject({ headers, url: preference })).json()).toBeNull();
    for (const method of ['PUT', 'GET'] as const) {
      const response = await app.inject({
        headers: second.headers, url: preference, method, payload: method === 'PUT' ? payload : undefined,
      });
      expect(response.statusCode).toBe(404);
    }
    expect((await app.inject({ headers: second.headers, url: prefix + '/translations', method: 'DELETE' })).statusCode).toBe(404);
    expect((await app.inject({ headers: second.headers, url: chapter + '/translations',
      method: 'POST', payload: direction })).statusCode).toBe(404);

    dispatch.mockClear();
    const saved = (await app.inject({ headers, method: 'PUT', url: preference, payload })).json();
    expect(saved).toMatchObject({ ...payload, cacheKey: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect((await app.inject({ headers, url: preference })).json()).toEqual(saved);
    expect((await cached('0'.repeat(16))).statusCode).toBe(409);
    expect((await cached(chapterFingerprint(utf8Content, title))).json())
      .toEqual({ lines: [null, null, null], cacheKey: saved.cacheKey });
    expect(dispatch).not.toHaveBeenCalled();
    const translations = paragraphs.map(line => 'translated ' + line);
    expect((await translate(1, paragraphs.slice(1), saved.cacheKey)).json()).toEqual({ translations: translations.slice(1) });
    expect(dispatch).toHaveBeenCalledTimes(1);

    // A fresh Fastify instance has an empty memory cache.
    await app.close();
    app = await buildApp({ db: db.db });
    await save(first, { ...options, apiKey: randomBytes(32).toString('hex') });
    expect((await cached()).json()).toEqual({ lines: [null, ...translations.slice(1)], cacheKey: saved.cacheKey });
    expect((await translate(0, paragraphs, saved.cacheKey)).json()).toEqual({ translations });
    expect(dispatch).toHaveBeenCalledTimes(2);
    const calls = (n: number) => JSON.parse(JSON.parse(dispatch.mock.calls[n]![1].body).messages[1].content);
    expect(calls(1)).toEqual([{ id: 0, text: paragraphs[0] }]);

    const replacement = '猫在台阶上停了下来。';
    const revised = [paragraphs[0]!, replacement, ...paragraphs.slice(1)];
    await ingestNormalizedBook({
      userId: first.id, existingBookId: id, utf8Content: [title, ...revised].join('\n\n'),
    });
    expect((await cached()).json().lines).toEqual([translations[0], null, ...translations.slice(1)]);
    expect((await translate(0, revised, saved.cacheKey)).statusCode).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(3);
    expect(calls(2)).toEqual([{ id: 0, text: replacement }]);

    await save(first, { ...options, model: 'other-model' });
    expect((await translate(0, revised, saved.cacheKey)).statusCode).toBe(409);
    expect((await cached()).json().lines).toEqual(revised.map(() => null));
    await save(first);
    expect((await cached()).json().lines).toEqual(revised.map(text => 'translated ' + text));
    const [before] = await db.db.select().from(bookTranslationPreferences).where(eq(bookTranslationPreferences.bookId, id));
    const folder = join(config.DATA_DIR, 'books', first.id, id, 'translations');
    expect((await readdir(join(folder, before!.cacheVersion))).length).toBeGreaterThan(1);
    expect((await app.inject({ headers, method: 'DELETE', url: prefix + '/translations' })).statusCode).toBe(204);
    expect(await readdir(folder)).not.toContain(before!.cacheVersion);
    const reset = (await app.inject({ headers, url: preference })).json();
    expect(reset.mode).toBe('original');
    expect(reset.cacheKey).not.toBe(saved.cacheKey);
    expect((await translate(0, revised, saved.cacheKey)).statusCode).toBe(409);
    expect((await cached()).json().lines).toEqual(revised.map(() => null));
    expect(dispatch).toHaveBeenCalledTimes(3);

    await app.inject({ headers, method: 'PUT', url: preference, payload });
    await app.inject({ headers, method: 'DELETE', url: endpoint });
    expect((await app.inject({ headers, url: preference })).json()).toBeNull();
    await save(first);
    expect((await app.inject({ headers, url: preference })).json().mode).toBe('original');
    expect((await app.inject({ headers, method: 'DELETE', url: prefix })).statusCode).toBe(204);
    expect(await readdir(folder)).toEqual([]);
  });

  it('coalesces overlapping batches and exposes a long line only after every part is available', async () => {
    await save(first);
    const title = '第一章 山风';
    const texts = ['冷风穿过山谷。', '他加快脚步。', '山中只有一条小路。', '林'.repeat(1800), '原野。'];
    const utf8Content = [title, ...texts.slice(0, 3), texts[3]! + texts[4]!].join('\n\n');
    const { id } = await ingestNormalizedBook({ userId: first.id, title: '山行', utf8Content });
    const chapter = '/api/books/' + id + '/chapters/0';
    const { headers } = first;
    const direction = { sourceLanguage: 'zh', targetLanguage: 'en' };
    const translate = (start: number, end: number) => app.inject({
      headers, method: 'POST', url: chapter + '/translate',
      payload: { ...direction, start, paragraphs: texts.slice(start, end) },
    });
    const read = async () => (await app.inject({
      headers, method: 'POST', url: chapter + '/translations', payload: direction,
    })).json().lines;
    dispatch.mockClear();
    const results = await Promise.all([translate(0, 2), translate(1, 3)]);
    expect(results.map(r => r.statusCode)).toEqual([200, 200]);
    const dispatched = dispatch.mock.calls.flatMap(([, init]) =>
      JSON.parse(JSON.parse(init.body).messages[1].content).map(({ text }: { text: string }) => text));
    expect(dispatched.sort()).toEqual(texts.slice(0, 3).sort());
    expect((await translate(3, 4)).statusCode).toBe(200);
    expect((await read())[3]).toBeNull();
    expect((await translate(4, 5)).statusCode).toBe(200);
    expect((await read())[3]).toBe('translated ' + texts[3] + ' translated ' + texts[4]);
  });

  it('rejects a late response from the old generation after clearing a book', async () => {
    await save(first);
    const text = '她合上书。';
    const { id } = await ingestNormalizedBook({
      userId: first.id, title: '合卷', utf8Content: '第一章 合卷\n\n' + text,
    });
    const prefix = '/api/books/' + id;
    const chapter = prefix + '/chapters/0';
    const { headers } = first;
    const direction = { sourceLanguage: 'zh', targetLanguage: 'en' };
    const cached = async () => (await app.inject({
      headers, method: 'POST', url: chapter + '/translations', payload: direction,
    })).json();
    const { cacheKey } = await cached();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let notify!: () => void;
    const entered = new Promise<void>(resolve => { notify = resolve; });
    const produce = dispatch.getMockImplementation()!;
    dispatch.mockImplementationOnce(async (...args: unknown[]) => {
      notify();
      await hold;
      return produce(...args);
    });
    const inFlight = app.inject({ headers, method: 'POST', url: chapter + '/translate',
      payload: { ...direction, cacheKey, start: 0, paragraphs: [text] } }).then(reply => reply.statusCode);
    await entered;
    const cleared = await app.inject({ headers, method: 'DELETE', url: prefix + '/translations' });
    release();
    expect(cleared.statusCode).toBe(204);
    expect(await inFlight).not.toBe(200);
    const next = await cached();
    expect(next.cacheKey).not.toBe(cacheKey);
    expect(next.lines).toEqual([null]);
  });
});
