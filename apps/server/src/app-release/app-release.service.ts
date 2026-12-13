import { androidReleaseFromGitHubRelease, type AndroidRelease } from '@folio/dto';
import { config, type Config } from '../config.js';

const CACHE_MS = 60_000;
const GITHUB_API = 'https://api.github.com';
const DEFAULT_REPO = 'ximing/folio';

export type GitHubFetchJson = (
  url: string,
  headers: Record<string, string>,
) => Promise<{ status: number; body: unknown }>;

type ReleaseEnv = Pick<
  Config,
  'NODE_ENV' | 'GITHUB_RELEASES_REPO' | 'GITHUB_RELEASES_TOKEN' | 'ANDROID_RELEASE_MIN_VERSION_CODE'
>;

async function defaultFetch(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  if (text === '') return { status: res.status, body: null };
  try {
    return { status: res.status, body: JSON.parse(text) as unknown };
  } catch {
    return { status: res.status, body: null };
  }
}

let fetchJson: GitHubFetchJson = defaultFetch;
let cache: {
  repo: string;
  minVersionCode: number | undefined;
  at: number;
  value: AndroidRelease | null;
} | null = null;

export function setGitHubReleaseFetchForTest(fn: GitHubFetchJson | undefined): void {
  fetchJson = fn ?? defaultFetch;
  cache = null;
}

export function resetAndroidReleaseCache(): void {
  cache = null;
}

export function githubReleasesRepo(env: {
  NODE_ENV: Config['NODE_ENV'];
  GITHUB_RELEASES_REPO?: string | undefined;
}): string | undefined {
  if (env.GITHUB_RELEASES_REPO) return env.GITHUB_RELEASES_REPO;
  if (env.NODE_ENV === 'test') return undefined;
  return DEFAULT_REPO;
}

function githubHeaders(token: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'folio-server',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function withMinVersion(
  release: AndroidRelease,
  minVersionCode: number | undefined,
): AndroidRelease {
  if (minVersionCode === undefined || minVersionCode > release.versionCode) return release;
  return { ...release, minVersionCode };
}

export async function fetchAndroidReleaseFromGitHub(input: {
  repo: string;
  token?: string | undefined;
  minVersionCode?: number | undefined;
}): Promise<AndroidRelease | null> {
  const headers = githubHeaders(input.token);
  const latestUrl = `${GITHUB_API}/repos/${input.repo}/releases/latest`;
  const latest = await fetchJson(latestUrl, headers);
  let release = latest.status === 200 ? androidReleaseFromGitHubRelease(latest.body) : null;
  if (!release) {
    const list = await fetchJson(`${GITHUB_API}/repos/${input.repo}/releases?per_page=10`, headers);
    if (list.status === 200 && Array.isArray(list.body)) {
      for (const item of list.body) {
        release = androidReleaseFromGitHubRelease(item);
        if (release) break;
      }
    }
  }
  if (!release) return null;
  return withMinVersion(release, input.minVersionCode);
}

export async function resolveAndroidRelease(
  env: ReleaseEnv = config,
): Promise<AndroidRelease | null> {
  const repo = githubReleasesRepo(env);
  if (!repo) return null;
  const now = Date.now();
  if (
    cache &&
    cache.repo === repo &&
    cache.minVersionCode === env.ANDROID_RELEASE_MIN_VERSION_CODE &&
    now - cache.at < CACHE_MS
  ) {
    return cache.value;
  }
  try {
    const value = await fetchAndroidReleaseFromGitHub({
      repo,
      token: env.GITHUB_RELEASES_TOKEN,
      minVersionCode: env.ANDROID_RELEASE_MIN_VERSION_CODE,
    });
    cache = {
      repo,
      minVersionCode: env.ANDROID_RELEASE_MIN_VERSION_CODE,
      at: now,
      value,
    };
    return value;
  } catch {
    if (
      cache &&
      cache.repo === repo &&
      cache.minVersionCode === env.ANDROID_RELEASE_MIN_VERSION_CODE
    ) {
      return cache.value;
    }
    return null;
  }
}
