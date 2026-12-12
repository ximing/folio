#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Command, InvalidArgumentError } from 'commander';
import {
  BOOK_CATEGORIES,
  BOOK_SERIAL_STATUSES,
  bookCategorySchema,
  bookSerialStatusSchema,
  bookSortSchema,
  retrySyncJobInputSchema,
  syncDuplicatePolicySchema,
  syncJobStatusSchema,
  type Book,
  type BookCategory,
  type BookSerialStatus,
  type BookSort,
  type CatalogSummary,
  type RetrySyncJobInput,
  type SyncBatchItemInput,
  type SyncDuplicatePolicy,
  type SyncJob,
  type SyncJobStatus,
} from '@folio/dto';
import {
  FolioApiClient,
  FolioApiError,
  type OnDuplicatePolicy,
} from './api-client.js';
import {
  maskApiKey,
  resolveConfig,
  updateConfigFile,
  type ConfigFlags,
} from './config.js';
import { executeUpload, parseTagsCsv } from './upload.js';

export interface GlobalCliOptions extends ConfigFlags {
  json?: boolean;
}

export interface CliRuntimeDeps {
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  confirmDelete?: (bookId: string) => Promise<boolean>;
}

const VALID_DUPLICATE_POLICIES = new Set<OnDuplicatePolicy>(['error', 'replace', 'keep']);
const TERMINAL_SYNC_STATUSES = new Set<SyncJobStatus>([
  'completed',
  'partial_completed',
  'failed',
  'cancelled',
  'skipped',
]);

function parsePositiveInt(value: string, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) {
    throw new InvalidArgumentError(`${label} must be a non-negative integer`);
  }
  return num;
}

function parseStrictPositiveInt(value: string, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1) {
    throw new InvalidArgumentError(`${label} must be a positive integer (>= 1)`);
  }
  return num;
}

function parseBookSort(value: string): BookSort {
  const parsed = bookSortSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError(
      `Invalid sort "${value}". Expected one of: updated_desc, created_desc, title_asc, last_read_desc`,
    );
  }
  return parsed.data;
}

function parseBookCategoryFilter(value: string): BookCategory | 'uncategorized' {
  if (value === 'uncategorized') {
    return 'uncategorized';
  }
  const parsed = bookCategorySchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError(
      `Invalid category "${value}". Expected one of: ${BOOK_CATEGORIES.join(', ')}, uncategorized`,
    );
  }
  return parsed.data;
}

function parseBookCategory(value: string): BookCategory {
  const parsed = bookCategorySchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError(
      `Invalid category "${value}". Expected one of: ${BOOK_CATEGORIES.join(', ')}`,
    );
  }
  return parsed.data;
}

function parseSerialStatus(value: string): BookSerialStatus {
  const parsed = bookSerialStatusSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError(
      `Invalid status "${value}". Expected one of: ${BOOK_SERIAL_STATUSES.join(', ')}`,
    );
  }
  return parsed.data;
}

function parseSyncDuplicatePolicy(value: string): SyncDuplicatePolicy {
  const parsed = syncDuplicatePolicySchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError(
      `Invalid duplicate policy "${value}". Expected one of: upgrade_if_better, skip_existing, keep_both`,
    );
  }
  return parsed.data;
}

function parseSyncJobStatus(value: string): SyncJobStatus {
  const parsed = syncJobStatusSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError(
      `Invalid job status "${value}". Expected one of: pending, running, completed, partial_completed, failed, cancelled, skipped`,
    );
  }
  return parsed.data;
}

function parseRetryMode(value: string): RetrySyncJobInput['mode'] {
  const parsed = retrySyncJobInputSchema.shape.mode.safeParse(value);
  if (!parsed.success) {
    throw new InvalidArgumentError(
      `Invalid retry mode "${value}". Expected one of: resume, failed_chapters_only, full`,
    );
  }
  return parsed.data;
}

