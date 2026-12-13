import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReaderThemeId } from '../theme/palette';

export type ReaderMode = 'scroll' | 'page';

export interface ReaderPrefs {
  theme: ReaderThemeId;
  mode: ReaderMode;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  horizontalPadding: number;
  keepAwake: boolean;
}

export const READER_PREFS_STORAGE_KEY = 'folio.reader.prefs.v1';

export const READER_PREFS_BOUNDS = {
  fontSize: { min: 15, max: 26, step: 1 },
  lineHeight: { min: 1.5, max: 2.2, step: 0.1 },
  paragraphSpacing: { min: 8, max: 28, step: 2 },
  horizontalPadding: { min: 14, max: 32, step: 2 },
} as const;

export const DEFAULT_READER_PREFS: ReaderPrefs = {
  theme: 'paper',
  mode: 'scroll',
  fontSize: 18,
  lineHeight: 1.8,
  paragraphSpacing: 14,
  horizontalPadding: 20,
  keepAwake: true,
};

function clampNumber(value: unknown, min: number, max: number, fallback: number, precision = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.max(min, Math.min(max, num));
  if (precision <= 0) return Math.round(clamped);
  const factor = 10 ** precision;
  return Math.round(clamped * factor) / factor;
}

export function normalizeReaderPrefs(input: unknown): ReaderPrefs {
  if (typeof input !== 'object' || input === null) {
    return { ...DEFAULT_READER_PREFS };
  }
  const raw = input as Record<string, unknown>;
  const theme: ReaderThemeId =
    raw.theme === 'paper' || raw.theme === 'sepia' || raw.theme === 'dark'
      ? raw.theme
      : DEFAULT_READER_PREFS.theme;
  const mode: ReaderMode =
    raw.mode === 'scroll' || raw.mode === 'page' ? raw.mode : DEFAULT_READER_PREFS.mode;
  return {
    theme,
    mode,
    fontSize: clampNumber(
      raw.fontSize,
      READER_PREFS_BOUNDS.fontSize.min,
      READER_PREFS_BOUNDS.fontSize.max,
      DEFAULT_READER_PREFS.fontSize,
      0,
    ),
    lineHeight: clampNumber(
      raw.lineHeight,
      READER_PREFS_BOUNDS.lineHeight.min,
      READER_PREFS_BOUNDS.lineHeight.max,
      DEFAULT_READER_PREFS.lineHeight,
      1,
    ),
    paragraphSpacing: clampNumber(
      raw.paragraphSpacing,
      READER_PREFS_BOUNDS.paragraphSpacing.min,
      READER_PREFS_BOUNDS.paragraphSpacing.max,
      DEFAULT_READER_PREFS.paragraphSpacing,
      0,
    ),
    horizontalPadding: clampNumber(
      raw.horizontalPadding,
      READER_PREFS_BOUNDS.horizontalPadding.min,
      READER_PREFS_BOUNDS.horizontalPadding.max,
      DEFAULT_READER_PREFS.horizontalPadding,
      0,
    ),
    keepAwake: typeof raw.keepAwake === 'boolean' ? raw.keepAwake : DEFAULT_READER_PREFS.keepAwake,
  };
}

export function mergeReaderPrefs(base: ReaderPrefs, patch: Partial<ReaderPrefs>): ReaderPrefs {
  return normalizeReaderPrefs({ ...base, ...patch });
}

export async function loadReaderPrefs(): Promise<ReaderPrefs> {
  try {
    const raw = await AsyncStorage.getItem(READER_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_READER_PREFS };
    return normalizeReaderPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_READER_PREFS };
  }
}

export async function saveReaderPrefs(prefs: ReaderPrefs): Promise<ReaderPrefs> {
  const normalized = normalizeReaderPrefs(prefs);
  await AsyncStorage.setItem(READER_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}
