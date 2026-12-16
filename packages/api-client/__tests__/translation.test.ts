import { DEFAULT_TRANSLATION_SETTINGS, type TranslationBatchInput } from '@folio/dto';
import { describe, expect, it, vi } from 'vitest';
import { createFolioClient, translateChapterParagraphs } from '../src/index.js';

const chapter = (content: string) => ({
  bookId: 'sample', title: '序 章', content, index: 0, wordCount: content.length,
  prevIndex: null, nextIndex: null, totalChapters: 1,
});
const direction = { sourceLanguage: 'zh', targetLanguage: 'en' } as const;
const translateBatch = async (_book: string, _index: number, batch: TranslationBatchInput) =>
  ({ translations: batch.paragraphs.map(line => 'EN' + line) });

describe('paragraph translation', () => {
  it('skips titles and empty lines, batches in order and reports completed paragraphs', async () => {
    const client = { translateBatch: vi.fn(translateBatch) };
    const lines = Array.from({ length: 26 }, (_, i) => String(i));
    const progress = vi.fn();
    const result = await translateChapterParagraphs(client,
      chapter('序章\r\n\n ' + lines.join(' \r\n\n ') + '\n'), direction, new AbortController().signal, progress);
    expect(result).toEqual(lines.map(line => 'EN' + line));
    expect(client.translateBatch.mock.calls.map(([, , b]) => b.start)).toEqual([0, 24]);
    expect(progress.mock.calls).toEqual([[result.slice(0, 24), 26], [result, 26]]);
    await expect(translateChapterParagraphs(client, chapter('序章\n'), direction,
      new AbortController().signal)).resolves.toEqual([]);
    expect(client.translateBatch).toHaveBeenCalledTimes(2);
  });

  it('does not split a surrogate pair or turn a long TXT line into multiple paragraphs', async () => {
    const line = '雨'.repeat(1799);
    const client = { translateBatch: vi.fn(translateBatch) };
    const result = await translateChapterParagraphs(client, chapter(line + '🌧️\n云'), direction,
      new AbortController().signal);
    expect(result).toEqual(['EN' + line + ' EN🌧️', 'EN云']);
    expect(client.translateBatch.mock.calls[1]?.[2].paragraphs).toEqual(['🌧️', '云']);
  });

  it('stops on cancellation and never shifts later paragraphs after malformed results', async () => {
    const ctl = new AbortController();
    const client = { translateBatch: vi.fn(translateBatch) };
    const book = chapter('水\n'.repeat(35));
    await expect(translateChapterParagraphs(client, book, direction, ctl.signal, () => ctl.abort()))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(client.translateBatch).toHaveBeenCalledTimes(1);
    client.translateBatch.mockResolvedValueOnce({ translations: ['water'] });
    await expect(translateChapterParagraphs(client, book, direction, new AbortController().signal))
      .rejects.toThrow('段落不完整');
    expect(client.translateBatch).toHaveBeenCalledTimes(2);
  });

  it('uses authenticated settings routes and sends no credentials in chapter payloads', async () => {
    const requests: Array<[string, string, unknown]> = [];
    const client = createFolioClient({
      baseUrl: 'https://example.org', authMode: 'bearer',
      fetchImpl: async (url, init) => {
        requests.push([String(url).slice('https://example.org'.length), init?.method ?? 'GET',
          init?.body ? JSON.parse(String(init.body)) : null]);
        return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json(null);
      },
    });
    const settings = { ...DEFAULT_TRANSLATION_SETTINGS, model: 'demo' };
    const batch = { ...direction, start: 0, paragraphs: ['云'] };
    await client.getTranslationSettings();
    await client.testTranslationSettings(settings);
    await client.saveTranslationSettings(settings);
    await client.translateBatch('sample', 0, batch);
    await client.deleteTranslationSettings();
    expect(requests).toEqual([
      ['/api/me/translation', 'GET', null],
      ['/api/me/translation/test', 'POST', settings],
      ['/api/me/translation', 'PUT', settings],
      ['/api/books/sample/chapters/0/translate', 'POST', batch],
      ['/api/me/translation', 'DELETE', null],
    ]);
  });
});
