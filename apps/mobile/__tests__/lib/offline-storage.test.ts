import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  listChapters: vi.fn(),
  getAuthHeaders: vi.fn(),
  getBookDownloadUrl: vi.fn(),
}));

vi.mock('../../src/lib/api', () => ({
  getClient: () => apiMocks,
}));

import {
  clearAllOfflineCache,
  decodeChapterSlice,
  downloadOfflineBook,
  getBookOfflinePaths,
  getOfflineBookMeta,
  getOfflineCacheStats,
  listOfflineBooks,
  readOfflineChapterDetail,
  readOfflineChapters,
  removeOfflineBook,
  setOfflineFsAdapter,
  type OfflineFsAdapter,
} from '../../src/lib/offline-storage';

function createMemoryFs(downloadedPayload: Map<string, Uint8Array>): OfflineFsAdapter {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(['file:///docs']);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8');

  const norm = (uri: string) => uri.replace(/\/+$/, '');

  return {
    getBaseDir: () => 'file:///docs',
    async ensureDir(dirUri: string) {
      const target = norm(dirUri);
      const parts = target.replace('file:///', '').split('/');
      let acc = 'file://';
      for (const p of parts) {
        acc = `${acc}/${p}`;
        dirs.add(acc);
      }
    },
    async listDir(dirUri: string) {
      const prefix = `${norm(dirUri)}/`;
      const children = new Set<string>();
      for (const d of dirs) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          const first = rest.split('/')[0];
          if (first) children.add(first);
        }
      }
      for (const f of files.keys()) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length);
          const first = rest.split('/')[0];
          if (first) children.add(first);
        }
      }
      return [...children];
    },
    async exists(uri: string) {
      const n = norm(uri);
      return files.has(n) || dirs.has(n);
    },
    async readText(uri: string) {
      const bytes = files.get(norm(uri));
      if (!bytes) throw new Error(`ENOENT: ${uri}`);
      return decoder.decode(bytes);
    },
    async readBytes(uri: string) {
      const bytes = files.get(norm(uri));
      if (!bytes) throw new Error(`ENOENT: ${uri}`);
      return bytes;
    },
    async writeText(uri: string, content: string) {
      files.set(norm(uri), encoder.encode(content));
    },
    async downloadFile(url: string, destUri: string) {
      const bytes = downloadedPayload.get(url) ?? new Uint8Array();
      files.set(norm(destUri), bytes);
      return { sizeBytes: bytes.byteLength };
    },
    async getFileSize(uri: string) {
      return files.get(norm(uri))?.byteLength ?? 0;
    },
    async deletePath(uri: string) {
      const target = norm(uri);
      files.delete(target);
      dirs.delete(target);
      const prefix = `${target}/`;
      for (const key of [...files.keys()]) {
        if (key.startsWith(prefix)) files.delete(key);
      }
      for (const key of [...dirs]) {
        if (key.startsWith(prefix)) dirs.delete(key);
      }
    },
  };
}

describe('offline-storage', () => {
  const encoder = new TextEncoder();
  let payloads: Map<string, Uint8Array>;

  beforeEach(() => {
    payloads = new Map();
    setOfflineFsAdapter(createMemoryFs(payloads));
    apiMocks.listChapters.mockReset();
    apiMocks.getAuthHeaders.mockReset();
    apiMocks.getBookDownloadUrl.mockReset();
  });

  afterEach(() => {
    setOfflineFsAdapter(null);
  });

  it('builds deterministic book paths', () => {
    const paths = getBookOfflinePaths('file:///docs/', 'book-123');
    expect(paths.bookDir).toBe('file:///docs/folio-offline/book-123');
    expect(paths.metaPath).toBe('file:///docs/folio-offline/book-123/meta.json');
    expect(paths.chaptersPath).toBe('file:///docs/folio-offline/book-123/chapters.json');
    expect(paths.txtPath).toBe('file:///docs/folio-offline/book-123/book.txt');
  });

  it('decodes multi-byte UTF-8 chapter slices accurately', () => {
    const ch1 = '第一章 启程\n春风吹过山谷。';
    const ch2 = '第二章 逢故人\n酒旗在暮色中轻晃。';
    const fullBytes = encoder.encode(`${ch1}\n${ch2}`);
    const ch1Bytes = encoder.encode(ch1);
    const ch2Bytes = encoder.encode(ch2);

    expect(
      decodeChapterSlice(fullBytes, { byteOffset: 0, byteLength: ch1Bytes.byteLength }),
    ).toBe(ch1);
    expect(
      decodeChapterSlice(fullBytes, {
        byteOffset: ch1Bytes.byteLength + 1,
        byteLength: ch2Bytes.byteLength,
      }),
    ).toBe(ch2);
  });

  it('downloads, reads chapters/content, computes stats, removes, and clears all', async () => {
    const ch1 = '第一章\n山雨欲来。';
    const ch2 = '第二章\n风满楼。';
    const b1 = encoder.encode(ch1);
    const b2 = encoder.encode(ch2);
    const combined = encoder.encode(`${ch1}\n${ch2}`);

    const url = 'https://folio.aimo.plus/api/books/book-a/download';
    payloads.set(url, combined);
    apiMocks.getBookDownloadUrl.mockReturnValue(url);
    apiMocks.getAuthHeaders.mockResolvedValue({ Authorization: 'Bearer tok' });
    apiMocks.listChapters.mockResolvedValue({
      bookId: 'book-a',
      total: 2,
      chapters: [
        { index: 0, title: '第一章', wordCount: 7, byteOffset: 0, byteLength: b1.byteLength },
        {
          index: 1,
          title: '第二章',
          wordCount: 6,
          byteOffset: b1.byteLength + 1,
          byteLength: b2.byteLength,
        },
      ],
    });

    const stages: string[] = [];
    const meta = await downloadOfflineBook({
      bookId: 'book-a',
      title: '测试书目',
      onProgress: (stage) => stages.push(stage),
    });

    expect(stages).toEqual(['chapters', 'downloading', 'saving']);
    expect(meta.bookId).toBe('book-a');
    expect(meta.chapterCount).toBe(2);
    expect(meta.fileSizeBytes).toBeGreaterThan(combined.byteLength);

    expect(await getOfflineBookMeta('book-a')).toEqual(meta);
    expect(await getOfflineBookMeta('missing')).toBeNull();

    const toc = await readOfflineChapters('book-a');
    expect(toc?.total).toBe(2);

    const detail0 = await readOfflineChapterDetail('book-a', 0);
    expect(detail0?.content).toBe(ch1);
    expect(detail0?.prevIndex).toBeNull();
    expect(detail0?.nextIndex).toBe(1);

    const detail1 = await readOfflineChapterDetail('book-a', 1);
    expect(detail1?.content).toBe(ch2);
    expect(detail1?.prevIndex).toBe(0);
    expect(detail1?.nextIndex).toBeNull();

    const stats = await getOfflineCacheStats();
    expect(stats.bookCount).toBe(1);
    expect(stats.totalBytes).toBe(meta.fileSizeBytes);
    expect((await listOfflineBooks()).length).toBe(1);

    await removeOfflineBook('book-a');
    expect(await getOfflineBookMeta('book-a')).toBeNull();
    expect((await getOfflineCacheStats()).bookCount).toBe(0);

    await downloadOfflineBook({ bookId: 'book-a', title: '测试书目' });
    expect((await getOfflineCacheStats()).bookCount).toBe(1);
    await clearAllOfflineCache();
    expect((await getOfflineCacheStats()).bookCount).toBe(0);
  });
});