function parseCatalogTier(value: string): 1 | 2 | 3 {
  const num = Number(value);
  if (num !== 1 && num !== 2 && num !== 3) {
    throw new InvalidArgumentError(`Invalid tier "${value}". Expected 1, 2, or 3`);
  }
  return num;
}

function formatGigabytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return 'unknown';
  }
  const gb = bytes / (1024 * 1024 * 1024);
  return `${gb >= 100 ? gb.toFixed(0) : gb.toFixed(2)} GB`;
}

function printCatalogSummary(summary: CatalogSummary, out: (line: string) => void): void {
  out(
    `Catalog entries: total=${summary.totalEntries}, unique=${summary.uniqueBooks}`,
  );
  out(
    `Sync pool:       synced=${summary.syncedCount}, queued=${summary.queuedCount}, duplicate_skipped=${summary.duplicateSkippedCount}, discovered=${summary.discoveredCount}, failed=${summary.failedCount}`,
  );
  const diskFlag = summary.diskSafetyPaused ? ' [DISK SAFETY PAUSED]' : '';
  out(
    `Disk free:       ${formatGigabytes(summary.diskFreeBytes)} (min threshold: ${formatGigabytes(summary.diskMinFreeBytes)})${diskFlag}`,
  );
  out(`Active feeds:    ${summary.activeFeeds}/${summary.feeds.length}`);

  if (summary.feeds.length === 0) {
    out('Feeds:           (none configured)');
    return;
  }

  out('Feeds:');
  for (const feed of summary.feeds) {
    const source = feed.sourceName || feed.sourceId;
    const errPart = feed.lastError ? ` | err=${feed.lastError}` : '';
    const autoPart = feed.autoEnqueue ? 'auto' : 'manual';
    out(
      `  [T${feed.tier}] [${feed.status}] ${source} / ${feed.label} — ${feed.pagesCrawled} pages, ${feed.entriesDiscovered} entries (${autoPart})${errPart}`,
    );
  }
}

export function parseBatchFileLines(
  content: string,
  defaults?: { category?: BookCategory; duplicatePolicy?: SyncDuplicatePolicy },
): SyncBatchItemInput[] {
  const items: SyncBatchItemInput[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const common = {
      ...(defaults?.category ? { category: defaults.category } : {}),
      ...(defaults?.duplicatePolicy ? { duplicatePolicy: defaults.duplicatePolicy } : {}),
    };

    if (/^https?:\/\//i.test(line)) {
      items.push({ url: line, ...common });
      continue;
    }

    if (line.includes('\t')) {
      const [titlePart, ...rest] = line.split('\t');
      const title = titlePart?.trim() ?? '';
      const author = rest.join(' ').trim();
      if (title) {
        items.push(author ? { title, author, ...common } : { title, ...common });
      }
      continue;
    }

    const doubleSpaceMatch = line.match(/^(.+?)\s{2,}(.+)$/);
    if (doubleSpaceMatch) {
      const title = doubleSpaceMatch[1]!.trim();
      const author = doubleSpaceMatch[2]!.trim();
      if (title) {
        items.push(author ? { title, author, ...common } : { title, ...common });
      }
      continue;
    }

    items.push({ title: line, ...common });
  }
  return items;
}

