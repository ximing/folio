import type { ChapterDetail, ChapterListResponse, ChapterSummary } from '@folio/dto';
import { getClient } from './api';

export interface OfflineBookMeta {
  bookId: string;
  title: string;
  downloadedAt: string;
  fileSizeBytes: number;
  chapterCount: number;
  chaptersPath: string;
  txtPath: string;
}

export interface OfflineCacheStats {
  bookCount: number;
  totalBytes: number;
  books: OfflineBookMeta[];
}

export interface OfflineFsAdapter {
  getBaseDir(): string;
  ensureDir(dirUri: string): Promise<void>;
  listDir(dirUri: string): Promise<string[]>;
  exists(uri: string): Promise<boolean>;
  readText(uri: string): Promise<string>;
  readBytes(uri: string): Promise<Uint8Array>;
  writeText(uri: string, content: string): Promise<void>;
  downloadFile(
    url: string,
    destUri: string,
    headers: Record<string, string>,
  ): Promise<{ sizeBytes: number }>;
  getFileSize(uri: string): Promise<number>;
  deletePath(uri: string): Promise<void>;
}

const OFFLINE_DIR_NAME = 'folio-offline';
const META_FILENAME = 'meta.json';
const CHAPTERS_FILENAME = 'chapters.json';
const TXT_FILENAME = 'book.txt';

function joinUri(base: string, ...parts: string[]): string {
  let out = base.replace(/\/+$/, '');
  for (const part of parts) {
    const cleaned = part.replace(/^\/+|\/+$/g, '');
    if (cleaned) out = `${out}/${cleaned}`;
  }
  return out;
}

export function sanitizeBookId(bookId: string): string {
  return bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function getBookOfflinePaths(baseDir: string, bookId: string): {
  bookDir: string;
  metaPath: string;
  chaptersPath: string;
  txtPath: string;
} {
  const safeId = sanitizeBookId(bookId);
  const bookDir = joinUri(baseDir, OFFLINE_DIR_NAME, safeId);
  return {
    bookDir,
    metaPath: joinUri(bookDir, META_FILENAME),
    chaptersPath: joinUri(bookDir, CHAPTERS_FILENAME),
    txtPath: joinUri(bookDir, TXT_FILENAME),
  };
}

export function isOfflineBookMeta(value: unknown): value is OfflineBookMeta {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.bookId === 'string' &&
    typeof r.title === 'string' &&
    typeof r.downloadedAt === 'string' &&
    typeof r.fileSizeBytes === 'number' &&
    typeof r.chapterCount === 'number' &&
    typeof r.chaptersPath === 'string' &&
    typeof r.txtPath === 'string'
  );
}

export function decodeChapterSlice(
  bytes: Uint8Array,
  chapter: Pick<ChapterSummary, 'byteOffset' | 'byteLength'>,
): string {
  const start = Math.max(0, Math.min(bytes.byteLength, chapter.byteOffset));
  const end = Math.max(start, Math.min(bytes.byteLength, start + chapter.byteLength));
  const slice = bytes.subarray(start, end);
  return new TextDecoder('utf-8').decode(slice);
}

async function createExpoFsAdapter(): Promise<OfflineFsAdapter> {
  const fs = await import('expo-file-system');
  const { Directory, File, Paths } = fs;

  return {
    getBaseDir(): string {
      return Paths.document.uri;
    },
    async ensureDir(dirUri: string): Promise<void> {
      const dir = new Directory(dirUri);
      if (!dir.exists) {
        dir.create({ intermediates: true, idempotent: true });
      }
    },
    async listDir(dirUri: string): Promise<string[]> {
      const dir = new Directory(dirUri);
      if (!dir.exists) return [];
      return dir.list().map((entry) => entry.name);
    },
    async exists(uri: string): Promise<boolean> {
      try {
        const file = new File(uri);
        if (file.exists) return true;
      } catch {
        // Check directory next.
      }
      try {
        const dir = new Directory(uri);
        return dir.exists;
      } catch {
        return false;
      }
    },
    async readText(uri: string): Promise<string> {
      const file = new File(uri);
      return file.text();
    },
    async readBytes(uri: string): Promise<Uint8Array> {
      const file = new File(uri);
      return file.bytes();
    },
    async writeText(uri: string, content: string): Promise<void> {
      const file = new File(uri);
      file.write(content);
    },
    async downloadFile(
      url: string,
      destUri: string,
      headers: Record<string, string>,
    ): Promise<{ sizeBytes: number }> {
      const destFile = new File(destUri);
      if (destFile.exists) {
        destFile.delete();
      }
      const downloaded = await File.downloadFileAsync(url, destFile, {
        headers,
        idempotent: true,
      });
      return { sizeBytes: downloaded.size ?? 0 };
    },
    async getFileSize(uri: string): Promise<number> {
      const file = new File(uri);
      return file.exists ? (file.size ?? 0) : 0;
    },
    async deletePath(uri: string): Promise<void> {
      try {
        const file = new File(uri);
        if (file.exists) {
          file.delete();
          return;
        }
      } catch {
        // Try directory deletion below.
      }
      try {
        const dir = new Directory(uri);
        if (dir.exists) {
          dir.delete();
        }
      } catch {
        // Ignore missing path.
      }
    },
  };
}

let customAdapter: OfflineFsAdapter | null = null;
let cachedDefaultAdapter: Promise<OfflineFsAdapter> | null = null;

