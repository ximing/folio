import { eq, sql } from 'drizzle-orm';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { books } from '../db/schema.js';

export function storageLimitReached(bytes: number, limit: number | null): boolean {
  return limit !== null && bytes >= limit;
}

// Count both compressed objects of each referenced OSS revision, never local books or cache.
// This soft limit stops new automatic enqueues. Pending and manual jobs can still finish.
export async function checkStorageBudget(userId?: string) {
  const gb = config.CATALOG_MAX_STORAGE_GB;
  const storageLimitBytes = gb == null ? null : Math.ceil(gb * 1024 ** 3);
  const ossBytes = sql`CASE WHEN ${books.storageDriver} = 's3'
    THEN coalesce(nullif(${books.storedSizeBytes}, 0), ${books.fileSizeBytes}) ELSE 0 END`;
  const db = getDb();
  const [total, usage] = await Promise.all([
    storageLimitBytes === null
      ? undefined
      : db.select({ bytes: sql`sum(${ossBytes})` }).from(books),
    userId
      ? db.select({
          bytes: sql`sum(${ossBytes})`,
          logical: sql`sum(${books.fileSizeBytes})`,
          s3BookCount: sql`count(*) filter (where ${books.storageDriver} = 's3')`,
          s3LogicalBytes: sql`sum(${books.fileSizeBytes}) filter (where ${books.storageDriver} = 's3')`,
          missingBooks: sql`count(*) filter (where ${books.missingChapterCount} > 0)`,
          missingChapters: sql`sum(${books.missingChapterCount})`,
        }).from(books).where(eq(books.userId, userId))
      : undefined,
  ]);
  // Keep cross-user usage private, even when the feeder is paused.
  return {
    storageBudgetPaused: storageLimitReached(Number(total?.[0]?.bytes ?? 0), storageLimitBytes),
    storageLimitBytes,
    storageDriver: config.BOOK_STORAGE_DRIVER,
    cacheMaxBytes: Math.floor(config.BOOK_CACHE_MAX_GB * 1024 ** 3),
    s3BookCount: Number(usage?.[0]?.s3BookCount ?? 0),
    s3LogicalBytes: Number(usage?.[0]?.s3LogicalBytes ?? 0),
    missingBooks: Number(usage?.[0]?.missingBooks ?? 0),
    missingChapters: Number(usage?.[0]?.missingChapters ?? 0),
    storageUsedBytes: Number(usage?.[0]?.bytes ?? 0),
    libraryLogicalBytes: Number(usage?.[0]?.logical ?? 0),
  };
}
