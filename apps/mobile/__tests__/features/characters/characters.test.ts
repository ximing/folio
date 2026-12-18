import {
  CHARACTER_FULL_PARAGRAPH,
  characterCacheKey,
  chunkReadText,
  type CharacterEdge,
  type CharacterGraph,
  type CharacterProfile,
  type CharacterView,
} from '@folio/dto';
import { describe, expect, it, vi } from 'vitest';
import {
  clientCharacterView,
  graphIsSafe,
  presentGraph,
  progressForCharacterRequest,
} from '../../../src/features/characters/boundary.js';
import {
  characterProgressKey,
  emptyCharacterCache,
  parseCharacterCache,
  parseCharacterProgress,
  recallGraph,
  rememberGraph,
} from '../../../src/features/characters/cache.js';
import {
  CharacterGenerationError,
  generateFromReadPosition,
  loadCharacterGraph,
  type CharacterClient,
} from '../../../src/features/characters/generate.js';
import { layoutGraph, shortLabel } from '../../../src/features/characters/layout.js';

const BOOK = '22222222-2222-4222-8222-222222222222';

function view(chapterIndex: number, paragraphIndex: number, fullChapter = false, chapterTitle = '章节'): CharacterView {
  return { chapterIndex, paragraphIndex, fullChapter, chapterTitle };
}

function person(partial: Partial<CharacterProfile> & Pick<CharacterProfile, 'id' | 'name'>): CharacterProfile {
  return {
    aliases: [],
    firstChapterIndex: 0,
    firstParagraphIndex: 0,
    summaries: [],
    excerpts: [],
    ...partial,
  };
}

function edge(partial: Partial<CharacterEdge> & Pick<CharacterEdge, 'id' | 'fromId' | 'toId'>): CharacterEdge {
  return {
    fromName: partial.fromId,
    toName: partial.toId,
    label: '相识',
    descriptions: [],
    ...partial,
  };
}

function graph(overrides: Partial<CharacterGraph> = {}): CharacterGraph {
  const nextView = overrides.view === undefined ? view(0, 0, false, '开篇') : overrides.view;
  const base: CharacterGraph = {
    bookId: BOOK,
    title: '测试书',
    cacheKey: characterCacheKey(BOOK, nextView),
    modelConfigured: true,
    blocked: null,
    atProgress: true,
    progress: { chapterIndex: 0, paragraphIndex: 0 },
    view: nextView,
    chapters: nextView ? [{ index: nextView.chapterIndex, title: nextView.chapterTitle }] : [],
    characters: [],
    relations: [],
    coveredChunks: 0,
    remainingChunks: 0,
    generatedChunks: 0,
  };
  return {
    ...base,
    ...overrides,
    cacheKey: overrides.cacheKey ?? characterCacheKey(BOOK, nextView),
  };
}

