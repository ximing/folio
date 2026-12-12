import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@folio/dto';
import { FolioApiError } from '../api-client.js';
import { parseBatchFileLines, runCli } from '../cli.js';
import { discoverUploadFiles, executeUpload, parseTagsCsv } from '../upload.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'folio-cli-up-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeBook(title: string, id = 'book-1'): Book {
  return {
    id,
    userId: '11111111-1111-4111-8111-111111111111',
    title,
    author: '',
    description: null,
    format: 'txt',
    visibility: 'private',
    fileSizeBytes: 100,
    wordCount: 20,
    chapterCount: 1,
    contentSha256: 'sha',
    originalFilename: `${title}.txt`,
    coverKey: null,
    coverUrl: null,
    tags: [],
    category: null,
    rawCategory: null,
    categoryLocked: false,
    serialStatus: 'unknown',
    missingChapterCount: 0,
    sourceId: null,
    sourceUrl: null,
    lastSyncedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('upload discovery and batch execution', () => {
  it('recursively discovers .txt files while skipping hidden files, hidden dirs, and non-txt files', async () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, 'sci-fi', 'nested'), { recursive: true });
    mkdirSync(path.join(root, '.hidden-dir'), { recursive: true });

    writeFileSync(path.join(root, 'alpha.txt'), 'alpha');
    writeFileSync(path.join(root, 'README.md'), 'ignore me');
    writeFileSync(path.join(root, '.DS_Store'), 'ignore hidden');
    writeFileSync(path.join(root, '.secret.txt'), 'ignore hidden txt');
    writeFileSync(path.join(root, '.hidden-dir', 'hidden-book.txt'), 'ignore hidden dir');
    writeFileSync(path.join(root, 'sci-fi', 'dune.TXT'), 'dune');
    writeFileSync(path.join(root, 'sci-fi', 'cover.jpg'), 'not a txt');
    writeFileSync(path.join(root, 'sci-fi', 'nested', 'foundation.txt'), 'foundation');

    const discovered = await discoverUploadFiles(root);
    expect(discovered.isDirectory).toBe(true);
    expect(discovered.files).toEqual([
      path.join(root, 'alpha.txt'),
      path.join(root, 'sci-fi', 'dune.TXT'),
      path.join(root, 'sci-fi', 'nested', 'foundation.txt'),
    ]);
  });

  it('rejects --title and --cover on directory uploads', async () => {
    const root = makeTempDir();
    writeFileSync(path.join(root, 'one.txt'), 'text');
    const coverPath = path.join(root, 'cover.png');
    writeFileSync(coverPath, 'png');

    const mockClient = {
      uploadBook: vi.fn(async () => makeBook('one')),
    };

    await expect(
      executeUpload({
        client: mockClient,
        targetPath: root,
        title: 'Single Title',
      }),
    ).rejects.toThrow(/--title/);

    await expect(
      executeUpload({
        client: mockClient,
        targetPath: root,
        coverPath,
      }),
    ).rejects.toThrow(/--cover/);
  });

  it('counts uploaded, skipped (409), and failed items when --continue-on-error is enabled', async () => {
    const root = makeTempDir();
    writeFileSync(path.join(root, 'a.txt'), 'a');
    writeFileSync(path.join(root, 'b.txt'), 'b');
    writeFileSync(path.join(root, 'c.txt'), 'c');

    const uploadBook = vi.fn(async ({ filePath }: { filePath: string }) => {
      if (filePath.endsWith('a.txt')) return makeBook('A', 'id-a');
      if (filePath.endsWith('b.txt')) {
        throw new FolioApiError(409, 'DUPLICATE_BOOK', 'Already exists');
      }
      throw new FolioApiError(500, 'INTERNAL_ERROR', 'Disk full');
    });

    const summary = await executeUpload({
      client: { uploadBook },
      targetPath: root,
      onDuplicate: 'error',
      continueOnError: true,
    });

    expect(summary.total).toBe(3);
    expect(summary.uploaded).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.results.map((r) => r.status)).toEqual(['uploaded', 'skipped', 'failed']);
  });

  it('stops on first error when continueOnError is false', async () => {
    const root = makeTempDir();
    writeFileSync(path.join(root, 'a.txt'), 'a');
    writeFileSync(path.join(root, 'b.txt'), 'b');

    const uploadBook = vi.fn(async () => {
      throw new FolioApiError(409, 'DUPLICATE_BOOK', 'Duplicate');
    });

    const summary = await executeUpload({
      client: { uploadBook },
      targetPath: root,
      continueOnError: false,
    });

    expect(uploadBook).toHaveBeenCalledTimes(1);
    expect(summary.total).toBe(2);
    expect(summary.uploaded).toBe(0);
    expect(summary.skipped).toBe(0);
    expect(summary.failed).toBe(1);
  });

  it('parses and deduplicates comma-separated tags', () => {
    expect(parseTagsCsv('sci-fi, Classic, sci-fi ,  ,wuxia')).toEqual([
      'sci-fi',
      'Classic',
      'wuxia',
    ]);
    expect(parseTagsCsv('  ')).toBeUndefined();
  });

  it('runs folio source sync --watch until completion via CLI', async () => {
    const jobBase = {
      id: '44444444-4444-4444-8444-444444444444',
      userId: '11111111-1111-4111-8111-111111111111',
      bookId: null as string | null,
      batchId: null as string | null,
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      sourceUrl: 'https://source.example.com/book/99',
      title: 'Test Novel',
      author: 'Author',
      tags: [],
      status: 'pending' as 'pending' | 'running' | 'completed',
      duplicatePolicy: 'upgrade_if_better' as const,
      maxChapters: null as number | null,
      totalChapters: 10,
      fetchedChapters: 0,
      failedChapters: 0,
      attemptCount: 0,
      maxRetries: 3,
      nextRetryAt: null as string | null,
      errorCode: null,
      errorMessage: null,
      errorSnippet: null,
      skippedReason: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      finishedAt: null,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(jobBase), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ...jobBase, status: 'running', fetchedChapters: 5 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...jobBase,
            status: 'completed',
            fetchedChapters: 10,
            bookId: '55555555-5555-4555-8555-555555555555',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const outLines: string[] = [];
    const errLines: string[] = [];

    await runCli(
      [
        'node',
        'folio',
        '--url',
        'https://folio.example.com',
        '--key',
        'flo_watch_key_1234',
        'source',
        'sync',
        'https://source.example.com/book/99',
        '--watch',
      ],
      {
        fetchImpl: fetchMock,
        pollIntervalMs: 1,
        stdout: (line) => outLines.push(line),
        stderr: (line) => errLines.push(line),
      },
    );

    expect(errLines).toEqual([]);
    expect(outLines.join('\n')).toContain('[pending] 0/10 chapters');
    expect(outLines.join('\n')).toContain('[running] 5/10 chapters');
    expect(outLines.join('\n')).toContain('[completed] 10/10 chapters');
    expect(outLines.join('\n')).toContain('55555555-5555-4555-8555-555555555555');
  });

  it('parses batch file lines supporting URLs, Title, Title\\tAuthor, Title  Author, and ignoring # comments', () => {
    const content = [
      '# comment line',
      '',
      'https://example.com/book/1',
      '诡秘之主\t爱潜水的乌贼',
      '凡人修仙传  忘语',
      '雪中悍刀行',
    ].join('\n');

    const items = parseBatchFileLines(content, {
      category: '玄幻奇幻',
      duplicatePolicy: 'skip_existing',
    });

    expect(items).toEqual([
      { url: 'https://example.com/book/1', category: '玄幻奇幻', duplicatePolicy: 'skip_existing' },
      { title: '诡秘之主', author: '爱潜水的乌贼', category: '玄幻奇幻', duplicatePolicy: 'skip_existing' },
      { title: '凡人修仙传', author: '忘语', category: '玄幻奇幻', duplicatePolicy: 'skip_existing' },
      { title: '雪中悍刀行', category: '玄幻奇幻', duplicatePolicy: 'skip_existing' },
    ]);
  });

  it('supports folio list --category --status and folio source sync --file / jobs / retry / failures', async () => {
    const dir = makeTempDir();
    const batchFile = path.join(dir, 'books.txt');
    writeFileSync(
      batchFile,
      '# my list\nhttps://source.example.com/book/1\n诡秘之主\t爱潜水的乌贼\n',
      'utf8',
    );

    const bookWithMeta: Book = {
      ...makeBook('诡秘之主', 'book-99'),
      author: '爱潜水的乌贼',
      category: '玄幻奇幻',
      serialStatus: 'completed',
      missingChapterCount: 2,
    };

    const jobSample = {
      id: 'job-1',
      userId: '11111111-1111-4111-8111-111111111111',
      bookId: 'book-99',
      batchId: 'batch-1',
      sourceId: 'biquge',
      sourceName: '笔趣阁',
      sourceUrl: 'https://source.example.com/book/1',
      title: '诡秘之主',
      author: '爱潜水的乌贼',
      tags: [],
      status: 'partial_completed' as const,
      duplicatePolicy: 'upgrade_if_better' as const,
      maxChapters: null,
      totalChapters: 100,
      fetchedChapters: 98,
      failedChapters: 2,
      attemptCount: 1,
      maxRetries: 3,
      nextRetryAt: null,
      errorCode: 'http_5xx' as const,
      errorMessage: null,
      errorSnippet: null,
      skippedReason: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      finishedAt: null,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. folio list --category 玄幻奇幻 --status completed
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [bookWithMeta], total: 1, limit: 24, offset: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      // 2. folio source sync --file
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'batch-1',
            userId: '11111111-1111-4111-8111-111111111111',
            name: null,
            totalItems: 2,
            queuedCount: 1,
            pendingCount: 1,
            runningCount: 0,
            completedCount: 0,
            partialCount: 0,
            failedCount: 0,
            skippedCount: 0,
            unresolvedItems: [{ title: '诡秘之主', author: '爱潜水的乌贼', reason: 'no source' }],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            jobs: [jobSample],
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      // 3. folio source jobs --status partial_completed --page 1 --page-size 10
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [jobSample], total: 1, page: 1, pageSize: 10 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      // 4. folio source retry job-1 --mode failed_chapters_only
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...jobSample, status: 'pending' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      // 5. folio source failures job-1
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                id: 1,
                jobId: 'job-1',
                bookId: 'book-99',
                chapterIndex: 9,
                chapterTitle: '第十章',
                chapterUrl: 'https://source.example.com/c/10',
                errorMessage: 'HTTP 503',
                attempts: 2,
                resolvedAt: null,
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const baseArgs = ['node', 'folio', '--url', 'https://folio.example.com', '--key', 'flo_test'];

    // 1. list
    const listOut: string[] = [];
    await runCli([...baseArgs, 'list', '--category', '玄幻奇幻', '--status', 'completed'], {
      fetchImpl: fetchMock,
      stdout: (l) => listOut.push(l),
      stderr: () => {},
    });
    expect(listOut.join('\n')).toContain('{玄幻奇幻}');
    expect(listOut.join('\n')).toContain('[missing: 2 ch]');

    // 2. source sync --file
    const batchOut: string[] = [];
    const batchErr: string[] = [];
    await runCli([...baseArgs, 'source', 'sync', '--file', batchFile, '--duplicate-policy', 'skip_existing'], {
      fetchImpl: fetchMock,
      stdout: (l) => batchOut.push(l),
      stderr: (l) => batchErr.push(l),
    });
    expect(batchOut.join('\n')).toContain('queued=1, unresolved=1');
    expect(batchErr.join('\n')).toContain('unresolved: 诡秘之主 — 爱潜水的乌贼 (no source)');

    // 3. source jobs
    const jobsOut: string[] = [];
    await runCli([...baseArgs, 'source', 'jobs', '--status', 'partial_completed', '--page', '1', '--page-size', '10'], {
      fetchImpl: fetchMock,
      stdout: (l) => jobsOut.push(l),
      stderr: () => {},
    });
    expect(jobsOut.join('\n')).toContain('[partial_completed]');
    expect(jobsOut.join('\n')).toContain('Showing 1 of 1 (page=1, pageSize=10)');

    // 4. source retry
    const retryOut: string[] = [];
    await runCli([...baseArgs, 'source', 'retry', 'job-1', '--mode', 'failed_chapters_only'], {
      fetchImpl: fetchMock,
      stdout: (l) => retryOut.push(l),
      stderr: () => {},
    });
    expect(retryOut.join('\n')).toContain('Sync job retried: job-1');
    expect(retryOut.join('\n')).toContain('Mode:   failed_chapters_only');

    // 5. source failures
    const failOut: string[] = [];
    await runCli([...baseArgs, 'source', 'failures', 'job-1'], {
      fetchImpl: fetchMock,
      stdout: (l) => failOut.push(l),
      stderr: () => {},
    });
    expect(failOut.join('\n')).toContain('#10 第十章 (attempts: 2) — HTTP 503');
  });
});
