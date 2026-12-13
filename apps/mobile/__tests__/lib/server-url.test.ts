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

vi.mock('expo-constants', () => ({
  default: {
    expoConfig: {
      extra: { apiUrl: 'https://folio.aimo.plus' },
    },
  },
}));

import {
  getDefaultServerUrl,
  getServerUrl,
  hydrateServerUrl,
  normalizeServerUrl,
  resetServerUrl,
  setServerUrl,
  subscribeServerUrl,
} from '../../src/lib/server-url';

describe('server-url', () => {
  beforeEach(async () => {
    storage.clear();
    await resetServerUrl();
  });

  it('normalizes urls and adds https scheme when omitted', () => {
    expect(normalizeServerUrl('https://folio.aimo.plus/')).toBe('https://folio.aimo.plus');
    expect(normalizeServerUrl('http://192.168.1.10:3026///')).toBe('http://192.168.1.10:3026');
    expect(normalizeServerUrl('folio.example.com')).toBe('https://folio.example.com');
    expect(() => normalizeServerUrl('   ')).toThrow();
    expect(() => normalizeServerUrl('ftp://folio.example.com')).toThrow();
  });

  it('persists, notifies listeners, hydrates, and resets', async () => {
    expect(getDefaultServerUrl()).toBe('https://folio.aimo.plus');

    const seen: string[] = [];
    const off = subscribeServerUrl((url) => seen.push(url));

    await setServerUrl('http://10.0.0.5:3026/');
    expect(getServerUrl()).toBe('http://10.0.0.5:3026');
    expect(seen).toEqual(['http://10.0.0.5:3026']);

    off();
    await resetServerUrl();
    expect(getServerUrl()).toBe('https://folio.aimo.plus');

    storage.set('folio.server.url', 'https://books.example.com/');
    expect(await hydrateServerUrl()).toBe('https://books.example.com');
    expect(getServerUrl()).toBe('https://books.example.com');
  });
});
