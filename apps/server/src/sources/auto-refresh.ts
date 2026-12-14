import {
  getOpenCircuitSourceKeys, getSourceRateLimitKey, matchSourceByUrl,
} from '@folio/source-engine';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { books, syncJobs } from '../db/schema.js';
import { checkDataDirDiskSpace } from '../storage/disk.js';
import { loadAvailableSources } from './sources.service.js';
import { checkStorageBudget } from './storage-budget.js';
import { enqueueSyncJob } from './sync-jobs.service.js';

interface RefreshOptions {
  signal?: AbortSignal;
  now?: Date;
  diskCheckFn?: typeof checkDataDirDiskSpace;
  customSourcesDir?: string;
}

type Candidate = {
  id: string;
  user_id: string;
  source_id: string;
  repair: boolean;
  source_url: string;
  file_rel_path: string;
  title: string;
  author: string;
};

// Only enqueue TOC checks. Fetching, rate limiting, retries and missing-chapter repair
// remain the responsibility of the existing sync worker.
export async function runAutoRefreshTick(opts: RefreshOptions = {}): Promise<number> {
  const refresh = config.SYNC_AUTO_REFRESH_ENABLED;
  const repair = config.SYNC_AUTO_REPAIR_ENABLED;
  if ((!refresh && !repair) || opts.signal?.aborted) return 0;
  const [disk, budget] = await Promise.all([
    (opts.diskCheckFn ?? checkDataDirDiskSpace)(), checkStorageBudget(),
  ]);
  if (disk.lowSpace || budget.storageBudgetPaused) return 0;
  const sources = loadAvailableSources(opts.customSourcesDir);
  const open = new Set(getOpenCircuitSourceKeys());
  const now = opts.now ?? new Date();
  return getDb().transaction(async (tx) => {
    // A single scheduler across overlapping ticks and multiple worker processes.
    const lock = await tx.execute<{ acquired: boolean }>(sql`
      SELECT pg_try_advisory_xact_lock(hashtext('folio:refresh')) AS acquired
    `);
    if (!lock.rows[0]?.acquired) return 0;

    const active = await tx.select({ sourceId: syncJobs.sourceId }).from(syncJobs)
      .where(and(eq(syncJobs.autoRefresh, true), inArray(syncJobs.status, ['pending', 'running'])));
    const groups = new Set<string>();
    for (const row of active) {
      const rule = sources.find((source) => source.id === row.sourceId);
      if (rule) groups.add(getSourceRateLimitKey(rule));
    }
    const eligible = sources.filter((source) => {
      const group = getSourceRateLimitKey(source);
      return source.enabled && !open.has(source.id) && !open.has(group) && !groups.has(group);
    });
    if (!eligible.length) return 0;

    // DISTINCT ON bounds results per source, so a large backlog on one source cannot
    // crowd out all other sources. Check time and content modification time are separate.
    const candidates = await tx.execute<Candidate>(sql`
      WITH candidates AS (
        SELECT b.id, b.user_id, b.source_id, b.source_url, b.file_rel_path, b.title, b.author,
          b.missing_chapter_count > 0 AS repair,
          CASE
            WHEN b.missing_chapter_count > 0 THEN interval '6 hours'
            WHEN b.serial_status = 'unknown' THEN interval '7 days'
            WHEN r.updated_at >= t.now_at - interval '7 days' THEN interval '2 hours'
            WHEN coalesce(b.last_synced_at, b.created_at) <= t.now_at - interval '30 days'
              THEN interval '3 days'
            ELSE interval '12 hours'
          END AS cadence,
          CASE
            WHEN b.missing_chapter_count > 0 THEN coalesce(b.last_repair_queued_at, '-infinity'::timestamptz)
            ELSE greatest(b.last_refresh_queued_at, coalesce(b.last_synced_at, b.created_at))
          END AS checked
        FROM books b
        LEFT JOIN reading_progress r ON r.book_id = b.id AND r.user_id = b.user_id
        CROSS JOIN (SELECT ${now.toISOString()}::timestamptz AS now_at) t
        WHERE (
            (${refresh} AND b.serial_status IN ('ongoing', 'unknown') AND b.missing_chapter_count = 0)
            OR (${repair} AND b.missing_chapter_count > 0)
          )
          AND b.source_id IN (${sql.join(eligible.map((s) => sql`${s.id}`), sql`, `)})
          AND b.source_url ~* '^https?://'
          AND NOT EXISTS (
            SELECT 1 FROM sync_jobs j
            WHERE j.status IN ('pending', 'running') AND j.user_id = b.user_id
              AND (j.book_id = b.id OR j.source_url = b.source_url)
          )
      ), due AS (
        SELECT DISTINCT ON (source_id) * FROM candidates
        WHERE checked + cadence <= ${now.toISOString()}::timestamptz
        ORDER BY source_id, cadence, checked, id
      )
      SELECT * FROM due ORDER BY cadence, checked, id
    `);
    let queued = 0;
    for (const book of candidates.rows) {
      if (opts.signal?.aborted || queued >= config.SYNC_AUTO_REFRESH_BATCH_SIZE) break;
      const source = eligible.find((s) => s.id === book.source_id)!;
      const group = getSourceRateLimitKey(source);
      if (groups.has(group)) continue;
      const [current] = await tx.update(books)
        .set(book.repair ? { lastRepairQueuedAt: now } : { lastRefreshQueuedAt: now })
        .where(and(
          eq(books.id, book.id), eq(books.userId, book.user_id),
          eq(books.sourceId, book.source_id), eq(books.sourceUrl, book.source_url),
          eq(books.fileRelPath, book.file_rel_path),
          book.repair
            ? and(gt(books.missingChapterCount, 0), sql`(${books.lastRepairQueuedAt} IS NULL OR
                ${books.lastRepairQueuedAt} <= ${now.toISOString()}::timestamptz - interval '6 hours')`)
            : and(eq(books.missingChapterCount, 0), inArray(books.serialStatus, ['ongoing', 'unknown'])),
        )).returning({ id: books.id });
      // Defer stale source aliases instead of repeatedly selecting an invalid URL.
      if (!current || !matchSourceByUrl([source], book.source_url)) continue;
      const result = await enqueueSyncJob(tx, book.user_id, {
        bookId: book.id, url: book.source_url, sourceId: source.id, repairMissing: book.repair,
        title: book.title, author: book.author, duplicatePolicy: 'upgrade_if_better',
      }, source, true);
      if (result.inserted) {
        groups.add(group);
        queued++;
      }
    }
    return queued;
  });
}
