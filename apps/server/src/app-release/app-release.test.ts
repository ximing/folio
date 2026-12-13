import {
  androidReleaseFromGitHubRelease,
  androidVersionFromTag,
  pickGitHubApkAsset,
} from '@folio/dto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config.js';
import { registerAppReleaseRoutes } from './app-release.routes.js';
import {
  githubReleasesRepo,
  resetAndroidReleaseCache,
  resolveAndroidRelease,
  setGitHubReleaseFetchForTest,
} from './app-release.service.js';

const SAMPLE_SHA256 = 'A'.repeat(64);

function makeGitHubRelease(overrides: Record<string, unknown> = {}) {
  return {
    tag_name: 'mobile-v0.1.0',
    draft: false,
    prerelease: false,
    body: `Folio Android 0.1.0\n\nSHA256: ${SAMPLE_SHA256}`,
    assets: [
      {
        name: 'checksums.txt',
        browser_download_url: 'https://github.com/ximing/folio/releases/download/mobile-v0.1.0/checksums.txt',
        size: 128,
      },
      {
        name: 'other.apk',
        browser_download_url: 'https://github.com/ximing/folio/releases/download/mobile-v0.1.0/other.apk',
        size: 1000,
      },
      {
        name: 'app-release.apk',
        browser_download_url: 'https://github.com/ximing/folio/releases/download/mobile-v0.1.0/app-release.apk',
        size: 2000,
      },
      {
        name: 'folio-release.apk',
        browser_download_url: 'https://github.com/ximing/folio/releases/download/mobile-v0.1.0/folio-release.apk',
        size: 3000,
      },
    ],
    ...overrides,
  };
}

describe('app-release dto helpers', () => {
  it('parses vX.Y.Z, X.Y.Z, and mobile-vX.Y.Z tags', () => {
    expect(androidVersionFromTag('v1.2.3')).toEqual({ versionName: '1.2.3', versionCode: 10203 });
    expect(androidVersionFromTag('1.2.3')).toEqual({ versionName: '1.2.3', versionCode: 10203 });
    expect(androidVersionFromTag('mobile-v0.1.0')).toEqual({
      versionName: '0.1.0',
      versionCode: 100,
    });
    expect(androidVersionFromTag('v0.0.0')).toBeNull();
    expect(androidVersionFromTag('v1.100.0')).toBeNull();
    expect(androidVersionFromTag('release-1.0.0')).toBeNull();
  });

  it('picks folio-release.apk first, then app-release.apk, then first .apk', () => {
    expect(pickGitHubApkAsset(makeGitHubRelease().assets)?.name).toBe('folio-release.apk');
    expect(
      pickGitHubApkAsset([
        { name: 'first.apk', browser_download_url: 'https://example.com/first.apk', size: 100 },
        {
          name: 'app-release.apk',
          browser_download_url: 'https://example.com/app-release.apk',
          size: 200,
        },
      ])?.name,
    ).toBe('app-release.apk');
    expect(
      pickGitHubApkAsset([
        { name: 'notes.txt', browser_download_url: 'https://example.com/notes.txt', size: 10 },
        { name: 'custom.apk', browser_download_url: 'https://example.com/custom.apk', size: 300 },
      ])?.name,
    ).toBe('custom.apk');
    expect(pickGitHubApkAsset([{ name: 'notes.txt', browser_download_url: 'https://x/a' }])).toBeNull();
  });

  it('extracts lowercase sha256 from release body and skips draft/prerelease', () => {
    const parsed = androidReleaseFromGitHubRelease(makeGitHubRelease());
    expect(parsed).toEqual({
      versionName: '0.1.0',
      versionCode: 100,
      apkUrl: 'https://github.com/ximing/folio/releases/download/mobile-v0.1.0/folio-release.apk',
      sha256: SAMPLE_SHA256.toLowerCase(),
      sizeBytes: 3000,
      releaseNotes: `Folio Android 0.1.0\n\nSHA256: ${SAMPLE_SHA256}`,
    });

    const lowerBody = androidReleaseFromGitHubRelease(
      makeGitHubRelease({ body: `sha256: ${'b'.repeat(64)}` }),
    );
    expect(lowerBody?.sha256).toBe('b'.repeat(64));

    const noSha = androidReleaseFromGitHubRelease(makeGitHubRelease({ body: 'Just notes' }));
    expect(noSha?.sha256).toBeUndefined();

    expect(androidReleaseFromGitHubRelease(makeGitHubRelease({ draft: true }))).toBeNull();
    expect(androidReleaseFromGitHubRelease(makeGitHubRelease({ prerelease: true }))).toBeNull();
  });
});