describe('character spoiler boundary', () => {
  const progress = { chapterIndex: 10, paragraphIndex: 4 };

  it('uses the same ceiling as a reader who has not reached the requested page', () => {
    expect(clientCharacterView(progress, { chapterIndex: 2, paragraphIndex: 0 })).toEqual({
      chapterIndex: 2,
      paragraphIndex: CHARACTER_FULL_PARAGRAPH,
      fullChapter: true,
    });
    expect(clientCharacterView(progress, { chapterIndex: 10, paragraphIndex: 99 })).toEqual({
      chapterIndex: 10,
      paragraphIndex: 4,
      fullChapter: false,
    });
    expect(clientCharacterView(progress, { chapterIndex: 12, paragraphIndex: 3 })).toEqual({
      chapterIndex: 10,
      paragraphIndex: 3,
      fullChapter: false,
    });
    expect(clientCharacterView(progress, { chapterIndex: 12, paragraphIndex: 99 })).toEqual({
      chapterIndex: 10,
      paragraphIndex: 4,
      fullChapter: false,
    });
    expect(clientCharacterView(null, { chapterIndex: 2, paragraphIndex: 0 })).toBeNull();
  });

  it('rejects a later chapter, a later paragraph, and a cache key that does not match its view', () => {
    const requested = { chapterIndex: 1, paragraphIndex: 2 };
    const laterChapter = graph({ view: view(8, 0, false, '后文') });
    const laterParagraph = graph({ view: view(1, 9, false, '本章') });
    const mismatched = graph({
      view: view(1, 2),
      cacheKey: characterCacheKey(BOOK, view(8, 0)),
    });
    const full = graph({ view: view(1, CHARACTER_FULL_PARAGRAPH, true, '本章') });
    expect(graphIsSafe(laterChapter, requested)).toBe(false);
    expect(graphIsSafe(laterParagraph, requested)).toBe(false);
    expect(graphIsSafe(mismatched, requested)).toBe(false);
    expect(graphIsSafe(full, { chapterIndex: 1, paragraphIndex: 0 })).toBe(true);
    expect(graphIsSafe(graph({ view: null }), requested)).toBe(true);
    expect(graphIsSafe(graph({ view: null, characters: [person({ id: 'a', name: '张小凡' })] }), requested)).toBe(false);
    expect(presentGraph(laterChapter, requested)).toBeNull();
  });

  it('removes a later person, chapter title, excerpt and alias that the kept text never uses', () => {
    const shown = presentGraph(graph({
      view: view(0, 2, false, '开篇'),
      chapters: [
        { index: 0, title: '开篇' },
        { index: 8, title: '飞升' },
      ],
      characters: [
        person({
          id: 'a',
          name: '张小凡',
          aliases: ['小凡', '韩立'],
          summaries: [{ chapterIndex: 0, paragraphIndex: 1, text: '青云门弟子' }],
          excerpts: [
            { chapterIndex: 0, paragraphIndex: 1, text: '张小凡低头' },
            { chapterIndex: 8, paragraphIndex: 0, text: '后文里的称呼' },
          ],
        }),
        person({
          id: 'c',
          name: '田不易',
          firstParagraphIndex: 1,
          summaries: [{ chapterIndex: 0, paragraphIndex: 1, text: '师尊' }],
        }),
        person({
          id: 'b',
          name: '韩立',
          firstChapterIndex: 8,
          summaries: [{ chapterIndex: 8, paragraphIndex: 0, text: '飞升' }],
        }),
      ],
      relations: [
        edge({
          id: 'early',
          fromId: 'a',
          toId: 'c',
          fromName: '韩立',
          toName: '田不易',
          label: '师徒',
          descriptions: [
            { chapterIndex: 0, paragraphIndex: 1, text: '拜入门下', excerpt: '张小凡行礼' },
            { chapterIndex: 8, paragraphIndex: 0, text: '飞升之后', excerpt: '后文' },
          ],
        }),
        edge({
          id: 'late',
          fromId: 'b',
          toId: 'a',
          fromName: '韩立',
          toName: '张小凡',
          descriptions: [{ chapterIndex: 8, paragraphIndex: 0, text: '飞升', excerpt: '后文' }],
        }),
      ],
    }), { chapterIndex: 0, paragraphIndex: 2 });

    expect(shown).not.toBeNull();
    const text = JSON.stringify(shown);
    expect(text).not.toContain('韩立');
    expect(text).not.toContain('飞升');
    expect(shown?.characters.map((item) => item.name)).toEqual(['张小凡', '田不易']);
    expect(shown?.characters[0]?.aliases).toEqual(['小凡']);
    expect(shown?.characters[0]?.excerpts).toHaveLength(1);
    expect(shown?.chapters.map((item) => item.title)).toEqual(['开篇']);
    expect(shown?.relations).toEqual([
      expect.objectContaining({ fromName: '张小凡', toName: '田不易', label: '师徒' }),
    ]);
    expect(shown?.relations[0]?.descriptions).toHaveLength(1);
  });

  it('keeps already-read paragraphs and drops the unread paragraph and the next chapter', () => {
    const chunks = chunkReadText([
      { chapterIndex: 0, paragraphs: ['张小凡走进大竹峰。', '田不易站在门口。'] },
      { chapterIndex: 1, paragraphs: ['韩立在乱星海修炼。', '飞升之后再无踪迹。'] },
    ], { chapterIndex: 0, paragraphIndex: 0 });
    const text = JSON.stringify(chunks);
    expect(text).toContain('张小凡');
    expect(text).not.toContain('田不易');
    expect(text).not.toContain('韩立');
    expect(text).not.toContain('飞升');
    expect(chunks).toEqual([
      expect.objectContaining({ chapterIndex: 0, paragraphStart: 0, paragraphEnd: 0 }),
    ]);
  });
});

