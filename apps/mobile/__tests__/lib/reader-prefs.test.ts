import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => new Map<string, string>());

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      storage.delete(key);
    }),
  },
}));

import {
  DEFAULT_READER_PREFS,
  loadReaderPrefs,
  mergeReaderPrefs,
  normalizeReaderPrefs,
  READER_PREFS_STORAGE_KEY,
  saveReaderPrefs,
} from '../../src/lib/reader-prefs';

describe('reader-prefs', () => {
  beforeEach(() => {
    storage.clear();
  });

  it('returns defaults when input is missing or invalid', () => {
    expect(normalizeReaderPrefs(null)).toEqual(DEFAULT_READER_PREFS);
    expect(normalizeReaderPrefs('bad')).toEqual(DEFAULT_READER_PREFS);
    expect(normalizeReaderPrefs({ theme: 'neon', mode: '3d' })).toEqual(DEFAULT_READER_PREFS);
  });

  it('clamps numeric bounds and rounds lineHeight to 1 decimal', () => {
    const normalized = normalizeReaderPrefs({
      theme: 'sepia',
      mode: 'page',
      fontSize: 99,
      lineHeight: 1.23,
      paragraphSpacing: 2,
      horizontalPadding: 60,
      keepAwake: false,
    });
    expect(normalized).toEqual({
      theme: 'sepia',
      mode: 'page',
      fontSize: 26,
      lineHeight: 1.5,
      paragraphSpacing: 8,
      horizontalPadding: 32,
      keepAwake: false,
    });
  });

  it('merges partial patches with clamping', () => {
    const next = mergeReaderPrefs(DEFAULT_READER_PREFS, {
      theme: 'dark',
      fontSize: 10,
      lineHeight: 2.04,
    });
    expect(next.theme).toBe('dark');
    expect(next.fontSize).toBe(15);
    expect(next.lineHeight).toBe(2.0);
    expect(next.mode).toBe(DEFAULT_READER_PREFS.mode);
  });

  it('persists and hydrates preferences from AsyncStorage', async () => {
    expect(await loadReaderPrefs()).toEqual(DEFAULT_READER_PREFS);

    const saved = await saveReaderPrefs({
      theme: 'sepia',
      mode: 'page',
      fontSize: 21,
      lineHeight: 1.9,
      paragraphSpacing: 18,
      horizontalPadding: 24,
      keepAwake: false,
    });
    expect(saved.fontSize).toBe(21);
    expect(storage.has(READER_PREFS_STORAGE_KEY)).toBe(true);

    const loaded = await loadReaderPrefs();
    expect(loaded).toEqual(saved);
  });

  it('recovers gracefully from corrupt JSON in storage', async () => {
    storage.set(READER_PREFS_STORAGE_KEY, '{not-json');
    expect(await loadReaderPrefs()).toEqual(DEFAULT_READER_PREFS);
  });
});
