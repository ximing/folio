import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TRANSLATION_SETTINGS, type TranslationMode } from '@folio/dto';
import { ReadingParagraphs } from '../../components/ReadingParagraphs.js';
import { createApiClient } from '../api.js';

describe('Reading translation', () => {
  const view = (mode: TranslationMode, lines?: (string | null)[], failed = false) =>
    renderToStaticMarkup(h(ReadingParagraphs, {
      mode, lines, failed, target: 'en', paragraphs: ['雨停了。', '她翻开书。'], query: '雨',
    }));

  it('keeps original-only reading free of translations and marks the original match', () => {
    const html = plain(view('original', ['Rain stopped.']));
    expect(html).toContain('<mark>雨</mark><span>停了。</span>');
    expect(html).not.toContain('Rain');
  });

  const plain = (html: string) => html.replace(/<span role="button"[^>]*>([^<]+)<\/span>/g, '$1');

  it('exposes English words without making non-English translations clickable', () => {
    const html = view('bilingual', ['Rain stopped.']);
    expect(html).toContain('data-word="Rain"');
    expect(html).toContain('data-word="stopped"');
    const other = renderToStaticMarkup(h(ReadingParagraphs, {
      mode: 'bilingual', lines: ['La pluie.'], target: 'fr', failed: false, query: '', paragraphs: ['雨'],
    }));
    expect(other).not.toContain('data-word');
  });

  it('pairs translations by paragraph and escapes model output', () => {
    const html = plain(view('bilingual', ['Rain stopped.', '<i>She opened a book.</i>']));
    expect(html).toContain('停了。</span><span class="translated-text" lang="en">Rain stopped.</span></p>');
    expect(html).toContain('她翻开书。<span class="translated-text" lang="en">&lt;i&gt;She opened a book.&lt;/i&gt;');
  });

  it('anchors searches to the matching source paragraph in translation-only mode', () => {
    const html = plain(view('translated', ['Rain stopped.', 'She opened a book.']));
    expect(html).not.toContain('雨');
    expect(html).not.toContain('她');
    expect(html).toContain('<mark>Rain stopped.</mark>');
  });

  it('retains completed translations and restores missing text after interruption', () => {
    expect(view('translated', ['Rain stopped.'])).toContain('translation-pending');
    const html = plain(view('translated', ['Rain stopped.'], true));
    expect(html).toContain('Rain stopped.');
    expect(html).toContain('她翻开书。');
    expect(html).not.toContain('translation-pending');
  });

  it('aligns sparse translations without shifting another paragraph into a gap', () => {
    const html = plain(view('bilingual', [null, 'She opened a book.']));
    const paragraphs = html.match(/<p\b[^>]*>.*?<\/p>/gs) ?? [];
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]).toContain('data-paragraph="0"');
    expect(paragraphs[0]).not.toContain('translated-text');
    expect(paragraphs[1]).toContain('data-paragraph="1"');
    expect(paragraphs[1]).toContain('她翻开书。<span class="translated-text" lang="en">She opened a book.');
    expect(html.match(/translated-text/g)).toHaveLength(1);
  });

  it('keeps settings private to the current session and passes cancellation to batch requests', async () => {
    const body = { ...DEFAULT_TRANSLATION_SETTINGS, model: 'example' };
    const saved = { ...body, apiKeySet: true };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(null))
      .mockResolvedValueOnce(Response.json(saved))
      .mockResolvedValueOnce(Response.json({ translation: 'Hello.' }))
      .mockResolvedValueOnce(Response.json({ translations: ['Hello.'] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const api = createApiClient({ fetchImpl });
    expect(await api.getTranslationSettings()).toBeNull();
    expect(await api.saveTranslationSettings(body)).toEqual(saved);
    expect(await api.testTranslationSettings(body)).toEqual({ translation: 'Hello.' });
    const { signal } = new AbortController();
    const input = { start: 0, paragraphs: ['你好。'], sourceLanguage: 'zh', targetLanguage: 'en' };
    expect(await api.translateBatch('book/id', 1, input, signal)).toEqual({ translations: ['Hello.'] });
    await api.deleteTranslationSettings();
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['/api/me/translation', 'GET'],
      ['/api/me/translation', 'PUT'],
      ['/api/me/translation/test', 'POST'],
      ['/api/books/book%2Fid/chapters/1/translate', 'POST'],
      ['/api/me/translation', 'DELETE'],
    ]);
    expect(fetchImpl.mock.calls[1]?.[1]?.body).toBe(JSON.stringify(body));
    expect(fetchImpl.mock.calls[3]?.[1]).toMatchObject({ signal, body: JSON.stringify(input) });
    expect(fetchImpl.mock.calls.every(([, init]) => init?.credentials === 'include')).toBe(true);
  });
});
