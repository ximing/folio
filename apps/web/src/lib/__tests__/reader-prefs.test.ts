import { describe, expect, it } from 'vitest';
import {
  DEFAULT_READER_PREFS,
  READER_PREFS_STORAGE_KEY,
  loadReaderPrefs,
  normalizeReaderPrefs,
  saveReaderPrefs,
  type StorageLike,
} from '../reader-prefs';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('reader preferences helpers', () => {
  it('normalizes and clamps out-of-range values', () => {
    const normalized = normalizeReaderPrefs({
      theme: 'invalid' as unknown as 'paper',
      fontSize: 99,
      lineHeight: 1.1,
      maxWidth: 1200,
    });

    expect(normalized).toEqual({
      theme: DEFAULT_READER_PREFS.theme,
      fontSize: 24,
      lineHeight: 1.6,
      maxWidth: 960,
    });
  });

  it('persists and reloads preferences from storage', () => {
    const store = createMemoryStorage();
    saveReaderPrefs({ theme: 'sepia', fontSize: 20, lineHeight: 2.0, maxWidth: 800 }, store);

    expect(loadReaderPrefs(store)).toEqual({
      theme: 'sepia',
      fontSize: 20,
      lineHeight: 2.0,
      maxWidth: 800,
    });
  });

  it('falls back to defaults on corrupt JSON or unavailable storage', () => {
    const store = createMemoryStorage();
    store.setItem(READER_PREFS_STORAGE_KEY, '{not-json');

    expect(loadReaderPrefs(store)).toEqual(DEFAULT_READER_PREFS);
    expect(loadReaderPrefs(null)).toEqual(DEFAULT_READER_PREFS);
  });
});
