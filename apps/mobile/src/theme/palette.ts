/**
 * Central color & design token palette for Folio Mobile.
 * All raw hex / rgba color literals MUST live exclusively in this file.
 */

export type ThemeScheme = 'light' | 'dark';
export type ReaderThemeId = 'paper' | 'sepia' | 'dark';

export interface ThemeTokens {
  scheme: ThemeScheme;
  bgCanvas: string;
  bgCard: string;
  bgSubtle: string;
  bgHover: string;
  overlay: string;

  fgPrimary: string;
  fgSecondary: string;
  fgTertiary: string;
  fgOnAccent: string;

  accent: string;
  accentHover: string;
  accentSoft: string;
  accentBorder: string;

  border: string;
  borderStrong: string;

  danger: string;
  dangerSoft: string;
  dangerBorder: string;

  success: string;
  successSoft: string;
  successBorder: string;

  warning: string;
  warningSoft: string;
  warningBorder: string;

  shadowColor: string;
  readerThemes: Record<ReaderThemeId, ReaderThemeTokens>;

  space: {
    1: number;
    2: number;
    3: number;
    4: number;
    5: number;
    6: number;
    8: number;
    12: number;
  };
  radius: {
    sm: number;
    md: number;
    lg: number;
    xl: number;
    pill: number;
  };
  type: {
    caption: { fontSize: number; lineHeight: number };
    meta: { fontSize: number; lineHeight: number };
    body: { fontSize: number; lineHeight: number };
    title: { fontSize: number; lineHeight: number };
    heading: { fontSize: number; lineHeight: number };
  };
  z: {
    sheet: number;
    toast: number;
  };
  motion: {
    inMs: number;
    outMs: number;
  };
}

export interface ReaderThemeTokens {
  id: ReaderThemeId;
  label: string;
  isDark: boolean;
  outerBg: string;
  sheetBg: string;
  barBg: string;
  text: string;
  muted: string;
  border: string;
  surface: string;
  markBg: string;
  markText: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  success: string;
}

export interface CoverPalette {
  ornament?: string;
  bg: string;
  spine: string;
  fg: string;
  muted: string;
  border: string;
}

const SHARED_METRICS = {
  space: {
    1: 4,
    2: 8,
    3: 12,
    4: 16,
    5: 20,
    6: 24,
    8: 32,
    12: 48,
  },
  radius: {
    sm: 6,
    md: 10,
    lg: 16,
    xl: 24,
    pill: 999,
  },
  type: {
    caption: { fontSize: 12, lineHeight: 17 },
    meta: { fontSize: 13, lineHeight: 18 },
    body: { fontSize: 15, lineHeight: 22 },
    title: { fontSize: 18, lineHeight: 25 },
    heading: { fontSize: 25, lineHeight: 34 },
  },
  z: {
    sheet: 40,
    toast: 60,
  },
  motion: {
    inMs: 180,
    outMs: 150,
  },
} as const;

export const readerThemes: Record<ReaderThemeId, ReaderThemeTokens> = {
  paper: {
    id: 'paper',
    label: '纸白',
    isDark: false,
    outerBg: '#f7f7f2',
    sheetBg: '#ffffff',
    barBg: 'rgba(247, 247, 242, 0.94)',
    text: '#203630',
    muted: '#586c65',
    border: '#dce4dd',
    surface: '#eff3ed',
    markBg: '#f9e2b3',
    markText: '#203630',
    accent: '#196550',
    accentSoft: '#e3efe8',
    onAccent: '#ffffff',
    success: '#2f6b48',
  },
  sepia: {
    id: 'sepia',
    label: '暖纸',
    isDark: false,
    outerBg: '#ece2cc',
    sheetBg: '#f4ecd8',
    barBg: 'rgba(244, 236, 216, 0.94)',
    text: '#382c1e',
    muted: '#76644f',
    border: '#ddd0b5',
    surface: '#e8dcc2',
    markBg: '#e7c47a',
    markText: '#2a1f12',
    accent: '#196550',
    accentSoft: '#e5d4b6',
    onAccent: '#ffffff',
    success: '#2f6b48',
  },
  dark: {
    id: 'dark',
    label: '夜读',
    isDark: true,
    outerBg: '#14201f',
    sheetBg: '#1c2a28',
    barBg: 'rgba(28, 42, 40, 0.94)',
    text: '#d8e2db',
    muted: '#a6bab0',
    border: '#354b45',
    surface: '#283e39',
    markBg: '#714b16',
    markText: '#fef3c7',
    accent: '#8acdb1',
    accentSoft: '#234037',
    onAccent: '#14201f',
    success: '#86c99f',
  },
};