function parseDuplicatePolicy(value: string): OnDuplicatePolicy {
  if (!VALID_DUPLICATE_POLICIES.has(value as OnDuplicatePolicy)) {
    throw new InvalidArgumentError(
      `Invalid on-duplicate policy "${value}". Expected one of: error, replace, keep`,
    );
  }
  return value as OnDuplicatePolicy;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatBookLine(book: Book): string {
  const category = book.category ? ` {${book.category}}` : '';
  const status =
    book.serialStatus === 'ongoing'
      ? ' [连载]'
      : book.serialStatus === 'completed'
        ? ' [完结]'
        : '';
  const missing = book.missingChapterCount > 0 ? ` [missing: ${book.missingChapterCount} ch]` : '';
  const tags = book.tags.length > 0 ? ` [${book.tags.join(', ')}]` : '';
  const author = book.author ? ` — ${book.author}` : '';
  return `${book.id}  ${book.title}${author}${category}${status} (${book.chapterCount} ch, ${book.wordCount} words, ${formatBytes(book.fileSizeBytes)})${missing}${tags}`;
}

function formatSyncProgress(job: SyncJob): string {
  const base = `[${job.status}] ${job.fetchedChapters}/${job.totalChapters} chapters`;
  const failedPart = job.failedChapters > 0 ? ` (failed: ${job.failedChapters})` : '';
  return `${base}${failedPart}`;
}

function formatSyncJobLine(job: SyncJob): string {
  const label = job.title || job.sourceUrl;
  const source = job.sourceName || job.sourceId || 'auto';
  const progress = `${job.fetchedChapters}/${job.totalChapters} ch`;
  const failed = job.failedChapters > 0 ? `, failed=${job.failedChapters}` : '';
  const retries = job.attemptCount > 0 ? `, retry=${job.attemptCount}/${job.maxRetries}` : '';
  const errCode = job.errorCode ? `, code=${job.errorCode}` : '';
  const skipped = job.skippedReason ? ` — ${job.skippedReason}` : '';
  return `${job.id}  [${job.status}] ${label} (${source}, ${progress}${failed}${retries}${errCode})${skipped}`;
}

async function defaultConfirmDelete(bookId: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new Error('Deletion requires confirmation in non-interactive mode; pass --yes');
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Delete book ${bookId}? [y/N] `);
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
  } finally {
    rl.close();
  }
}

function createApiClientFromGlobals(
  globals: GlobalCliOptions,
  deps: CliRuntimeDeps,
): FolioApiClient {
  const resolved = resolveConfig({ url: globals.url, key: globals.key });
  if (!resolved.url) {
    throw new Error(
      'Server URL is not configured. Run "folio config set --url <url>", set FOLIO_URL, or pass --url.',
    );
  }
  if (!resolved.apiKey) {
    throw new Error(
      'API key is not configured. Run "folio config set --key <key>", set FOLIO_API_KEY, or pass --key.',
    );
  }
  return new FolioApiClient({
    baseUrl: resolved.url,
    apiKey: resolved.apiKey,
    fetchImpl: deps.fetchImpl,
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createProgram(deps: CliRuntimeDeps = {}): Command {
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const errOut = deps.stderr ?? ((line: string) => console.error(line));
  const pollIntervalMs = deps.pollIntervalMs ?? 2000;
  const confirmDelete = deps.confirmDelete ?? defaultConfirmDelete;

  const program = new Command();
  program
    .name('folio')
    .description('Folio CLI for uploading, managing, and syncing TXT novels')
    .version('0.1.0')
    .option('--url <serverUrl>', 'Folio server base URL')
    .option('--key <apiKey>', 'Folio APP Key (flo_...)')
    .option('--json', 'Output machine-readable JSON');

  const getGlobals = (): GlobalCliOptions => program.opts<GlobalCliOptions>();

  const configCmd = program.command('config').description('Manage Folio CLI configuration');

  configCmd
    .command('set')
    .description('Save server URL and/or APP Key to config file')
    .option('--url <url>', 'Folio server base URL')
    .option('--key <key>', 'Folio APP Key (flo_...)')
    .action((cmdOpts: { url?: string; key?: string }) => {
      const globals = getGlobals();
      const urlToSet = cmdOpts.url ?? globals.url;
      const keyToSet = cmdOpts.key ?? globals.key;

      if (!urlToSet && !keyToSet) {
        throw new Error('Provide at least one of --url or --key');
      }

      const saved = updateConfigFile({
        ...(urlToSet !== undefined ? { url: urlToSet } : {}),
        ...(keyToSet !== undefined ? { apiKey: keyToSet } : {}),
      });
      const resolved = resolveConfig();

      if (globals.json) {
        out(
          JSON.stringify(
            {
              configPath: resolved.configPath,
              url: saved.url ?? null,
              apiKey: maskApiKey(saved.apiKey),
            },
            null,
            2,
          ),
        );
        return;
      }

      out(`Saved config to ${resolved.configPath}`);
      out(`URL:     ${saved.url ?? '(not set)'}`);
      out(`API Key: ${maskApiKey(saved.apiKey) ?? '(not set)'}`);
    });

  configCmd
    .command('show')
    .description('Show effective Folio CLI configuration (API key masked)')
    .action(() => {
      const globals = getGlobals();
      const resolved = resolveConfig({ url: globals.url, key: globals.key });
      const maskedKey = maskApiKey(resolved.apiKey);

      if (globals.json) {
        out(
          JSON.stringify(
            {
              configPath: resolved.configPath,
              url: resolved.url ?? null,
              urlSource: resolved.urlSource,
              apiKey: maskedKey,
              apiKeySource: resolved.apiKeySource,
            },
            null,
            2,
          ),
        );
        return;
      }

      out(`Config:  ${resolved.configPath}`);
      out(`URL:     ${resolved.url ?? '(not set)'} (${resolved.urlSource})`);
      out(`API Key: ${maskedKey ?? '(not set)'} (${resolved.apiKeySource})`);
    });

  program
    .command('whoami')
    .description('Verify authentication and show current user')
    .action(async () => {
      const globals = getGlobals();
      const client = createApiClientFromGlobals(globals, deps);
      const user = await client.whoami();

      if (globals.json) {
        out(JSON.stringify(user, null, 2));
        return;
      }

      out(`ID:           ${user.id}`);
      out(`Email:        ${user.email}`);
      out(`Display Name: ${user.displayName ?? '(none)'}`);
      out(`Created At:   ${user.createdAt}`);
    });

  program
    .command('upload <targetPath>')
    .description('Upload a single .txt novel or recursively upload a directory of .txt files')
    .option('--title <title>', 'Book title (single file only)')
    .option('--author <author>', 'Author name')
    .option('--tags <a,b,c>', 'Comma-separated tags')
    .option('--description <text>', 'Book description')
    .option('--cover <imagePath>', 'Cover image path (single file only)')
    .option(
      '--on-duplicate <policy>',
      'Duplicate handling policy: error, replace, or keep',
      parseDuplicatePolicy,
      'error',
    )
    .option('--continue-on-error', 'Continue batch upload on individual file errors/duplicates')
    .action(
      async (
        targetPath: string,
        opts: {
          title?: string;
          author?: string;
          tags?: string;
          description?: string;
          cover?: string;
          onDuplicate: OnDuplicatePolicy;
          continueOnError?: boolean;
        },
      ) => {
        const globals = getGlobals();
        const client = createApiClientFromGlobals(globals, deps);
        const tags = parseTagsCsv(opts.tags);

        const summary = await executeUpload({
          client,
          targetPath,
          title: opts.title,
          author: opts.author,
          description: opts.description,
          tags,
          coverPath: opts.cover,
          onDuplicate: opts.onDuplicate,
          continueOnError: Boolean(opts.continueOnError),
          onProgress: globals.json
            ? undefined
            : (ev) => {
                if (ev.status === 'uploaded') {
                  out(
                    `[${ev.index}/${ev.total}] uploaded: ${ev.filePath} -> ${ev.book?.id ?? ''} (${ev.book?.title ?? ''})`,
                  );
                } else if (ev.status === 'skipped') {
                  out(`[${ev.index}/${ev.total}] skipped: ${ev.filePath} (${ev.message ?? 'duplicate'})`);
                } else {
                  errOut(`[${ev.index}/${ev.total}] failed: ${ev.filePath} (${ev.message ?? 'error'})`);
                }
              },
        });

        if (globals.json) {
          out(JSON.stringify(summary, null, 2));
        } else if (summary.total === 0) {
          out('No .txt files found to upload.');
        } else {
          out(
            `Summary: total=${summary.total}, uploaded=${summary.uploaded}, skipped=${summary.skipped}, failed=${summary.failed}`,
          );
        }

        if (summary.failed > 0) {
          process.exitCode = 1;
        }
      },
    );

  program
    .command('list')
    .description('List and search books in your Folio library')
    .option('--q <query>', 'Full-text query')
    .option('--title <title>', 'Filter by title')
    .option('--author <author>', 'Filter by author')
    .option('--tag <tag>', 'Filter by tag')
    .option('--category <cat>', 'Filter by category (or "uncategorized")', parseBookCategoryFilter)
    .option(
      '--status <status>',
      'Filter by serial status (ongoing|completed|unknown)',
      parseSerialStatus,
    )
    .option('--sort <sort>', 'Sort order (updated_desc|created_desc|title_asc|last_read_desc)', parseBookSort)
    .option('--limit <n>', 'Page size (1-100)', (v) => parsePositiveInt(v, '--limit'))
    .option('--offset <n>', 'Offset (>= 0)', (v) => parsePositiveInt(v, '--offset'))
    .action(
      async (opts: {
        q?: string;
        title?: string;
        author?: string;
        tag?: string;
        category?: BookCategory | 'uncategorized';
        status?: BookSerialStatus;
        sort?: BookSort;
        limit?: number;
        offset?: number;
      }) => {
        const globals = getGlobals();
        const client = createApiClientFromGlobals(globals, deps);
        const res = await client.listBooks({
          q: opts.q,
          title: opts.title,
          author: opts.author,
          tag: opts.tag,
          category: opts.category,
          serialStatus: opts.status,
          sort: opts.sort,
          limit: opts.limit,
          offset: opts.offset,
        });

        if (globals.json) {
          out(JSON.stringify(res, null, 2));
          return;
        }

        if (res.items.length === 0) {
          out('No books found.');
          return;
        }

        for (const book of res.items) {
          out(formatBookLine(book));
        }
        out(`Showing ${res.items.length} of ${res.total} (offset=${res.offset}, limit=${res.limit})`);
      },
    );

  program
    .command('download <bookId>')
    .description('Download a book TXT file')
    .option('-o, --output <path>', 'Output file path or directory')
    .action(async (bookId: string, opts: { output?: string }) => {
      const globals = getGlobals();
      const client = createApiClientFromGlobals(globals, deps);
      const result = await client.downloadBook(bookId, opts.output);

      if (globals.json) {
        out(JSON.stringify(result, null, 2));
        return;
      }

      out(`Downloaded ${result.filename} (${formatBytes(result.bytesWritten)}) -> ${result.filePath}`);
    });

  program
    .command('delete <bookId>')
    .description('Delete a book by ID')
    .option('-y, --yes', 'Confirm deletion without prompting')
    .action(async (bookId: string, opts: { yes?: boolean }) => {
      const globals = getGlobals();
      if (!opts.yes) {
        const confirmed = await confirmDelete(bookId);
        if (!confirmed) {
          if (globals.json) {
            out(JSON.stringify({ deleted: false, id: bookId, aborted: true }, null, 2));
          } else {
            out('Aborted.');
          }
          return;
        }
      }

      const client = createApiClientFromGlobals(globals, deps);
      const result = await client.deleteBook(bookId);

      if (globals.json) {
        out(JSON.stringify(result, null, 2));
        return;
      }

      out(`Deleted book ${result.id}`);
    });

  const sourceCmd = program
    .command('source')
    .description('Search and sync novels from configured book sources');

  sourceCmd
    .command('search <keyword>')
    .description('Search across configured book sources')
    .option('--source <ids...>', 'Filter by source ID(s)')
    .option('--timeout <seconds>', 'Per-source timeout in seconds', (v) => parsePositiveInt(v, '--timeout'))
    .option('--retries <n>', 'Retry count', (v) => parsePositiveInt(v, '--retries'))
    .option('--budget <seconds>', 'Total search time budget in seconds', (v) => parsePositiveInt(v, '--budget'))
    .action(
      async (
        keyword: string,
        opts: {
          source?: string[];
          timeout?: number;
          retries?: number;
          budget?: number;
        },
      ) => {
        const globals = getGlobals();
        const client = createApiClientFromGlobals(globals, deps);
        const sources = opts.source
          ?.flatMap((item) => item.split(','))
          .map((item) => item.trim())
          .filter(Boolean);

        const res = await client.searchSources(keyword, {
          sources: sources && sources.length > 0 ? sources : undefined,
          timeout: opts.timeout,
          retries: opts.retries,
          budget: opts.budget,
        });

        if (globals.json) {
          out(JSON.stringify(res, null, 2));
          return;
        }

        if (res.results.length === 0) {
          out(`No results for "${res.keyword}".`);
        } else {
          for (const item of res.results) {
            const latest = item.latestChapter ? ` | latest: ${item.latestChapter}` : '';
            out(`[${item.sourceId}] ${item.title} — ${item.author}${latest}`);
            out(`  ${item.url}`);
          }
        }

        if (res.errors.length > 0) {
          for (const sourceErr of res.errors) {
            errOut(`Source error [${sourceErr.sourceId}]: ${sourceErr.message}`);
          }
        }
      },
    );

  sourceCmd
    .command('sync [url]')
    .description('Start a sync job from a book source URL, or submit a batch file via --file')
    .option('--source <id>', 'Source ID override')
    .option('--title <title>', 'Book title override')
    .option('--author <author>', 'Author override')
    .option('--tags <a,b>', 'Comma-separated tags')
    .option('--book-id <uuid>', 'Existing book ID to update')
    .option('--max-chapters <n>', 'Maximum chapters to fetch', (v) => parsePositiveInt(v, '--max-chapters'))
    .option(
      '--duplicate-policy <policy>',
      'Duplicate handling policy: upgrade_if_better, skip_existing, or keep_both',
      parseSyncDuplicatePolicy,
    )
    .option('--category <cat>', 'Book category override', parseBookCategory)
    .option('--file <path>', 'Batch file (each non-empty non-# line: URL, Title, Title\\tAuthor, or Title  Author)')
    .option('--watch', 'Poll sync job progress every 2 seconds until completion')
    .action(
      async (
        url: string | undefined,
        opts: {
          source?: string;
          title?: string;
          author?: string;
          tags?: string;
          bookId?: string;
          maxChapters?: number;
          duplicatePolicy?: SyncDuplicatePolicy;
          category?: BookCategory;
          file?: string;
          watch?: boolean;
        },
      ) => {
        const globals = getGlobals();

        if (!url && !opts.file) {
          throw new Error('Provide either a <url> argument or --file <path>');
        }
        if (url && opts.file) {
          throw new Error('Cannot specify both <url> and --file');
        }

        const client = createApiClientFromGlobals(globals, deps);

        if (opts.file) {
          const content = await readFile(opts.file, 'utf8');
          const items = parseBatchFileLines(content, {
            category: opts.category,
            duplicatePolicy: opts.duplicatePolicy,
          });
          if (items.length === 0) {
            throw new Error(`No valid items found in batch file: ${opts.file}`);
          }

          const batch = await client.createSyncBatch({
            items,
            duplicatePolicy: opts.duplicatePolicy ?? 'upgrade_if_better',
            tags: parseTagsCsv(opts.tags),
            preferredSourceIds: opts.source ? [opts.source] : undefined,
          });

          if (globals.json) {
            out(JSON.stringify(batch, null, 2));
            return;
          }

          out(
            `Sync batch created: ${batch.id} (total=${batch.totalItems}, queued=${batch.queuedCount}, unresolved=${batch.unresolvedItems.length})`,
          );
          for (const job of batch.jobs) {
            out(`  queued: ${formatSyncJobLine(job)}`);
          }
          if (batch.unresolvedItems.length > 0) {
            for (const item of batch.unresolvedItems) {
              const authorPart = item.author ? ` — ${item.author}` : '';
              errOut(`  unresolved: ${item.title}${authorPart} (${item.reason})`);
            }
          }
          return;
        }

        let job = await client.createSyncJob({
          url: url!,
          sourceId: opts.source,
          title: opts.title,
          author: opts.author,
          tags: parseTagsCsv(opts.tags),
          bookId: opts.bookId,
          maxChapters: opts.maxChapters,
          duplicatePolicy: opts.duplicatePolicy,
          category: opts.category,
        });

        if (!opts.watch) {
          if (globals.json) {
            out(JSON.stringify(job, null, 2));
            return;
          }
          out(`Sync job created: ${job.id}`);
          out(`Status: ${job.status}`);
          out(`URL:    ${job.sourceUrl}`);
          return;
        }

        let lastPrinted = '';
        if (!globals.json) {
          out(`Watching sync job ${job.id} (${job.sourceUrl})`);
          lastPrinted = formatSyncProgress(job);
          out(lastPrinted);
        }

        while (!TERMINAL_SYNC_STATUSES.has(job.status)) {
          await sleep(pollIntervalMs);
          job = await client.getSyncJob(job.id);
          if (!globals.json) {
            const line = formatSyncProgress(job);
            if (line !== lastPrinted) {
              out(line);
              lastPrinted = line;
            }
          }
        }

        if (globals.json) {
          out(JSON.stringify(job, null, 2));
        } else {
          if (job.bookId) {
            out(`Book ID: ${job.bookId}`);
          }
          if (job.skippedReason) {
            out(`Skipped: ${job.skippedReason}`);
          }
          if (job.errorMessage) {
            errOut(`Error: ${job.errorMessage}`);
          }
        }

        if (job.status === 'failed' || job.status === 'cancelled') {
          process.exitCode = 1;
        }
      },
    );

  sourceCmd
    .command('jobs')
    .description('List sync jobs with optional status filtering and pagination')
    .option(
      '--status <status>',
      'Filter by status (pending|running|completed|partial_completed|failed|cancelled|skipped)',
      parseSyncJobStatus,
    )
    .option('--source <id>', 'Filter by source ID')
    .option('--batch <batchId>', 'Filter by batch ID')
    .option('--page <n>', 'Page number (>= 1)', (v) => parseStrictPositiveInt(v, '--page'))
    .option('--page-size <n>', 'Page size (1-100)', (v) => parseStrictPositiveInt(v, '--page-size'))
    .action(
      async (opts: {
        status?: SyncJobStatus;
        source?: string;
        batch?: string;
        page?: number;
        pageSize?: number;
      }) => {
        const globals = getGlobals();
        const client = createApiClientFromGlobals(globals, deps);
        const res = await client.listSyncJobs({
          status: opts.status,
          sourceId: opts.source,
          batchId: opts.batch,
          page: opts.page,
          pageSize: opts.pageSize,
        });

        if (globals.json) {
          out(JSON.stringify(res, null, 2));
          return;
        }

        if (res.items.length === 0) {
          out('No sync jobs found.');
          return;
        }

        for (const job of res.items) {
          out(formatSyncJobLine(job));
        }
        out(`Showing ${res.items.length} of ${res.total} (page=${res.page}, pageSize=${res.pageSize})`);
      },
    );

  sourceCmd
    .command('retry <jobId>')
    .description('Retry a failed, cancelled, or partially completed sync job')
    .option(
      '--mode <mode>',
      'Retry mode: resume, failed_chapters_only, or full',
      parseRetryMode,
      'resume',
    )
    .option('--url <url>', 'Override source URL for retry')
    .option('--source <id>', 'Override source ID for retry')
    .action(
      async (
        jobId: string,
        opts: {
          mode: RetrySyncJobInput['mode'];
          url?: string;
          source?: string;
        },
      ) => {
        const globals = getGlobals();
        const client = createApiClientFromGlobals(globals, deps);
        const job = await client.retrySyncJob(jobId, {
          mode: opts.mode,
          url: opts.url,
          sourceId: opts.source,
        });

        if (globals.json) {
          out(JSON.stringify(job, null, 2));
          return;
        }

        out(`Sync job retried: ${job.id}`);
        out(`Mode:   ${opts.mode}`);
        out(`Status: ${job.status}`);
        out(`URL:    ${job.sourceUrl}`);
      },
    );

  sourceCmd
    .command('failures <jobId>')
    .description('List failed chapters for a sync job')
    .action(async (jobId: string) => {
      const globals = getGlobals();
      const client = createApiClientFromGlobals(globals, deps);
      const failures = await client.listSyncJobFailures(jobId);

      if (globals.json) {
        out(JSON.stringify({ items: failures }, null, 2));
        return;
      }

      if (failures.length === 0) {
        out(`No chapter failures found for job ${jobId}.`);
        return;
      }

      for (const f of failures) {
        out(`#${f.chapterIndex + 1} ${f.chapterTitle} (attempts: ${f.attempts}) — ${f.errorMessage}`);
        out(`  ${f.chapterUrl}`);
      }
      out(`Total failures: ${failures.length}`);
    });

  const catalogCmd = sourceCmd
    .command('catalog')
    .description('Manage site-wide book catalog crawling and deduplication pool');

  catalogCmd
    .command('status')
    .description('Show catalog crawl counters, disk space, and active feeds')
    .action(async () => {
      const globals = getGlobals();
      const client = createApiClientFromGlobals(globals, deps);
      const summary = await client.getCatalogSummary();

      if (globals.json) {
        out(JSON.stringify(summary, null, 2));
        return;
      }

      printCatalogSummary(summary, out);
    });

  catalogCmd
    .command('start')
    .description('Start site-wide catalog crawls')
    .option('--tier <tier>', 'Maximum feed tier to crawl (1, 2, or 3)', parseCatalogTier, 2)
    .option('--source <ids...>', 'Filter crawl to specific source ID(s)')
    .option('--no-auto-enqueue', 'Crawl catalog without automatically enqueueing sync jobs')
    .action(
      async (opts: {
        tier: 1 | 2 | 3;
        source?: string[];
        autoEnqueue: boolean;
      }) => {
        const globals = getGlobals();
        const client = createApiClientFromGlobals(globals, deps);
        const sourceIds = opts.source
          ?.flatMap((item) => item.split(','))
          .map((item) => item.trim())
          .filter(Boolean);

        const summary = await client.startCatalogCrawls({
          maxTier: opts.tier,
          sourceIds: sourceIds && sourceIds.length > 0 ? sourceIds : undefined,
          autoEnqueue: opts.autoEnqueue,
        });

        if (globals.json) {
          out(JSON.stringify(summary, null, 2));
          return;
        }

        out(
          `Catalog crawl started (maxTier=${opts.tier}, autoEnqueue=${opts.autoEnqueue}).`,
        );
        printCatalogSummary(summary, out);
      },
    );

  catalogCmd
    .command('pause')
    .description('Pause all active catalog crawls')
    .action(async () => {
      const globals = getGlobals();
      const client = createApiClientFromGlobals(globals, deps);
      const summary = await client.pauseAllCatalogCrawls();

      if (globals.json) {
        out(JSON.stringify(summary, null, 2));
        return;
      }

      out('All catalog crawls paused.');
      printCatalogSummary(summary, out);
    });

  return program;
}

export async function runCli(
  argv: string[] = process.argv,
  deps: CliRuntimeDeps = {},
): Promise<void> {
  const program = createProgram(deps);
  const errOut = deps.stderr ?? ((line: string) => console.error(line));

  try {
    await program.parseAsync(argv);
  } catch (err) {
    const globals = program.opts<GlobalCliOptions>();
    if (globals.json) {
      const payload =
        err instanceof FolioApiError
          ? { error: { code: err.code, message: err.message, status: err.status } }
          : { error: { code: 'CLI_ERROR', message: err instanceof Error ? err.message : String(err) } };
      errOut(JSON.stringify(payload, null, 2));
    } else if (err instanceof FolioApiError) {
      errOut(`Error [${err.code}]: ${err.message}`);
    } else {
      errOut(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
    process.exitCode = 1;
  }
}

function isMainEntrypoint(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMainEntrypoint()) {
  void runCli();
}
