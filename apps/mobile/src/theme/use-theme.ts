import { useColorScheme } from 'react-native';
import {
  readerThemes,
  themes,
  type ReaderThemeId,
  type ReaderThemeTokens,
  type ThemeTokens,
} from './palette';
import { useThemeChoice } from './theme.service';

export function useTheme(): ThemeTokens {
  const systemScheme = useColorScheme();
  const choice = useThemeChoice();
  const effective = choice === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : choice;
  return themes[effective];
}

export function useReaderTheme(id: ReaderThemeId): ReaderThemeTokens {
  return readerThemes[id] ?? readerThemes.paper;
}
