import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookTranslationPreference, ChapterDetail } from '@folio/dto';
import { createTranslationStorage } from '../../../src/features/reader/translation-storage.js';

const { prefs, files } = vi.hoisted(() => ({
  prefs: new Map<string, string>(),
  files: new Map<string, string>(),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    async getItem(key: string) { return prefs.get(key); },
    async setItem(key: string, value: string) { prefs.set(key, value); },
    async removeItem(key: string) { prefs.delete(key); },
  },
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  async digestStringAsync(_: string, input: string) { return encodeURIComponent(input); },
}));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  Directory: class {
    path: string;
    constructor(...parts: string[]) { this.path = parts.join('/') + '/'; }
    get exists() { return [...files.keys()].some(key => key.startsWith(this.path)); }
    create() {}
    delete() {
      for (const key of files.keys()) if (key.startsWith(this.path)) files.delete(key);
    }
  },
  File: class {
    key: string;
    constructor(dir: { path: string }, name: string) { this.key = dir.path + name; }
    get exists() { return files.has(this.key); }
    async text() { return files.get(this.key); }
    write(value: string) { files.set(this.key, value); }
  },
}));

const preference: BookTranslationPreference = {
  cacheKey: 'model1', sourceLanguage: 'zh', targetLanguage: 'en', mode: 'bilingual',
};
const chapter: ChapterDetail = {
  bookId: 'book', index: 1, wordCount: 6, totalChapters: 3, prevIndex: 0, nextIndex: 2,
  title: '午夜', content: '雨停了。\n灯亮了。',
};
const partial = { lines: [null, 'The light came on.'], cacheKey: preference.cacheKey };

describe('per-book translation storage', () => {
  const open = () => createTranslationStorage('server', 'account', 'book');
  beforeEach(() => { prefs.clear(); files.clear(); });

  it('remembers the mode, direction and sparse translations across offline restarts', async () => {
    const storage = open();
    await storage.remember(preference, true);
    const slot = await storage.chapter(chapter, preference);
    slot.save(partial);
    slot.save({ lines: [null, null], cacheKey: '' });
    slot.save({ lines: [null, null], cacheKey: 'model1' });
    const reopened = open();
    expect(await reopened.preference()).toEqual({ value: preference, dirty: true });
    expect(await (await reopened.chapter(chapter, preference)).load()).toMatchObject(partial);
    expect([...files.values()].join('')).not.toContain('雨停了');
    await reopened.remember(preference);
    expect((await open().preference())?.dirty).toBe(false);
  });

  it('isolates books, accounts and servers and clears all languages only for the selected book', async () => {
    const storage = open();
    await storage.remember(preference);
    (await storage.chapter(chapter, preference)).save(partial);
    (await storage.chapter(chapter, { ...preference, targetLanguage: 'fr' })).save(partial);
    for (const other of [
      createTranslationStorage('other', 'account', 'book'),
      createTranslationStorage('server', 'other', 'book'),
      createTranslationStorage('server', 'account', 'other'),
    ]) {
      expect(await other.preference()).toBeNull();
      const slot = await other.chapter(chapter, preference);
      expect(await slot.load()).toBeUndefined();
      slot.save(partial);
    }
    await storage.clear();
    expect(await open().preference()).toBeNull();
    expect(await (await open().chapter(chapter, preference)).load()).toBeUndefined();
    expect(files.size).toBe(3);
  });

  it('does not restore translations with obsolete source, generation, language, or corrupt data', async () => {
    const storage = open();
    const slot = await storage.chapter(chapter, preference);
    slot.save(partial);
    expect(await (await storage.chapter({ ...chapter, content: '下雨了。\n灯亮了。' }, preference)).load()).toBeUndefined();
    expect(await (await storage.chapter(chapter, { ...preference, cacheKey: 'new' })).load()).toBeUndefined();
    expect(await (await storage.chapter(chapter, { ...preference, targetLanguage: 'ja' })).load()).toBeUndefined();
    slot.save({ ...partial, lines: ['broken'] });
    expect(await slot.load()).toBeUndefined();
    for (const key of files.keys()) files.set(key, '{');
    expect(await slot.load()).toBeUndefined();
  });
});
