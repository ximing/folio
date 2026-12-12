import { mkdir, statfs } from 'node:fs/promises';
import { config } from '../config.js';

export interface DiskSpaceCheckResult {
  freeBytes: number | null;
  minFreeBytes: number;
  lowSpace: boolean;
}

const BYTES_PER_GB = 1024 * 1024 * 1024;

export async function checkDataDirDiskSpace(
  dataDir?: string,
  minFreeGb?: number,
): Promise<DiskSpaceCheckResult> {
  const targetDir = dataDir ?? config.DATA_DIR;
  const thresholdGb = minFreeGb ?? config.SYNC_DISK_MIN_FREE_GB;
  const minFreeBytes = Math.max(0, Math.round(thresholdGb * BYTES_PER_GB));

  try {
    await mkdir(targetDir, { recursive: true });
    const stats = await statfs(targetDir);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isFinite(freeBytes) || freeBytes < 0) {
      return { freeBytes: null, minFreeBytes, lowSpace: false };
    }
    return {
      freeBytes,
      minFreeBytes,
      lowSpace: freeBytes < minFreeBytes,
    };
  } catch {
    return { freeBytes: null, minFreeBytes, lowSpace: false };
  }
}
