import type { BookCategory, BookSerialStatus } from '@folio/dto';
import type { DownloadedChapter, TocChapter } from '@folio/source-engine';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataDirRoot } from './local-books.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SyncCacheManifest {
  title: string;
  author: string;
  description: string;
  category: BookCategory | null;
  rawCategory: string | null;
  serialStatus: BookSerialStatus;
  coverUrl?: string | null;
  tocUrl: string;
  chapters: TocChapter[];
}

function assertValidJobId(jobId: string): void {
  if (!UUID_PATTERN.test(jobId)) {
    throw new Error('Invalid sync jobId for cache path');
  }
}

function syncJobCacheDir(jobId: string): string {
  assertValidJobId(jobId);
  const root = dataDirRoot();
  const dir = path.resolve(root, 'sync-cache', jobId);
  const rel = path.relative(root, dir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Invalid sync cache path');
  }
  return dir;
}

async function writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmpPath, JSON.stringify(payload), 'utf8');
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function saveSyncManifest(
  jobId: string,
  manifest: SyncCacheManifest,
): Promise<void> {
  const dir = syncJobCacheDir(jobId);
  await writeJsonAtomic(path.join(dir, 'manifest.json'), manifest);
}

export async function loadSyncManifest(jobId: string): Promise<SyncCacheManifest | null> {
  const filePath = path.join(syncJobCacheDir(jobId), 'manifest.json');
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as SyncCacheManifest;
    if (!parsed || !Array.isArray(parsed.chapters)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function saveSyncChapter(
  jobId: string,
  chapter: DownloadedChapter,
): Promise<void> {
  if (!Number.isInteger(chapter.index) || chapter.index < 0) {
    throw new Error(`Invalid chapter index: ${String(chapter.index)}`);
  }
  const chaptersDir = path.join(syncJobCacheDir(jobId), 'chapters');
  await writeJsonAtomic(path.join(chaptersDir, `${chapter.index}.json`), {
    index: chapter.index,
    title: chapter.title,
    url: chapter.url,
    content: chapter.content,
    status: chapter.status,
    ...(chapter.error !== undefined ? { error: chapter.error } : {}),
    ...(chapter.permanent !== undefined ? { permanent: chapter.permanent } : {}),
  });
}

export async function loadSyncChapters(
  jobId: string,
): Promise<Map<number, DownloadedChapter>> {
  const result = new Map<number, DownloadedChapter>();
  const chaptersDir = path.join(syncJobCacheDir(jobId), 'chapters');
  let entries: string[];
  try {
    entries = await readdir(chaptersDir);
  } catch {
    return result;
  }

  for (const name of entries) {
    if (!name.endsWith('.json') || name.startsWith('.')) {
      continue;
    }
    try {
      const raw = await readFile(path.join(chaptersDir, name), 'utf8');
      const parsed = JSON.parse(raw) as DownloadedChapter;
      if (
        parsed &&
        typeof parsed.index === 'number' &&
        Number.isInteger(parsed.index) &&
        parsed.index >= 0 &&
        (parsed.status === 'fetched' || parsed.status === 'failed')
      ) {
        result.set(parsed.index, parsed);
      }
    } catch {
      // Ignore corrupt or partially written cache entries
    }
  }

  return result;
}

export async function clearSyncCache(jobId: string): Promise<void> {
  const dir = syncJobCacheDir(jobId);
  await rm(dir, { recursive: true, force: true });
}
