#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Command, InvalidArgumentError } from 'commander';
import {
  bookSortSchema,
  type Book,
  type BookSort,
  type SyncJob,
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
const TERMINAL_SYNC_STATUSES = new Set(['completed', 'failed', 'cancelled']);

function parsePositiveInt(value: string, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) {
    throw new InvalidArgumentError(`${label} must be a non-negative integer`);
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
  const tags = book.tags.length > 0 ? ` [${book.tags.join(', ')}]` : '';
  const author = book.author ? ` — ${book.author}` : '';
  return `${book.id}  ${book.title}${author} (${book.chapterCount} ch, ${book.wordCount} words, ${formatBytes(book.fileSizeBytes)})${tags}`;
}

function formatSyncProgress(job: SyncJob): string {
  const base = `[${job.status}] ${job.fetchedChapters}/${job.totalChapters} chapters`;
  const failedPart = job.failedChapters > 0 ? ` (failed: ${job.failedChapters})` : '';
  return `${base}${failedPart}`;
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
    .option('--sort <sort>', 'Sort order (updated_desc|created_desc|title_asc|last_read_desc)', parseBookSort)
    .option('--limit <n>', 'Page size (1-100)', (v) => parsePositiveInt(v, '--limit'))
    .option('--offset <n>', 'Offset (>= 0)', (v) => parsePositiveInt(v, '--offset'))
    .action(
      async (opts: {
        q?: string;
        title?: string;
        author?: string;
        tag?: string;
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
    .command('sync <url>')
    .description('Start a sync job from a book source URL')
    .option('--source <id>', 'Source ID override')
    .option('--title <title>', 'Book title override')
    .option('--author <author>', 'Author override')
    .option('--tags <a,b>', 'Comma-separated tags')
    .option('--book-id <uuid>', 'Existing book ID to update')
    .option('--max-chapters <n>', 'Maximum chapters to fetch', (v) => parsePositiveInt(v, '--max-chapters'))
    .option('--watch', 'Poll sync job progress every 2 seconds until completion')
    .action(
      async (
        url: string,
        opts: {
          source?: string;
          title?: string;
          author?: string;
          tags?: string;
          bookId?: string;
          maxChapters?: number;
          watch?: boolean;
        },
      ) => {
        const globals = getGlobals();
        const client = createApiClientFromGlobals(globals, deps);

        let job = await client.createSyncJob({
          url,
          sourceId: opts.source,
          title: opts.title,
          author: opts.author,
          tags: parseTagsCsv(opts.tags),
          bookId: opts.bookId,
          maxChapters: opts.maxChapters,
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
          if (job.errorMessage) {
            errOut(`Error: ${job.errorMessage}`);
          }
        }

        if (job.status === 'failed' || job.status === 'cancelled') {
          process.exitCode = 1;
        }
      },
    );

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
