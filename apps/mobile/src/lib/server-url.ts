import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';

const SERVER_URL_KEY = 'folio.server.url';
const FALLBACK_API_URL = 'https://folio.aimo.plus';

function readConfigApiUrl(): string {
  const envUrl = process.env.EXPO_PUBLIC_API_URL;
  if (typeof envUrl === 'string' && envUrl.trim() !== '') {
    return envUrl.trim();
  }
  const extra = Constants.expoConfig?.extra;
  if (typeof extra === 'object' && extra !== null && 'apiUrl' in extra) {
    const candidate = (extra as Record<string, unknown>).apiUrl;
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate.trim();
    }
  }
  return FALLBACK_API_URL;
}

export function normalizeServerUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('请输入服务器地址');
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const withScheme = hasScheme ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('服务器地址格式无效，请输入有效的 http:// 或 https:// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 服务器地址');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

export function getDefaultServerUrl(): string {
  try {
    return normalizeServerUrl(readConfigApiUrl());
  } catch {
    return FALLBACK_API_URL;
  }
}

let currentUrl = getDefaultServerUrl();
const listeners = new Set<(url: string) => void>();

export function getServerUrl(): string {
  return currentUrl;
}

export function subscribeServerUrl(listener: (url: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyListeners(url: string): void {
  for (const fn of [...listeners]) {
    fn(url);
  }
}

export async function hydrateServerUrl(): Promise<string> {
  try {
    const stored = await AsyncStorage.getItem(SERVER_URL_KEY);
    if (stored) {
      const normalized = normalizeServerUrl(stored);
      if (normalized !== currentUrl) {
        currentUrl = normalized;
        notifyListeners(currentUrl);
      }
      return currentUrl;
    }
  } catch {
    // Ignore storage read failure and keep default URL.
  }
  return currentUrl;
}

export async function setServerUrl(input: string): Promise<string> {
  const normalized = normalizeServerUrl(input);
  currentUrl = normalized;
  await AsyncStorage.setItem(SERVER_URL_KEY, normalized);
  notifyListeners(normalized);
  return normalized;
}

export async function resetServerUrl(): Promise<string> {
  const def = getDefaultServerUrl();
  currentUrl = def;
  await AsyncStorage.removeItem(SERVER_URL_KEY).catch(() => undefined);
  notifyListeners(def);
  return def;
}
