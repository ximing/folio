export type ReaderTheme = 'paper' | 'sepia' | 'dark';

export interface ReaderPrefs {
  theme: ReaderTheme;
  fontSize: number; // 15..24
  lineHeight: number; // 1.6..2.2
  maxWidth: number; // 640..960
}

export const READER_PREFS_STORAGE_KEY = 'folio.reader.prefs.v1';

export const DEFAULT_READER_PREFS: ReaderPrefs = {
  theme: 'paper',
  fontSize: 18,
  lineHeight: 1.9,
  maxWidth: 760,
};

export const READER_LIMITS = {
  fontSize: { min: 15, max: 24, step: 1 },
  lineHeight: { min: 1.6, max: 2.2, step: 0.1 },
  maxWidth: { min: 640, max: 960, step: 40 },
} as const;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function normalizeReaderPrefs(raw: Partial<ReaderPrefs> | null | undefined): ReaderPrefs {
  const theme: ReaderTheme =
    raw?.theme === 'paper' || raw?.theme === 'sepia' || raw?.theme === 'dark'
      ? raw.theme
      : DEFAULT_READER_PREFS.theme;

  const fontSize =
    typeof raw?.fontSize === 'number'
      ? Math.round(clamp(raw.fontSize, READER_LIMITS.fontSize.min, READER_LIMITS.fontSize.max))
      : DEFAULT_READER_PREFS.fontSize;

  const lineHeight =
    typeof raw?.lineHeight === 'number'
      ? round1(clamp(raw.lineHeight, READER_LIMITS.lineHeight.min, READER_LIMITS.lineHeight.max))
      : DEFAULT_READER_PREFS.lineHeight;

  const maxWidth =
    typeof raw?.maxWidth === 'number'
      ? Math.round(clamp(raw.maxWidth, READER_LIMITS.maxWidth.min, READER_LIMITS.maxWidth.max))
      : DEFAULT_READER_PREFS.maxWidth;

  return { theme, fontSize, lineHeight, maxWidth };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadReaderPrefs(storage?: StorageLike | null): ReaderPrefs {
  const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
  if (!store) return { ...DEFAULT_READER_PREFS };
  try {
    const raw = store.getItem(READER_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_READER_PREFS };
    const parsed = JSON.parse(raw) as Partial<ReaderPrefs>;
    return normalizeReaderPrefs(parsed);
  } catch {
    return { ...DEFAULT_READER_PREFS };
  }
}

export function saveReaderPrefs(prefs: ReaderPrefs, storage?: StorageLike | null): ReaderPrefs {
  const normalized = normalizeReaderPrefs(prefs);
  const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
  if (store) {
    try {
      store.setItem(READER_PREFS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }
  return normalized;
}