describe('character cache', () => {
  it('recalls only the exact boundary and scrubs that copy again', () => {
    const early = graph({
      view: view(1, CHARACTER_FULL_PARAGRAPH, true, '第二章'),
      chapters: [
        { index: 1, title: '第二章' },
        { index: 9, title: '飞升' },
      ],
      characters: [
        person({ id: 'a', name: '张小凡', firstChapterIndex: 1 }),
        person({ id: 'b', name: '韩立', firstChapterIndex: 9, summaries: [{ chapterIndex: 9, paragraphIndex: 0, text: '飞升' }] }),
      ],
    });
    const later = graph({ view: view(4, 6, false, '第五章') });
    const file = rememberGraph(rememberGraph(emptyCharacterCache(), early), later);

    const found = recallGraph(
      file,
      BOOK,
      { chapterIndex: 5, paragraphIndex: 1 },
      { chapterIndex: 1, paragraphIndex: 0 },
    );
    expect(found?.cacheKey).toBe(characterCacheKey(BOOK, view(1, CHARACTER_FULL_PARAGRAPH, true)));
    expect(found?.characters.map((item) => item.name)).toEqual(['张小凡']);
    expect(JSON.stringify(found)).not.toContain('韩立');

    expect(recallGraph(file, BOOK, { chapterIndex: 4, paragraphIndex: 6 }, { chapterIndex: 4, paragraphIndex: 2 })).toBeNull();
    expect(recallGraph(file, BOOK, { chapterIndex: 4, paragraphIndex: 6 }, { chapterIndex: 8, paragraphIndex: 0 })).toBeNull();
    expect(recallGraph(file, BOOK, null, { chapterIndex: 1, paragraphIndex: 0 })).toBeNull();
    expect(recallGraph(
      file,
      BOOK,
      { chapterIndex: 1, paragraphIndex: 0 },
      { chapterIndex: 1, paragraphIndex: 0 },
    )).toBeNull();
  });

  it('keeps a later ceiling for lookback and ignores a ceiling behind the open page', () => {
    const requested = { chapterIndex: 1, paragraphIndex: 0 };
    expect(progressForCharacterRequest(requested, { chapterIndex: 5, paragraphIndex: 2 })).toEqual({
      chapterIndex: 5,
      paragraphIndex: 2,
    });
    expect(progressForCharacterRequest(
      { chapterIndex: 3, paragraphIndex: 1 },
      { chapterIndex: 1, paragraphIndex: 9 },
    )).toEqual({ chapterIndex: 3, paragraphIndex: 1 });
    expect(progressForCharacterRequest(requested, { chapterIndex: 1, paragraphIndex: 0.5 })).toEqual(requested);
    expect(characterProgressKey('user-a', BOOK)).toBe(`folio.characters.progress.v1.user-a.${BOOK}`);
    expect(characterProgressKey('user-a', BOOK)).not.toBe(characterProgressKey('user-b', BOOK));
    expect(parseCharacterProgress(JSON.stringify({ chapterIndex: 4, paragraphIndex: 2 }))).toEqual({
      chapterIndex: 4,
      paragraphIndex: 2,
    });
    expect(parseCharacterProgress(JSON.stringify({ chapterIndex: -1, paragraphIndex: 0 }))).toBeNull();
    expect(parseCharacterProgress('not-json')).toBeNull();
  });

  it('rejects a mismatched key and keeps the latest forty graphs', () => {
    const file = emptyCharacterCache();
    const mismatched = graph({ cacheKey: `${BOOK}:spoiler` });
    expect(rememberGraph(file, mismatched)).toBe(file);

    let stored = file;
    for (let index = 0; index < 41; index += 1) {
      stored = rememberGraph(stored, graph({ view: view(0, index) }));
    }
    expect(stored.graphs).toHaveLength(40);
    expect(stored.graphs[0]?.view?.paragraphIndex).toBe(1);
    expect(stored.graphs.at(-1)?.view?.paragraphIndex).toBe(40);

    const raw = JSON.stringify({
      graphs: [graph({ view: view(0, 1) }), { cacheKey: 'nope', view: view(3, 0) }],
    });
    expect(parseCharacterCache(raw).graphs).toHaveLength(1);
    expect(parseCharacterCache('{')).toEqual(emptyCharacterCache());
  });
});