describe('app-release service & route', () => {
  afterEach(() => {
    vi.useRealTimers();
    setGitHubReleaseFetchForTest(undefined);
    resetAndroidReleaseCache();
  });

  it('defaults to ximing/folio outside test and returns null in test without GITHUB_RELEASES_REPO', async () => {
    expect(githubReleasesRepo({ NODE_ENV: 'production' })).toBe('ximing/folio');
    expect(githubReleasesRepo({ NODE_ENV: 'test' })).toBeUndefined();
    expect(
      githubReleasesRepo({ NODE_ENV: 'test', GITHUB_RELEASES_REPO: 'custom/folio' }),
    ).toBe('custom/folio');

    const res = await resolveAndroidRelease({
      NODE_ENV: 'test',
      GITHUB_RELEASES_REPO: undefined,
      GITHUB_RELEASES_TOKEN: undefined,
      ANDROID_RELEASE_MIN_VERSION_CODE: undefined,
    });
    expect(res).toBeNull();
  });

  it('applies minVersionCode when <= versionCode, ignores when higher, and caches for 60s', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));

    const fetcher = vi.fn(async (url: string, headers: Record<string, string>) => {
      expect(headers.Authorization).toBe('Bearer gh-token');
      if (url.endsWith('/releases/latest')) {
        return { status: 200, body: makeGitHubRelease() };
      }
      return { status: 200, body: [] };
    });
    setGitHubReleaseFetchForTest(fetcher);

    const env = {
      NODE_ENV: 'production' as const,
      GITHUB_RELEASES_REPO: 'ximing/folio',
      GITHUB_RELEASES_TOKEN: 'gh-token',
      ANDROID_RELEASE_MIN_VERSION_CODE: 50,
    };

    const first = await resolveAndroidRelease(env);
    expect(first?.versionCode).toBe(100);
    expect(first?.minVersionCode).toBe(50);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Cached within 60s
    vi.advanceTimersByTime(30_000);
    const second = await resolveAndroidRelease(env);
    expect(second).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Cache expires after 60s
    vi.advanceTimersByTime(31_000);
    const third = await resolveAndroidRelease(env);
    expect(third).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // minVersionCode > versionCode is ignored
    const higherMin = await resolveAndroidRelease({
      ...env,
      ANDROID_RELEASE_MIN_VERSION_CODE: 999,
    });
    expect(higherMin?.minVersionCode).toBeUndefined();
  });

  it('falls back to /releases?per_page=10 when /releases/latest has no APK and serves GET /api/app/android', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/releases/latest')) {
        return {
          status: 200,
          body: { tag_name: 'v0.2.0', draft: false, prerelease: false, assets: [] },
        };
      }
      return {
        status: 200,
        body: [
          { tag_name: 'v0.2.0', draft: false, prerelease: false, assets: [] },
          makeGitHubRelease({ tag_name: 'mobile-v0.1.2' }),
        ],
      };
    });
    setGitHubReleaseFetchForTest(fetcher);

    const prevRepo = config.GITHUB_RELEASES_REPO;
    const prevMin = config.ANDROID_RELEASE_MIN_VERSION_CODE;
    config.GITHUB_RELEASES_REPO = 'ximing/folio';
    config.ANDROID_RELEASE_MIN_VERSION_CODE = 100;

    const app = Fastify();
    registerAppReleaseRoutes(app);
    await app.ready();

    try {
      const res = await app.inject({ method: 'GET', url: '/api/app/android' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        android: {
          versionName: '0.1.2',
          versionCode: 102,
          apkUrl:
            'https://github.com/ximing/folio/releases/download/mobile-v0.1.0/folio-release.apk',
          sha256: SAMPLE_SHA256.toLowerCase(),
          sizeBytes: 3000,
          releaseNotes: `Folio Android 0.1.0\n\nSHA256: ${SAMPLE_SHA256}`,
          minVersionCode: 100,
        },
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      config.GITHUB_RELEASES_REPO = prevRepo;
      config.ANDROID_RELEASE_MIN_VERSION_CODE = prevMin;
      await app.close();
    }
  });
});
