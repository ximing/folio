import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  TRANSLATION_SAMPLES, bookTranslationPreferenceInputSchema, cachedTranslationsInputSchema,
  chapterFingerprint, translationBatchInputSchema, translationSegments,
} from '@folio/dto';
import { requireUser } from '../auth/authenticate.js';
import { getBookChapter } from '../books/books.service.js';
import { AppError } from '../errors.js';
import { ModelError, translateParagraphs } from './model.js';
import {
  deleteSettings, publicSettings, readSettings, resolveSettings, saveSettings, type Secrets,
} from './settings.js';
import {
  cachedLines, chapterScope, clearTranslations, createTranslationStore, digest, publicPreference,
  readPreference, savePreference, stale,
} from './translations.js';

const bookParams = z.object({ id: z.string().uuid() });
const chapterParams = bookParams.extend({ index: z.coerce.number().int().nonnegative() });

async function generate(settings: Secrets, texts: string[], signal: AbortSignal) {
  try {
    return await translateParagraphs(settings, texts, signal);
  } catch (err) {
    throw new AppError(502, 'TRANSLATION_FAILED',
      err instanceof ModelError ? err.message : '翻译失败，请稍后重试。');
  }
}

export function registerTranslationRoutes(app: FastifyInstance) {
  const auth = { preHandler: [app.authenticate], bodyLimit: 32 * 1024 };
  const store = createTranslationStore();
  const pending = new Map<string, Promise<string[]>>();
  const active = new Map<string, { promise: Promise<string[]>; controller: AbortController; readers: number }>();

  // Only cancel an upstream request when its last reader disconnects.
  async function run(
    userId: string, key: string, reply: FastifyReply,
    work: (signal: AbortSignal) => Promise<string[]>,
  ) {
    let flight = active.get(key);
    if (!flight || flight.controller.signal.aborted) {
      if (active.size >= 32 || [...active.keys()].filter(k => k.startsWith(userId + ':')).length >= 3) {
        throw AppError.of(429, 'RATE_LIMITED');
      }
      const controller = new AbortController();
      const promise = work(controller.signal).finally(() => {
        if (active.get(key)?.controller === controller) active.delete(key);
      });
      flight = { controller, promise, readers: 0 };
      active.set(key, flight);
    }
    const current = flight;
    current.readers++;
    const close = () => {
      if (--current.readers === 0) current.controller.abort();
    };
    if (reply.raw.destroyed) close();
    else reply.raw.once('close', close);
    try {
      return await current.promise;
    } finally {
      reply.raw.off('close', close);
    }
  }

  function clear(userId: string, bookId?: string) {
    const prefix = userId + ':' + (bookId ? bookId + ':' : '');
    store.clear(prefix);
    for (const [key, value] of active) if (key.startsWith(prefix)) value.controller.abort();
  }

  app.get('/api/me/translation', auth, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const settings = await readSettings(requireUser(req).id);
    return settings ? publicSettings(settings) : null;
  });

  app.put('/api/me/translation', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    const settings = await resolveSettings(userId, req.body);
    await saveSettings(userId, settings);
    clear(userId);
    reply.header('cache-control', 'no-store');
    return publicSettings(settings);
  });

  app.delete('/api/me/translation', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    await deleteSettings(userId);
    clear(userId);
    return reply.code(204).send();
  });

  app.post('/api/me/translation/test', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    const settings = await resolveSettings(userId, req.body);
    const [translation] = await run(userId, userId + ':test:' + randomUUID(), reply,
      signal => generate(settings, [TRANSLATION_SAMPLES[settings.sourceLanguage]!], signal));
    return { translation };
  });

  app.get('/api/books/:id/translation', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    const { id } = bookParams.parse(req.params);
    reply.header('cache-control', 'no-store');
    const row = await readPreference(userId, id);
    if (!row) return null;
    const saved = await readSettings(userId);
    return saved ? publicPreference(row, saved) : null;
  });

  app.put('/api/books/:id/translation', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    const { id } = bookParams.parse(req.params);
    const input = bookTranslationPreferenceInputSchema.parse(req.body);
    const saved = await readSettings(userId);
    if (!saved && input.mode !== 'original') {
      throw new AppError(409, 'TRANSLATION_NOT_CONFIGURED', '请先设置翻译模型。');
    }
    const row = await savePreference(userId, id, input);
    reply.header('cache-control', 'no-store');
    return publicPreference(row, saved ?? undefined);
  });

  app.delete('/api/books/:id/translations', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    const { id } = bookParams.parse(req.params);
    await clearTranslations(userId, id);
    clear(userId, id);
    return reply.code(204).send();
  });

  app.post('/api/books/:id/chapters/:index/translations', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    const { id, index } = chapterParams.parse(req.params);
    const { sourceLanguage, targetLanguage, chapterFingerprint: expected } = cachedTranslationsInputSchema.parse(req.body);
    const saved = await readSettings(userId);
    if (!saved) throw new AppError(409, 'TRANSLATION_NOT_CONFIGURED', '请先设置翻译模型。');
    const { content, title } = await getBookChapter(userId, id, index);
    if (expected && chapterFingerprint(content, title) !== expected) throw stale();
    const scope = await chapterScope(userId, id, index, { ...saved, sourceLanguage, targetLanguage });
    reply.header('cache-control', 'no-store');
    return cachedLines(scope, translationSegments(content, title), await store.read(scope), targetLanguage);
  });

  app.post('/api/books/:id/chapters/:index/translate', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    const { id, index } = chapterParams.parse(req.params);
    const input = translationBatchInputSchema.parse(req.body);
    const { start, paragraphs, sourceLanguage, targetLanguage } = input;
    const saved = await readSettings(userId);
    if (!saved) throw new AppError(409, 'TRANSLATION_NOT_CONFIGURED', '请先设置翻译模型。');

    // Validate ownership and the client revision even when everything is cached.
    const chapter = await getBookChapter(userId, id, index);
    const segments = translationSegments(chapter.content, chapter.title);
    if (paragraphs.some((text, i) => segments[start + i]?.text !== text)) throw stale();
    const settings = { ...saved, sourceLanguage, targetLanguage };
    const scope = await chapterScope(userId, id, index, settings, input.cacheKey);
    const group = store.keyOf(scope);
    const hashes = paragraphs.map(digest);
    const key = group + ':' + digest(JSON.stringify(hashes));
    reply.header('cache-control', 'no-store');

    // Coalesce identical requests. If another device sent a partially overlapping
    // batch, wait only for the overlapping work before calculating the missing set.
    const translations = await run(userId, key, reply, signal => {
      const keys = hashes.map(hash => group + ':' + hash);
      const previous = keys.map(k => pending.get(k)).filter(Boolean);
      const task = (async () => {
        if (previous.length) await Promise.allSettled(previous);
        if (signal.aborted) throw stale();
        const latest = previous.length ? await chapterScope(userId, id, index, settings, scope.cacheKey) : scope;
        const cached = await store.read(latest);
        const missing = new Map<string, string>();
        hashes.forEach((hash, i) => {
          if (!cached.has(hash)) missing.set(hash, paragraphs[i]!);
        });
        if (!missing.size) return hashes.map(hash => cached.get(hash)!);
        const result = await generate(settings, [...missing.values()], signal);
        const additions = new Map([...missing.keys()].map((hash, i) => [hash, result[i]!]));
        const merged = await store.merge(latest, additions, signal);
        return hashes.map(hash => merged.get(hash)!);
      })().finally(() => {
        for (const k of keys) if (pending.get(k) === task) pending.delete(k);
      });
      for (const k of keys) pending.set(k, task);
      return task;
    });
    return { translations };
  });
}
