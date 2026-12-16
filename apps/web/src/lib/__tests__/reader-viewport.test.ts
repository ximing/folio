import { afterEach, describe, expect, it, vi } from 'vitest';
import { readingPosition, restoreReadingPosition, visibleRange } from '../reader-viewport.js';
import { createApiClient } from '../api.js';

function paragraph(top: number, height: number) {
  return {
    getBoundingClientRect: vi.fn(() => ({ top, height, bottom: top + height })),
    querySelector: () => null,
  } as unknown as Element;
}

describe('reading position for translations', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('bounds the first request by the visible screen including partial paragraphs', () => {
    const rows = Array.from({ length: 3000 }, (_, i) => paragraph((i - 1000) * 100 + 55, 90));
    expect(visibleRange(rows, 62, 355)).toEqual({ first: 1000, last: 1002 });
    expect(rows.filter(node => vi.mocked(node.getBoundingClientRect).mock.calls.length).length).toBeLessThan(30);
    expect(visibleRange(rows, 145, 255)).toEqual({ first: 1001, last: 1001 });
    expect(visibleRange([], 62, 355)).toBeNull();
  });

  it('uses source offsets when layout changes, and falls back to ratios for older clients', () => {
    const scrollTo = vi.fn();
    vi.stubGlobal('window', { scrollY: 1500, innerHeight: 500, scrollTo });
    vi.stubGlobal('document', { documentElement: { scrollHeight: 3500 } });
    const children = [paragraph(-1250, 500), paragraph(-438, 1000)];
    const body = { children, closest: () => null, getAttribute: () => 'original' } as unknown as Element;
    const paragraphs = ['开场', '甲乙丙丁'.repeat(50)];
    const saved = readingPosition(body, paragraphs);
    expect(saved).toEqual({ paragraphIndex: 1, paragraphOffset: 100, scrollRatio: 0.5 });
    children[1] = paragraph(-100, 600);
    restoreReadingPosition(body, paragraphs, saved);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1638, behavior: 'instant' });
    restoreReadingPosition(body, paragraphs, { scrollRatio: 0.4 });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1200, behavior: 'instant' });
  });

  it('requests stored mode and translations for the active book without forwarding unrelated fields', async () => {
    const prefs = { mode: 'bilingual', sourceLanguage: 'zh', targetLanguage: 'en' } as const;
    const saved = { ...prefs, cacheKey: 'test-cache' };
    const cache = { lines: [null, 'Two'], cacheKey: 'test-cache' };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(null))
      .mockResolvedValueOnce(Response.json(saved))
      .mockResolvedValueOnce(Response.json(cache))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const api = createApiClient({ fetchImpl });
    const signal = new AbortController().signal;
    expect(await api.getBookTranslationPreference('b/1')).toBeNull();
    expect(await api.saveBookTranslationPreference('b/1', prefs)).toEqual(saved);
    const input = { ...saved, chapterFingerprint: '0123456789abcdef' };
    expect(await api.getCachedTranslations('b/1', 7, input, signal)).toEqual(cache);
    await api.clearBookTranslations('b/1');
    expect(fetchImpl.mock.calls.map(([url, req]) => [req?.method, url])).toEqual([
      ['GET', '/api/books/b%2F1/translation'],
      ['PUT', '/api/books/b%2F1/translation'],
      ['POST', '/api/books/b%2F1/chapters/7/translations'],
      ['DELETE', '/api/books/b%2F1/translations'],
    ]);
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({
      signal, body: JSON.stringify({
        sourceLanguage: 'zh', targetLanguage: 'en', chapterFingerprint: input.chapterFingerprint,
      }),
    });
  });
});
