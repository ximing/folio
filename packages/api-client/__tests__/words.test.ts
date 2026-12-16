import { describe, expect, it } from 'vitest';
import { wordRuns, englishTokens, lookupEnglishWord } from '../src/words.js';

describe('English reader dictionary', () => {
  it('round-trips mixed TXT, keeps contractions, splits em dashes and keeps hyphenated words', () => {
    const txt = '“I’m sorry—don’t go!”\n 雨。Well-known  fox…';
    const parts = englishTokens(txt);
    expect(parts.join('')).toBe(txt);
    expect(parts.filter((_, i) => i % 2)).toEqual(['I’m', 'sorry', 'don’t', 'go', 'Well-known', 'fox']);
  });

  it('keeps full word targets during a search across words', () => {
    const runs = wordRuns('The rain stopped.', 'ain sto');
    expect(runs.filter(r => r.word).map(r => r.token)).toEqual(['The', 'rain', 'stopped']);
    expect(runs.flatMap(r => r.parts).filter(p => p.marked).map(p => p.text).join('')).toBe('ain sto');
  });

  it('uses the bundled dictionary for phonetics, meanings and irregular forms', async () => {
    const went = await lookupEnglishWord('Went');
    expect(went.entry?.phonetic).toBeTruthy();
    expect(went.lemma?.word).toBe('go');
    expect(went.lemma?.meaning).toContain('去');
    expect((await lookupEnglishWord('children')).lemma?.word).toBe('child');
    expect((await lookupEnglishWord('running')).lemma?.word).toBe('run');
    expect((await lookupEnglishWord('was')).lemma?.word).toBe('be');
    expect((await lookupEnglishWord('saw')).entry?.meaning).toContain('锯');
    expect((await lookupEnglishWord('saw')).lemma?.word).toBe('see');
  });

  it('looks up exact contractions before possessives and handles unknown words', async () => {
    expect((await lookupEnglishWord('I’m')).entry?.meaning).toContain('我是');
    expect((await lookupEnglishWord('town’s')).lemma?.meaning).toContain('镇');
    expect((await lookupEnglishWord('well‑known')).entry?.meaning).toContain('众所周知');
    expect((await lookupEnglishWord('zzzzzz')).entry).toBeUndefined();
    expect(await lookupEnglishWord('../abc')).toEqual({});
  });
});