export const themes: Record<ThemeScheme, ThemeTokens> = {
  light: {
    scheme: 'light',
    bgCanvas: '#f7f7f2',
    bgCard: '#ffffff',
    bgSubtle: '#eff3ed',
    bgHover: '#e5ece6',
    overlay: 'rgba(32, 54, 48, 0.42)',

    fgPrimary: '#203630',
    fgSecondary: '#586c65',
    fgTertiary: '#677970',
    fgOnAccent: '#ffffff',

    accent: '#196550',
    accentHover: '#104b3c',
    accentSoft: '#e3efe8',
    accentBorder: '#bcdbcc',

    border: '#dce4dd',
    borderStrong: '#bfcdc4',

    danger: '#b4362c',
    dangerSoft: '#fdf0ee',
    dangerBorder: '#efc7c2',

    success: '#2f6b48',
    successSoft: '#eef7f1',
    successBorder: '#c5e2d0',

    warning: '#a45d31',
    warningSoft: '#fcf5e7',
    warningBorder: '#ebd4a7',

    shadowColor: '#203630',
    readerThemes,
    ...SHARED_METRICS,
  },
  dark: {
    scheme: 'dark',
    bgCanvas: '#14201f',
    bgCard: '#1c2a28',
    bgSubtle: '#283e39',
    bgHover: '#354b45',
    overlay: 'rgba(0, 0, 0, 0.65)',

    fgPrimary: '#e0ebe5',
    fgSecondary: '#adc2b7',
    fgTertiary: '#92a59d',
    fgOnAccent: '#14201f',

    accent: '#8acdb1',
    accentHover: '#a2d7c1',
    accentSoft: '#234037',
    accentBorder: '#426958',

    border: '#354b45',
    borderStrong: '#50635e',

    danger: '#ff9890',
    dangerSoft: '#311a18',
    dangerBorder: '#5c2b27',

    success: '#86c99f',
    successSoft: '#162b1f',
    successBorder: '#274d37',

    warning: '#f1ba83',
    warningSoft: '#2d2314',
    warningBorder: '#57411f',

    shadowColor: '#000000',
    readerThemes,
    ...SHARED_METRICS,
  },
};

const ORNAMENTS = [
  'M0 33 Q20 41 40 29 T75 24 T105 12 M0 35 Q20 43 40 31 T75 26 T105 14 M0 37 Q20 45 40 33 T75 28 T105 16 M0 39 Q20 47 40 35 T75 30 T105 18 M0 41 Q20 49 40 37 T75 32 T105 20 M0 43 Q20 51 40 39 T75 34 T105 22 M0 45 Q20 53 40 41 T75 36 T105 24 M0 47 Q20 55 40 43 T75 38 T105 26 M62 16a7 7 0 1 1 .1 0',
  'M14 23L28 14L39 30L61 27L75 11L91 15 M6 37Q35 16 73 38 M33 45A25 25 0 1 1 81 46 M36 45A22 22 0 1 1 78 46 M54 9L55 16L61 17L55 18L54 25L53 18L47 17L53 16Z M71 11h8M75 7v8 M12 23h5M14 21v5',
  'M4 39 Q25 11 34 30 T66 28 T105 19 M4 41 Q25 13 34 32 T66 30 T105 21 M4 43 Q25 15 34 34 T66 32 T105 23 M4 45 Q25 17 34 36 T66 34 T105 25 M4 47 Q25 19 34 38 T66 36 T105 27 M4 49 Q25 21 34 40 T66 38 T105 29 M4 51 Q25 23 34 42 T66 40 T105 31 M4 53 Q25 25 34 44 T66 42 T105 33 M34 27L51 7L64 25 M48 10L53 19L56 16',
  'M16 49Q48 32 93 4 M25 44Q27 19 43 10Q42 31 25 44 M38 36Q62 32 74 38Q57 46 38 36M49 30Q46 12 64 1Q60 20 49 30 M63 23Q78 12 94 19Q76 28 63 23 M42 35Q62 21 70 2',
  'M44 28a6 6 0 1 0 12 0a6 6 0 1 0 -12 0 M42 28a8 8 0 1 0 16 0a8 8 0 1 0 -16 0 M33 28a17 17 0 1 0 34 0a17 17 0 1 0 -34 0 M31 28a19 19 0 1 0 38 0a19 19 0 1 0 -38 0 M26 28a24 24 0 1 0 48 0a24 24 0 1 0 -48 0 M18 28H82 M50 1V51M34 12L66 44M34 44L66 12',
];

export const COVER_PALETTES: readonly CoverPalette[] = [
  { bg: '#235748', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#914c38', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#253c56', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#795528', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#554365', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#42553e', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#863f4e', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#31606b', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#77594d', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#415169', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#495847', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#6c3949', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#4e505f', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
];

export function bookCoverPalette(title: string): CoverPalette {
  let hash = 0;
  const text = title || 'Folio';
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % COVER_PALETTES.length;
  return { ...COVER_PALETTES[index]!, ornament: ORNAMENTS[Math.abs(hash) % ORNAMENTS.length] };
}
