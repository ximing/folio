import {
  CHARACTER_FULL_PARAGRAPH,
  characterCacheKey,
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
import { loadCharacterGraph, type CharacterClient } from '../../../src/features/characters/load.js';
import { layoutGraph, shortLabel } from '../../../src/features/characters/layout.js';

const BOOK = '22222222-2222-4222-8222-222222222222';

function view(chapterIndex: number, paragraphIndex: number, fullChapter = false, chapterTitle = '章节'): CharacterView {
  return { chapterIndex, paragraphIndex, fullChapter, chapterTitle };
}

function person(partial: Partial<CharacterProfile> & Pick<CharacterProfile, 'id' | 'name'>): CharacterProfile {
  return {
    aliases: [],
    note: '',
    firstChapterIndex: 0,
    firstParagraphIndex: 0,
    excerpts: [],
    ...partial,
  };
}

function edge(partial: Partial<CharacterEdge> & Pick<CharacterEdge, 'id' | 'fromId' | 'toId'>): CharacterEdge {
  return {
    fromName: partial.fromId,
    toName: partial.toId,
    label: '相识',
    note: '',
    chapterIndex: 0,
    paragraphIndex: 0,
    ...partial,
  };
}

function graph(overrides: Partial<CharacterGraph> = {}): CharacterGraph {
  const nextView = overrides.view === undefined ? view(0, 0, false, '开篇') : overrides.view;
  const base: CharacterGraph = {
    bookId: BOOK,
    title: '测试书',
    cacheKey: characterCacheKey(BOOK, nextView),
    blocked: null,
    atProgress: true,
    progress: { chapterIndex: 0, paragraphIndex: 0 },
    view: nextView,
    chapters: nextView ? [{ index: nextView.chapterIndex, title: nextView.chapterTitle }] : [],
    characters: [],
    relations: [],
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

  it('removes a later person, chapter title, excerpt and relation', () => {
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
          aliases: ['小凡'],
          excerpts: [
            { id: 'e1', chapterIndex: 0, paragraphIndex: 1, text: '张小凡低头' },
            { id: 'e2', chapterIndex: 8, paragraphIndex: 0, text: '后文里的称呼' },
          ],
        }),
        person({
          id: 'c',
          name: '田不易',
          excerpts: [{ id: 'e3', chapterIndex: 0, paragraphIndex: 1, text: '师尊站着' }],
        }),
        person({
          id: 'b',
          name: '韩立',
          excerpts: [{ id: 'e4', chapterIndex: 8, paragraphIndex: 0, text: '飞升' }],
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
          note: '拜入门下',
          chapterIndex: 0,
          paragraphIndex: 1,
        }),
        edge({
          id: 'late',
          fromId: 'b',
          toId: 'a',
          label: '后来',
          chapterIndex: 8,
          paragraphIndex: 0,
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
      expect.objectContaining({ fromName: '张小凡', toName: '田不易', label: '师徒', note: '拜入门下' }),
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
        person({
          id: 'a',
          name: '张小凡',
          firstChapterIndex: 1,
          excerpts: [{ id: 'early', chapterIndex: 1, paragraphIndex: 0, text: '张小凡' }],
        }),
        person({
          id: 'b',
          name: '韩立',
          excerpts: [{ id: 'late', chapterIndex: 9, paragraphIndex: 0, text: '飞升' }],
        }),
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

describe('character loading', () => {
  it('loads with a position query', async () => {
    const api: CharacterClient = { getCharacterGraph: vi.fn(async () => graph()) };
    await loadCharacterGraph(api, BOOK, { chapterIndex: 2, paragraphIndex: 4 });
    expect(api.getCharacterGraph).toHaveBeenCalledWith(BOOK, { chapterIndex: 2, paragraphIndex: 4 });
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
