import { createContext, useContext } from 'react';
import { useColorScheme } from 'react-native';
import {
  readerThemes,
  themes,
  type ReaderThemeId,
  type ReaderThemeTokens,
  type ThemeTokens,
} from './palette.js';
import { useThemeChoice } from './theme.service.js';

// Reader overlays follow the selected paper even if the rest of the app is light.
export const ReadingSurface = createContext<ReaderThemeId | null>(null);

export function useTheme(): ThemeTokens {
  const systemScheme = useColorScheme();
  const choice = useThemeChoice();
  const effective = choice === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : choice;
  const paper = useContext(ReadingSurface);
  return paper ? themes[readerThemes[paper].isDark ? 'dark' : 'light'] : themes[effective];
}

export function useReaderTheme(id: ReaderThemeId): ReaderThemeTokens {
  return readerThemes[id] ?? readerThemes.paper;
}
