import AsyncStorage from '@react-native-async-storage/async-storage';
import { Appearance } from 'react-native';
import { resolve, Service, useObserverService } from '@rabjs/react';

export type ThemeChoice = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'folio.theme.choice';

function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark';
}

function applyAppearance(choice: ThemeChoice): void {
  try {
    if (typeof Appearance.setColorScheme === 'function') {
      Appearance.setColorScheme(choice === 'system' ? null : choice);
    }
  } catch {
    // Ignore environments where Appearance.setColorScheme is unavailable.
  }
}

export class ThemeService extends Service {
  choice: ThemeChoice = 'system';
  private started = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.hydrate();
  }

  async hydrate(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (isThemeChoice(raw)) {
        this.choice = raw;
        applyAppearance(raw);
      }
    } catch {
      // Fall back to system theme on storage error.
    }
  }

  setChoice(next: ThemeChoice): void {
    this.choice = next;
    applyAppearance(next);
    void AsyncStorage.setItem(STORAGE_KEY, next).catch(() => undefined);
  }
}

export function themeService(): ThemeService {
  return resolve(ThemeService);
}

export function useThemeChoice(): ThemeChoice {
  const [choice] = useObserverService(ThemeService, (s) => s.choice);
  return choice;
}