describe('character generation', () => {
  function client(extract: CharacterClient['extractCharacters']): CharacterClient {
    return {
      getCharacterGraph: vi.fn(async () => graph()),
      extractCharacters: extract,
    };
  }

  it('loads with a position query and does not extract', async () => {
    const api = client(vi.fn());
    await loadCharacterGraph(api, BOOK, { chapterIndex: 2, paragraphIndex: 4 });
    expect(api.getCharacterGraph).toHaveBeenCalledWith(BOOK, { chapterIndex: 2, paragraphIndex: 4 });
    expect(api.extractCharacters).not.toHaveBeenCalled();
  });

  it('refuses to call the model unless the reader asks and a model is configured', async () => {
    const extract = vi.fn(async () => graph());
    const api = client(extract);
    const requested = { chapterIndex: 1, paragraphIndex: 2 };
    await expect(generateFromReadPosition({
      client: api,
      bookId: BOOK,
      requested,
      userTriggered: false,
    })).rejects.toBeInstanceOf(CharacterGenerationError);
    await expect(generateFromReadPosition({
      client: api,
      bookId: BOOK,
      requested,
      userTriggered: true,
      modelConfigured: false,
    })).rejects.toMatchObject({ code: 'model_missing' });
    expect(extract).not.toHaveBeenCalled();
  });

  it('repeats the same early ceiling and stops when the reader cancels', async () => {
    const bodies: unknown[] = [];
    let calls = 0;
    const extract = vi.fn(async (_bookId: string, input: unknown) => {
      bodies.push(input);
      calls += 1;
      return graph({
        progress: { chapterIndex: 20, paragraphIndex: 80 },
        remainingChunks: calls < 3 ? 4 : 0,
        generatedChunks: calls < 3 ? 2 : 0,
      });
    });
    const requested = { chapterIndex: 1, paragraphIndex: 2 };
    let continueReading = true;
    const once = await generateFromReadPosition({
      client: client(extract),
      bookId: BOOK,
      requested,
      userTriggered: true,
      shouldContinue: () => continueReading,
      onProgress: () => {
        continueReading = false;
      },
    });
    expect(once.remainingChunks).toBe(4);
    expect(bodies).toEqual([{ chapterIndex: 1, paragraphIndex: 2 }]);

    const refreshed = await generateFromReadPosition({
      client: client(extract),
      bookId: BOOK,
      requested,
      userTriggered: true,
      refresh: true,
    });
    expect(refreshed.generatedChunks).toBe(2);
    expect(bodies.at(-1)).toEqual({ chapterIndex: 1, paragraphIndex: 2, refresh: true });
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it('stops when a window produces nothing and caps a long continuation', async () => {
    let calls = 0;
    const stalled = vi.fn(async () => {
      calls += 1;
      return graph({ remainingChunks: 5, generatedChunks: 0 });
    });
    await generateFromReadPosition({
      client: client(stalled),
      bookId: BOOK,
      requested: { chapterIndex: 0, paragraphIndex: 0 },
      userTriggered: true,
    });
    expect(calls).toBe(1);

    let continued = 0;
    const endless = vi.fn(async () => {
      continued += 1;
      return graph({ remainingChunks: 1, generatedChunks: 1 });
    });
    await generateFromReadPosition({
      client: client(endless),
      bookId: BOOK,
      requested: { chapterIndex: 0, paragraphIndex: 0 },
      userTriggered: true,
    });
    expect(continued).toBe(41);
  });
});

describe('character layout', () => {
  it('centers a single person and shortens a long name by characters', () => {
    expect(layoutGraph(1, 200, 100)).toEqual([{ x: 100, y: 50 }]);
    expect(layoutGraph(0, 200, 100)).toEqual([]);
    expect(layoutGraph(4, 200, 120)).toHaveLength(4);
    expect(shortLabel('张小凡🙂和田不易', 4)).toBe('张小凡🙂');
    expect(shortLabel('田不易')).toBe('田不易');
  });
});
