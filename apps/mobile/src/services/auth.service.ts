import { resolve, Service, useObserverService } from '@rabjs/react';
import { ApiError } from '@folio/api-client';
import type { LoginInput, RegisterInput, User } from '@folio/dto';
import { client } from '../lib/api';
import {
  getServerUrl,
  hydrateServerUrl,
  resetServerUrl,
  setServerUrl,
  subscribeServerUrl,
} from '../lib/server-url';
import { loadUser, onAuthCleared, saveUser, secureTokenStore } from '../lib/token-store';

export class AuthService extends Service {
  ready = false;
  user: User | null = null;
  serverUrl: string = getServerUrl();
  oidcEnabled = false;
  registrationEnabled = false;
  oidcChecked = false;
  private started = false;
  private unsubServer: (() => void) | null = null;

  start(): void {
    if (this.started) return;
    this.started = true;
    onAuthCleared(() => {
      this.user = null;
      this.ready = true;
    });
    this.unsubServer = subscribeServerUrl((url) => {
      this.serverUrl = url;
    });
    void this.boot();
  }

  stop(): void {
    this.unsubServer?.();
    this.unsubServer = null;
  }

  async boot(): Promise<void> {
    this.serverUrl = await hydrateServerUrl();
    const stored = await loadUser();
    const token = await secureTokenStore.getAccessToken();
    this.user = token ? stored : null;
    this.ready = true;

    void this.checkOidcStatus();

    if (!token) return;
    try {
      const me = await client.me();
      await saveUser(me);
      this.user = me;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await secureTokenStore.clear();
        this.user = null;
      }
    }
  }

  async checkOidcStatus(): Promise<void> {
    const server = this.serverUrl;
    this.registrationEnabled = false;
    try {
      const status = await client.getOidcStatus();
      if (server !== this.serverUrl) return;
      this.registrationEnabled = status.registrationEnabled !== false;
      this.oidcEnabled = Boolean(status.enabled);
    } catch {
      if (server === this.serverUrl) this.oidcEnabled = false;
    } finally {
      if (server === this.serverUrl) this.oidcChecked = true;
    }
  }

  async updateServerUrl(nextUrl: string): Promise<string> {
    const normalized = await setServerUrl(nextUrl);
    this.serverUrl = normalized;
    this.oidcChecked = false;
    await this.checkOidcStatus();
    return normalized;
  }

  async resetToDefaultServerUrl(): Promise<string> {
    const def = await resetServerUrl();
    this.serverUrl = def;
    this.oidcChecked = false;
    await this.checkOidcStatus();
    return def;
  }

  async login(input: LoginInput): Promise<User> {
    const res = await client.login(input);
    await saveUser(res.user);
    this.user = res.user;
    return res.user;
  }

  async register(input: RegisterInput): Promise<User> {
    const res = await client.register(input);
    await saveUser(res.user);
    this.user = res.user;
    return res.user;
  }

  async loginWithPat(token: string): Promise<User> {
    const cleaned = token.trim();
    if (!cleaned.startsWith('flo_')) {
      throw new Error('个人访问令牌应以 flo_ 开头');
    }
    await secureTokenStore.setTokens({ accessToken: cleaned });
    try {
      const me = await client.me();
      await saveUser(me);
      this.user = me;
      return me;
    } catch (err) {
      await secureTokenStore.clear();
      throw err;
    }
  }

  async exchangeOidcCode(code: string): Promise<User> {
    const res = await client.exchangeMobileOidcCode({ code });
    await saveUser(res.user);
    this.user = res.user;
    return res.user;
  }

  async logout(): Promise<void> {
    await client.logout().catch(() => undefined);
    await secureTokenStore.clear();
    this.user = null;
  }

  refreshUser(next: User): void {
    void saveUser(next);
    this.user = next;
  }
}

export function authService(): AuthService {
  return resolve(AuthService);
}

export function useAuth(): AuthService {
  const [, service] = useObserverService(AuthService, (s) => [
    s.ready,
    s.user,
    s.serverUrl,
    s.oidcEnabled,
    s.oidcChecked,
    s.registrationEnabled,
  ]);
  return service;
}
