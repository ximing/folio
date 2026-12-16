import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { TRANSLATION_SAMPLES, translationBatchInputSchema, translationSegments } from '@folio/dto';
import { requireUser } from '../auth/authenticate.js';
import { getBookChapter } from '../books/books.service.js';
import { AppError } from '../errors.js';
import { ModelError, translateParagraphs } from './model.js';
import {
  deleteSettings, publicSettings, readSettings, resolveSettings, saveSettings, type Secrets,
} from './settings.js';

const chapterParams = z.object({ id: z.string().uuid(), index: z.coerce.number().int().nonnegative() });

async function generate(settings: Secrets, texts: string[], signal: AbortSignal) {
  try {
    return await translateParagraphs(settings, texts, signal);
  } catch (err) {
    throw new AppError(502, 'TRANSLATION_FAILED',
      err instanceof ModelError ? err.message : '翻译失败，请稍后重试。');
  }
}

// Cache only validated results in this server process. Never persist novel text in PG.
function createBatchCache() {
  const entries = new Map<string, { result: string[]; bytes: number }>();
  let size = 0;
  function drop(key: string) {
    size -= entries.get(key)?.bytes ?? 0;
    entries.delete(key);
  }
  return {
    get(key: string) {
      const value = entries.get(key);
      if (value) {
        entries.delete(key);
        entries.set(key, value);
        return value.result;
      }
    },
    put(key: string, result: string[]) {
      drop(key);
      const bytes = Buffer.byteLength(JSON.stringify(result));
      size += bytes;
      entries.set(key, { result, bytes });
      while (size > 32 * 1024 * 1024 || entries.size > 2048) drop(entries.keys().next().value!);
    },
    clearUser(userId: string) {
      for (const key of entries.keys()) if (key.startsWith(userId + ':')) drop(key);
    },
  };
}

export function registerTranslationRoutes(app: FastifyInstance) {
  const auth = { preHandler: [app.authenticate], bodyLimit: 32 * 1024 };
  const cache = createBatchCache();
  const active = new Map<string, { promise: Promise<string[]>; controller: AbortController; readers: number }>();

  // Only cancel an upstream request when its last reader disconnects.
  async function run(userId: string, key: string, reply: FastifyReply, settings: Secrets, texts: string[]) {
    let flight = active.get(key);
    if (!flight || flight.controller.signal.aborted) {
      if (active.size >= 32 || [...active.keys()].filter(k => k.startsWith(userId + ':')).length >= 3) {
        throw AppError.of(429, 'RATE_LIMITED');
      }
      const controller = new AbortController();
      const promise = generate(settings, texts, controller.signal).finally(() => {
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

  function clear(userId: string) {
    cache.clearUser(userId);
    for (const [key, value] of active) if (key.startsWith(userId + ':')) value.controller.abort();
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
    const [translation] = await run(userId, userId + ':test:' + randomUUID(), reply, settings,
      [TRANSLATION_SAMPLES[settings.sourceLanguage]!]);
    return { translation };
  });

  app.post('/api/books/:id/chapters/:index/translate', auth, async (req, reply) => {
    const userId = requireUser(req).id;
    const { id, index } = chapterParams.parse(req.params);
    const { start, paragraphs, sourceLanguage, targetLanguage } = translationBatchInputSchema.parse(req.body);
    const saved = await readSettings(userId);
    if (!saved) throw new AppError(409, 'TRANSLATION_NOT_CONFIGURED', '请先设置翻译模型。');

    // Check ownership and compare with the current revision, including offline clients.
    const chapter = await getBookChapter(userId, id, index);
    const segments = translationSegments(chapter.content, chapter.title);
    if (paragraphs.some((text, i) => segments[start + i]?.text !== text)) {
      throw new AppError(409, 'TRANSLATION_STALE', '正文已更新，请重新加载章节或更新离线缓存。');
    }
    const settings = { ...saved, sourceLanguage, targetLanguage };
    const key = userId + ':' + createHash('sha256')
      .update(JSON.stringify([id, index, start, settings, paragraphs])).digest('hex');
    reply.header('cache-control', 'no-store');
    const hit = cache.get(key);
    if (hit) return { translations: hit };
    const translations = await run(userId, key, reply, settings, paragraphs);
    cache.put(key, translations);
    return { translations };
  });
}
