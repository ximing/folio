import { describe, expect, it, vi } from 'vitest';
import { chapterFingerprint, type TranslationBatchInput } from '@folio/dto';
import { createChapterTranslator, createFolioClient, type TranslationProgress } from '../src/index.js';

const direction = { sourceLanguage: 'zh', targetLanguage: 'en' };
const chapter = {
  bookId: 'novel', title: '序章', index: 4, wordCount: 100, totalChapters: 6, prevIndex: 3, nextIndex: 5,
  content: Array.from({ length: 100 }, (_, n) => '段落' + n).join('\n'),
};
const reply = (input: TranslationBatchInput) => ({ translations: input.paragraphs.map(t => 'EN' + t) });
const model = async (_id: string, _index: number, input: TranslationBatchInput) => reply(input);

function setup(content = chapter.content, lines: (string | null)[] = Array(100).fill(null)) {
  const signal = new AbortController();
  const client = {
    getCachedTranslations: vi.fn(async () => ({ cacheKey: 'v1', lines })),
    translateBatch: vi.fn(model),
  };
  const changes: TranslationProgress[] = [];
  const onError = vi.fn();
  const options = {
    client, chapter: { ...chapter, content }, direction, signal: signal.signal,
    onProgress: (p: TranslationProgress) => changes.push(p), onError,
  };
  const queue = createChapterTranslator(options);
  const batches = () => client.translateBatch.mock.calls.map(([, , { start, paragraphs }]) => [start, paragraphs.length]);
  return { signal, client, changes, onError, queue, options, batches };
}

describe('viewport-first chapter translation', () => {
  it('waits for layout, prioritizes the current screen, then only works to the end', async () => {
    const { queue, changes, client, batches } = setup();
    queue.focus(-1);
    expect(client.getCachedTranslations).not.toHaveBeenCalled();
    expect(client.translateBatch).not.toHaveBeenCalled();
    queue.focus(59, 64);
    await vi.waitFor(() => expect(changes.at(-1)?.pending).toBe(false));
    expect(batches()).toEqual([[59, 6], [65, 24], [89, 11]]);
    expect(changes.at(-1)).toMatchObject({ completed: 41, total: 100, cacheKey: 'v1' });
    expect(changes.at(-1)?.lines[58]).toBeNull();
    expect(changes.at(-1)?.lines[59]).toBe('EN段落59');
    expect(client.getCachedTranslations).toHaveBeenCalledWith('novel', 4, {
      ...direction, chapterFingerprint: chapterFingerprint(chapter.content, chapter.title),
    }, expect.anything());
    for (const [id, index, body] of client.translateBatch.mock.calls) {
      expect([id, index, body.cacheKey]).toEqual(['novel', 4, 'v1']);
    }
    queue.focus(60, 66);
    expect(batches()).toHaveLength(3);
    queue.focus(53, 55);
    await vi.waitFor(() => expect(changes.at(-1)?.completed).toBe(47));
    expect(batches().slice(3)).toEqual([[53, 3], [56, 3]]);
  });

  it('follows the latest user jump without restarting a paid request', async () => {
    const { queue, client, batches, changes } = setup();
    let release!: () => void;
    client.translateBatch.mockImplementationOnce(async (_, __, input) => {
      await new Promise<void>(done => { release = done; });
      return reply(input);
    });
    queue.focus(10, 12);
    await vi.waitFor(() => expect(batches()).toHaveLength(1));
    queue.focus(40, 44);
    queue.focus(95, 98);
    expect(batches()).toEqual([[10, 3]]);
    release();
    await vi.waitFor(() => expect(changes.at(-1)?.pending).toBe(false));
    expect(batches()).toEqual([[10, 3], [95, 4], [99, 1]]);
    expect(changes.at(-1)?.completed).toBe(8);
  });

  it('never sends cached paragraphs, including after switching devices', async () => {
    const cached = Array(100).fill('existing');
    cached[8] = cached[10] = cached[97] = null;
    const { queue, client, changes, batches } = setup(chapter.content, cached);
    queue.focus(7, 12);
    await vi.waitFor(() => expect(changes.at(-1)?.completed).toBe(100));
    expect(batches()).toEqual([[8, 1], [10, 1], [97, 1]]);
    expect(client.getCachedTranslations).toHaveBeenCalledTimes(1);
    expect(changes.at(-1)?.lines[9]).toBe('existing');
  });

  it('keeps offline copies readable, retries cache reads and invalidates a different model key', async () => {
    const { options, client, changes, onError, batches } = setup();
    const queue = createChapterTranslator({
      ...options, initial: { lines: Array(100).fill('saved'), cacheKey: 'prior' },
    });
    client.getCachedTranslations.mockRejectedValueOnce(new Error('offline'));
    queue.focus(97, 99);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(changes.at(-1)?.lines[97]).toBe('saved');
    expect(batches()).toHaveLength(0);
    queue.retry();
    await vi.waitFor(() => expect(changes.at(-1)?.lines[97]).toBe('EN段落97'));
    expect(changes.at(-1)?.lines[0]).toBeNull();
    expect(batches()).toEqual([[97, 3]]);
  });

  it('ignores a late response when the user leaves the chapter', async () => {
    const { client, signal, queue, changes, onError } = setup();
    client.translateBatch.mockImplementationOnce(async (_, __, input) => {
      signal.abort();
      return reply(input);
    });
    queue.focus(31, 39);
    await vi.waitFor(() => expect(signal.signal.aborted).toBe(true));
    expect(changes.at(-1)?.completed).toBe(0);
    expect(onError).not.toHaveBeenCalled();
    expect(client.translateBatch).toHaveBeenCalledTimes(1);
  });

  it('handles long paragraphs without confusing segment and paragraph indexes', async () => {
    const { queue, changes, batches } = setup('开头\n' + '雨'.repeat(1900) + '\n尾声', [null, null, null]);
    queue.focus(1);
    await vi.waitFor(() => expect(changes.at(-1)?.pending).toBe(false));
    expect(batches()).toEqual([[1, 1], [2, 1], [3, 1]]);
    expect(changes.at(-1)?.lines).toEqual([null, 'EN' + '雨'.repeat(1800) + ' EN' + '雨'.repeat(100), 'EN尾声']);
  });

  it('exchanges only per-book preferences and cache selectors on the new routes', async () => {
    const calls: unknown[] = [];
    const client = createFolioClient({
      baseUrl: 'https://example.org', authMode: 'bearer',
      fetchImpl: async (url, init) => {
        calls.push([new URL(String(url)).pathname, init?.method, init?.body ? JSON.parse(String(init.body)) : null]);
        return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json(null);
      },
    });
    const pref = { ...direction, mode: 'translated' as const, cacheKey: 'not-sent' };
    await client.getBookTranslationPreference('book');
    await client.saveBookTranslationPreference('book', pref);
    await client.getCachedTranslations('book', 4, pref);
    await client.clearBookTranslations('book');
    expect(calls).toEqual([
      ['/api/books/book/translation', 'GET', null],
      ['/api/books/book/translation', 'PUT', { ...direction, mode: 'translated' }],
      ['/api/books/book/chapters/4/translations', 'POST', direction],
      ['/api/books/book/translations', 'DELETE', null],
    ]);
  });
});
