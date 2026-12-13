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
    lg: 14,
    xl: 20,
    pill: 999,
  },
  type: {
    caption: { fontSize: 11, lineHeight: 15 },
    meta: { fontSize: 13, lineHeight: 18 },
    body: { fontSize: 15, lineHeight: 22 },
    title: { fontSize: 18, lineHeight: 25 },
    heading: { fontSize: 22, lineHeight: 30 },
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
    outerBg: '#faf8f5',
    sheetBg: '#ffffff',
    barBg: 'rgba(250, 248, 245, 0.94)',
    text: '#1c1917',
    muted: '#6b655e',
    border: '#e7e2da',
    surface: '#f3efe8',
    markBg: '#f9e2b3',
    markText: '#1c1917',
    accent: '#9a4e26',
    accentSoft: '#f6ebe3',
    onAccent: '#ffffff',
    success: '#2f6b48',
  },
  sepia: {
    id: 'sepia',
    label: '羊皮纸',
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
    accent: '#9a4e26',
    accentSoft: '#e5d4b6',
    onAccent: '#ffffff',
    success: '#2f6b48',
  },
  dark: {
    id: 'dark',
    label: '夜读',
    isDark: true,
    outerBg: '#111113',
    sheetBg: '#18181b',
    barBg: 'rgba(24, 24, 27, 0.94)',
    text: '#dad5cc',
    muted: '#938d84',
    border: '#2b2b30',
    surface: '#222227',
    markBg: '#714b16',
    markText: '#fef3c7',
    accent: '#cc7844',
    accentSoft: '#2e2119',
    onAccent: '#ffffff',
    success: '#55a676',
  },
};

export const themes: Record<ThemeScheme, ThemeTokens> = {
  light: {
    scheme: 'light',
    bgCanvas: '#faf8f5',
    bgCard: '#ffffff',
    bgSubtle: '#f3efe8',
    bgHover: '#efeae1',
    overlay: 'rgba(28, 25, 23, 0.42)',

    fgPrimary: '#1c1917',
    fgSecondary: '#6b655e',
    fgTertiary: '#968f86',
    fgOnAccent: '#ffffff',

    accent: '#9a4e26',
    accentHover: '#7f3f1d',
    accentSoft: '#f6ebe3',
    accentBorder: '#e4c6b2',

    border: '#e7e2da',
    borderStrong: '#d5cec2',

    danger: '#b4362c',
    dangerSoft: '#fdf0ee',
    dangerBorder: '#efc7c2',

    success: '#2f6b48',
    successSoft: '#eef7f1',
    successBorder: '#c5e2d0',

    warning: '#9a6418',
    warningSoft: '#fcf5e7',
    warningBorder: '#ebd4a7',

    shadowColor: '#1c1917',
    readerThemes,
    ...SHARED_METRICS,
  },
  dark: {
    scheme: 'dark',
    bgCanvas: '#111113',
    bgCard: '#18181b',
    bgSubtle: '#222227',
    bgHover: '#2b2b30',
    overlay: 'rgba(0, 0, 0, 0.65)',

    fgPrimary: '#e6e1d8',
    fgSecondary: '#9f988f',
    fgTertiary: '#736d65',
    fgOnAccent: '#ffffff',

    accent: '#cc7844',
    accentHover: '#b86431',
    accentSoft: '#2e2119',
    accentBorder: '#573927',

    border: '#2b2b30',
    borderStrong: '#3b3b42',

    danger: '#e0635a',
    dangerSoft: '#311a18',
    dangerBorder: '#5c2b27',

    success: '#55a676',
    successSoft: '#162b1f',
    successBorder: '#274d37',

    warning: '#d69a3f',
    warningSoft: '#2d2314',
    warningBorder: '#57411f',

    shadowColor: '#000000',
    readerThemes,
    ...SHARED_METRICS,
  },
};

export const COVER_PALETTES: readonly CoverPalette[] = [
  { bg: '#2f3e3b', spine: '#222e2b', fg: '#f4efe6', muted: '#b9c6c1', border: '#465853' },
  { bg: '#4a3029', spine: '#37211c', fg: '#f8f1e7', muted: '#d7bcb3', border: '#65443b' },
  { bg: '#2e3848', spine: '#202835', fg: '#f2f4f8', muted: '#b5c0d1', border: '#445066' },
  { bg: '#4f4331', spine: '#3b3123', fg: '#f8f3e8', muted: '#d4c6b0', border: '#6a5b44' },
  { bg: '#3e3345', spine: '#2d2433', fg: '#f4eff7', muted: '#c6b9cf', border: '#55475e' },
  { bg: '#394737', spine: '#293427', fg: '#f3f5ef', muted: '#bdcab8', border: '#4f614c' },
  { bg: '#5d3a2c', spine: '#45291e', fg: '#faf3ea', muted: '#dfc3b6', border: '#7a4e3d' },
];

export function bookCoverPalette(title: string): CoverPalette {
  let hash = 0;
  const text = title || 'Folio';
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % COVER_PALETTES.length;
  return COVER_PALETTES[index]!;
}
