import { createFolioClient, type FolioClient } from '@folio/api-client';
import { getServerUrl, subscribeServerUrl } from './server-url';
import { secureTokenStore } from './token-store';

let activeClient: FolioClient = buildClient(getServerUrl());

function buildClient(baseUrl: string): FolioClient {
  return createFolioClient({
    baseUrl,
    authMode: 'bearer',
    tokenStore: secureTokenStore,
  });
}

subscribeServerUrl((nextUrl) => {
  activeClient = buildClient(nextUrl);
});

export function getClient(): FolioClient {
  return activeClient;
}

export function rebuildClient(baseUrl?: string): FolioClient {
  activeClient = buildClient(baseUrl ?? getServerUrl());
  return activeClient;
}

/**
 * Dynamic proxy over the active FolioClient instance.
 * Automatically routes all calls to the rebuilt client after server URL changes.
 */
export const client: FolioClient = new Proxy({} as FolioClient, {
  get(_target, prop) {
    const current = activeClient as unknown as Record<PropertyKey, unknown>;
    const value = current[prop];
    return typeof value === 'function' ? value.bind(activeClient) : value;
  },
});
