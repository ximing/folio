import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Book } from '@folio/dto';
import { FolioApiError, type FolioApiClient, type OnDuplicatePolicy } from './api-client.js';

export interface DiscoveredUploadTarget {
  isDirectory: boolean;
  files: string[];
}

export interface BatchUploadItemResult {
  filePath: string;
  status: 'uploaded' | 'skipped' | 'failed';
  bookId?: string;
  title?: string;
  message?: string;
}

export interface BatchUploadSummary {
  total: number;
  uploaded: number;
  skipped: number;
  failed: number;
  results: BatchUploadItemResult[];
}

export function parseTagsCsv(raw?: string): string[] | undefined {
  if (!raw?.trim()) {
    return undefined;
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(',')) {
    const cleaned = part.trim();
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    tags.push(cleaned);
  }
  return tags.length > 0 ? tags : undefined;
}

async function walkTxtFiles(dirPath: string, collected: string[]): Promise<void> {
  const entries = await readdir(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue;
    }

    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      await walkTxtFiles(fullPath, collected);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.txt')) {
      collected.push(fullPath);
    }
  }
}

export async function discoverUploadFiles(targetPath: string): Promise<DiscoveredUploadTarget> {
  const resolved = path.resolve(targetPath);
  if (!existsSync(resolved)) {
    throw new Error(`Target path does not exist: ${resolved}`);
  }

  const targetStat = await stat(resolved);
  if (targetStat.isDirectory()) {
    const files: string[] = [];
    await walkTxtFiles(resolved, files);
    return { isDirectory: true, files };
  }

  if (targetStat.isFile()) {
    if (!resolved.toLowerCase().endsWith('.txt')) {
      throw new Error(`Only .txt files are supported: ${resolved}`);
    }
    return { isDirectory: false, files: [resolved] };
  }

  throw new Error(`Target path is neither a regular file nor a directory: ${resolved}`);
}

export interface ExecuteUploadOptions {
  client: Pick<FolioApiClient, 'uploadBook'>;
  targetPath: string;
  title?: string;
  author?: string;
  description?: string;
  tags?: string[];
  coverPath?: string;
  onDuplicate?: OnDuplicatePolicy;
  continueOnError?: boolean;
  onProgress?: (event: {
    index: number;
    total: number;
    filePath: string;
    status: 'uploaded' | 'skipped' | 'failed';
    book?: Book;
    message?: string;
  }) => void;
}

export async function executeUpload(options: ExecuteUploadOptions): Promise<BatchUploadSummary> {
  const discovered = await discoverUploadFiles(options.targetPath);

  if (discovered.isDirectory) {
    if (options.title !== undefined) {
      throw new Error('--title can only be used when uploading a single file');
    }
    if (options.coverPath !== undefined) {
      throw new Error('--cover can only be used when uploading a single file');
    }
  }

  let resolvedCoverPath: string | undefined;
  if (options.coverPath !== undefined) {
    resolvedCoverPath = path.resolve(options.coverPath);
    if (!existsSync(resolvedCoverPath)) {
      throw new Error(`Cover image does not exist: ${resolvedCoverPath}`);
    }
    const coverStat = await stat(resolvedCoverPath);
    if (!coverStat.isFile()) {
      throw new Error(`Cover path is not a file: ${resolvedCoverPath}`);
    }
  }

  const results: BatchUploadItemResult[] = [];
  let uploaded = 0;
  let skipped = 0;
  let failed = 0;

  const total = discovered.files.length;
  for (let i = 0; i < total; i++) {
    const filePath = discovered.files[i]!;
    try {
      const book = await options.client.uploadBook({
        filePath,
        title: options.title,
        author: options.author,
        description: options.description,
        tags: options.tags,
        coverPath: resolvedCoverPath,
        onDuplicate: options.onDuplicate ?? 'error',
      });
      uploaded++;
      results.push({
        filePath,
        status: 'uploaded',
        bookId: book.id,
        title: book.title,
      });
      options.onProgress?.({
        index: i + 1,
        total,
        filePath,
        status: 'uploaded',
        book,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isDuplicateConflict = err instanceof FolioApiError && err.status === 409;

      if (isDuplicateConflict && options.continueOnError) {
        skipped++;
        results.push({
          filePath,
          status: 'skipped',
          message,
        });
        options.onProgress?.({
          index: i + 1,
          total,
          filePath,
          status: 'skipped',
          message,
        });
        continue;
      }

      failed++;
      results.push({
        filePath,
        status: 'failed',
        message,
      });
      options.onProgress?.({
        index: i + 1,
        total,
        filePath,
        status: 'failed',
        message,
      });

      if (!options.continueOnError) {
        break;
      }
    }
  }

  return {
    total,
    uploaded,
    skipped,
    failed,
    results,
  };
}
