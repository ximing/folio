import { randomUUID } from 'node:crypto';
import { type FileHandle, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { AppError } from '../errors.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertSafeSegment(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`Invalid ${label} path segment`);
  }
}

export function dataDirRoot(): string {
  return path.resolve(config.DATA_DIR);
}

export function bookRelPathFor(userId: string, bookId: string): string {
  assertSafeSegment(userId, 'userId');
  assertSafeSegment(bookId, 'bookId');
  return `books/${userId}/${bookId}/book.txt`;
}

export function resolveSafeBookPath(relPath: string): string {
  if (!relPath || path.isAbsolute(relPath) || relPath.includes('\0')) {
    throw AppError.of(400, 'VALIDATION_ERROR');
  }
  const root = dataDirRoot();
  const resolved = path.resolve(root, relPath);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw AppError.of(400, 'VALIDATION_ERROR');
  }
  return resolved;
}

export async function writeBookFileAtomic(relPath: string, content: Buffer): Promise<void> {
  const dest = resolveSafeBookPath(relPath);
  const dir = path.dirname(dest);
  await mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.book.${randomUUID()}.tmp`);
  try {
    await writeFile(tmpPath, content);
    await rename(tmpPath, dest);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

// Takes ownership of the open file, including on validation failures.
export async function readChapterSlice(
  handle: FileHandle,
  byteOffset: number,
  byteLength: number,
): Promise<string> {
  try {
    if (byteOffset < 0 || byteLength < 0) {
      throw AppError.of(400, 'VALIDATION_ERROR');
    }
    if (byteLength === 0) return '';
    const buffer = Buffer.allocUnsafe(byteLength);
    let totalRead = 0;
    while (totalRead < byteLength) {
      const { bytesRead } = await handle.read(
        buffer,
        totalRead,
        byteLength - totalRead,
        byteOffset + totalRead,
      );
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    return buffer.subarray(0, totalRead).toString('utf8');
  } finally {
    await handle.close();
  }
}