export function setOfflineFsAdapter(adapter: OfflineFsAdapter | null): void {
  customAdapter = adapter;
}

async function getFs(): Promise<OfflineFsAdapter> {
  if (customAdapter) return customAdapter;
  if (!cachedDefaultAdapter) {
    cachedDefaultAdapter = createExpoFsAdapter();
  }
  return cachedDefaultAdapter;
}

export async function getOfflineBookMeta(bookId: string): Promise<OfflineBookMeta | null> {
  const fs = await getFs();
  const paths = getBookOfflinePaths(fs.getBaseDir(), bookId);
  if (!(await fs.exists(paths.metaPath))) return null;
  try {
    const raw = await fs.readText(paths.metaPath);
    const parsed: unknown = JSON.parse(raw);
    if (!isOfflineBookMeta(parsed)) return null;
    if (!(await fs.exists(parsed.txtPath)) || !(await fs.exists(parsed.chaptersPath))) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function listOfflineBooks(): Promise<OfflineBookMeta[]> {
  const fs = await getFs();
  const rootDir = joinUri(fs.getBaseDir(), OFFLINE_DIR_NAME);
  if (!(await fs.exists(rootDir))) return [];
  const entries = await fs.listDir(rootDir);
  const results: OfflineBookMeta[] = [];
  for (const name of entries) {
    const metaPath = joinUri(rootDir, name, META_FILENAME);
    if (!(await fs.exists(metaPath))) continue;
    try {
      const parsed: unknown = JSON.parse(await fs.readText(metaPath));
      if (isOfflineBookMeta(parsed)) {
        results.push(parsed);
      }
    } catch {
      // Ignore corrupt entry.
    }
  }
  results.sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt));
  return results;
}

export async function getOfflineCacheStats(): Promise<OfflineCacheStats> {
  const books = await listOfflineBooks();
  const totalBytes = books.reduce((sum, item) => sum + item.fileSizeBytes, 0);
  return {
    bookCount: books.length,
    totalBytes,
    books,
  };
}

export interface DownloadOfflineBookOptions {
  bookId: string;
  title: string;
  onProgress?: (stage: 'chapters' | 'downloading' | 'saving') => void;
}

export async function downloadOfflineBook(
  options: DownloadOfflineBookOptions,
): Promise<OfflineBookMeta> {
  const fs = await getFs();
  const api = getClient();
  const paths = getBookOfflinePaths(fs.getBaseDir(), options.bookId);
  await fs.ensureDir(paths.bookDir);

  options.onProgress?.('chapters');
  const chapterList = await api.listChapters(options.bookId);

  options.onProgress?.('downloading');
  const headers = await api.getAuthHeaders();
  const downloadUrl = api.getBookDownloadUrl(options.bookId);
  const { sizeBytes } = await fs.downloadFile(downloadUrl, paths.txtPath, headers);

  options.onProgress?.('saving');
  const chaptersJson = JSON.stringify(chapterList);
  await fs.writeText(paths.chaptersPath, chaptersJson);

  const actualSize = sizeBytes > 0 ? sizeBytes : await fs.getFileSize(paths.txtPath);
  const meta: OfflineBookMeta = {
    bookId: options.bookId,
    title: options.title,
    downloadedAt: new Date().toISOString(),
    fileSizeBytes: actualSize + chaptersJson.length,
    chapterCount: chapterList.total,
    chaptersPath: paths.chaptersPath,
    txtPath: paths.txtPath,
  };
  await fs.writeText(paths.metaPath, JSON.stringify(meta));
  return meta;
}

export async function readOfflineChapters(bookId: string): Promise<ChapterListResponse | null> {
  const meta = await getOfflineBookMeta(bookId);
  if (!meta) return null;
  const fs = await getFs();
  try {
    return JSON.parse(await fs.readText(meta.chaptersPath)) as ChapterListResponse;
  } catch {
    return null;
  }
}

export async function readOfflineBookBytes(bookId: string): Promise<Uint8Array | null> {
  const meta = await getOfflineBookMeta(bookId);
  if (!meta) return null;
  const fs = await getFs();
  try {
    return await fs.readBytes(meta.txtPath);
  } catch {
    return null;
  }
}

export async function readOfflineChapterDetail(
  bookId: string,
  chapterIndex: number,
): Promise<ChapterDetail | null> {
  const meta = await getOfflineBookMeta(bookId);
  if (!meta) return null;
  const chapters = await readOfflineChapters(bookId);
  if (!chapters) return null;
  const summary = chapters.chapters[chapterIndex];
  if (!summary) return null;
  const fs = await getFs();
  const bytes = await fs.readBytes(meta.txtPath);
  const content = decodeChapterSlice(bytes, summary);
  return {
    bookId,
    index: summary.index,
    title: summary.title,
    content,
    wordCount: summary.wordCount,
    prevIndex: chapterIndex > 0 ? chapterIndex - 1 : null,
    nextIndex: chapterIndex + 1 < chapters.chapters.length ? chapterIndex + 1 : null,
    totalChapters: chapters.total,
  };
}

export async function removeOfflineBook(bookId: string): Promise<void> {
  const fs = await getFs();
  const paths = getBookOfflinePaths(fs.getBaseDir(), bookId);
  await fs.deletePath(paths.bookDir);
}

export async function clearAllOfflineCache(): Promise<void> {
  const fs = await getFs();
  const rootDir = joinUri(fs.getBaseDir(), OFFLINE_DIR_NAME);
  await fs.deletePath(rootDir);
}
