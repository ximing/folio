import { installTestSources } from '../testkit/sources.js';
import type {
  Book,
  BookDetail,
  BookListResponse,
  CategoryCount,
  ChapterDetail,
  ChapterListResponse,
  DedupBooksResponse,
  InBookSearchResponse,
  ReadingProgress,
  TagCount,
} from '@folio/dto';
import { assembleTxtWithChapters } from '@folio/source-engine';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import iconv from 'iconv-lite';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { bookBlobCleanup, bookChapters, books } from '../db/schema.js';
import * as store from '../storage/book-store.js';
import { runBlobCleanup } from '../storage/blob-cleanup.js';
import { closeIsolatedDb, connectIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';
import { getBookChapter, ingestNormalizedBook } from './books.service.js';

const isoCtx = inject('isolatedDb');
const runDb = isoCtx.available ? describe : describe.skip;

function buildMultipart(parts: Array<{
  name: string;
  value: string | Buffer;
  filename?: string;
  contentType?: string;
}>): { payload: Buffer; contentType: string } {
  const boundary = `----FolioTestBoundary${Date.now()}${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if (part.filename) {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n`,
        ),
      );
      chunks.push(
        Buffer.from(`Content-Type: ${part.contentType ?? 'application/octet-stream'}\r\n\r\n`),
      );
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${part.name}"\r\n\r\n`));
    }
    chunks.push(typeof part.value === 'string' ? Buffer.from(part.value, 'utf8') : part.value);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

runDb('Books, TXT ingestion, search, chapters, progress & isolation (real PG)', () => {
  let iso: IsolatedDb;
  let app: FastifyInstance;
  let tempDataDir: string;
  let prevDataDir: string;

  let tokenA: string;
  let userAId: string;
  let tokenB: string;

  async function localPath(bookId: string) {
    const [row] = await iso.db.select().from(books).where(eq(books.id, bookId));
    expect(row).toMatchObject({
      storageDriver: 'local',
      storageEncoding: 'plain',
      storedSizeBytes: row!.fileSizeBytes,
    });
    const file = path.join(tempDataDir, row!.fileRelPath);
    const index = JSON.parse(await readFile(path.join(path.dirname(file), 'chapters.json'), 'utf8'));
    expect(index.v).toBe(1);
    expect(index.chapters).toHaveLength(row!.chapterCount);
    expect(await iso.db.select().from(bookChapters).where(eq(bookChapters.bookId, bookId))).toEqual([]);
    return file;
  }

  beforeAll(async () => {
    iso = connectIsolatedDb(isoCtx.schemaName!);
    tempDataDir = await mkdtemp(path.join(os.tmpdir(), 'folio-books-test-'));
    prevDataDir = config.DATA_DIR;
    (config as { DATA_DIR: string }).DATA_DIR = tempDataDir;
    await installTestSources(tempDataDir);

    app = await buildApp({ db: iso.db });

    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `reader-a-${Date.now()}@example.com`, password: 'password1234' },
    });
    const bodyA = regA.json<{ accessToken: string; user: { id: string } }>();
    tokenA = bodyA.accessToken;
    userAId = bodyA.user.id;

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `reader-b-${Date.now()}@example.com`, password: 'password1234' },
    });
    tokenB = regB.json<{ accessToken: string }>().accessToken;
  });

  afterAll(async () => {
    await app.close();
    setDb(null);
    (config as { DATA_DIR: string }).DATA_DIR = prevDataDir;
    await rm(tempDataDir, { recursive: true, force: true });
    await closeIsolatedDb(iso);
  });

  it('uploads UTF-8 & GBK novels, handles duplicates, searches metadata & tags, reads chapters, progress & download, and isolates users', async () => {
    const novelUtf8 = [
      '第一章 离乡',
      '王林推开木门，望着远处的群山，心中立下誓言，定要踏上修仙之路。',
      '',
      '第二章 入门',
      '恒岳派山门巍峨耸立，云雾缭绕。王林通过考验，正式成为外门弟子。',
      '',
      '第三章 灵珠',
      '一颗神秘的天逆珠悄然融入王林体内，改变了他的命运。',
    ].join('\n');

    // 1. Upload UTF-8 novel with repeated `tags` form fields (CLI style)
    const mp1 = buildMultipart([
      {
        name: 'file',
        value: Buffer.from(novelUtf8, 'utf8'),
        filename: '《仙逆》作者：耳根.txt',
        contentType: 'text/plain',
      },
      { name: 'tags', value: '玄幻' },
      { name: 'tags', value: '修仙' },
    ]);

    const uploadRes = await app.inject({
      method: 'POST',
      url: '/api/books/upload',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': mp1.contentType,
      },
      payload: mp1.payload,
    });
    expect(uploadRes.statusCode).toBe(201);
    const book1 = uploadRes.json<Book>();
    expect(book1.title).toBe('仙逆');
    expect(book1.author).toBe('耳根');
    expect(book1.chapterCount).toBe(3);
    expect(book1.tags.sort()).toEqual(['修仙', '玄幻'].sort());

    const initialPath = await localPath(book1.id);

    // 2. Duplicate upload with default onDuplicate=error -> 409 DUPLICATE_BOOK
    const dupErr = await app.inject({
      method: 'POST',
      url: '/api/books/upload',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': mp1.contentType,
      },
      payload: mp1.payload,
    });
    expect(dupErr.statusCode).toBe(409);
    expect(dupErr.json<{ error: { code: string } }>().error.code).toBe('DUPLICATE_BOOK');

    // Duplicate with onDuplicate=replace updates existing book
    const mpReplace = buildMultipart([
      {
        name: 'file',
        value: Buffer.from(novelUtf8, 'utf8'),
        filename: 'xianni.txt',
        contentType: 'text/plain',
      },
      { name: 'description', value: '经典仙侠作品' },
      { name: 'onDuplicate', value: 'replace' },
    ]);
    const replaceRes = await app.inject({
      method: 'POST',
      url: '/api/books/upload',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': mpReplace.contentType,
      },
      payload: mpReplace.payload,
    });
    expect(replaceRes.statusCode).toBe(201);
    expect(replaceRes.json<Book>().id).toBe(book1.id);
    expect(replaceRes.json<Book>().description).toBe('经典仙侠作品');

    // 3. Upload a GBK-encoded second novel with JSON tags
    const novelGbkText = [
      '第一章 绯红',
      '痛！好痛！头好痛！周明瑞从睡梦中惊醒，发现自己穿越到了克莱恩的身体里。',
      '',
      '第二章 占卜',
      '灰雾之上，神秘的塔罗会悄然开启，愚者先生注视着青铜长桌。',
    ].join('\n');
    const mpGbk = buildMultipart([
      {
        name: 'file',
        value: iconv.encode(novelGbkText, 'gbk'),
        filename: '诡秘之主 - 爱潜水的乌贼.txt',
        contentType: 'text/plain',
      },
      { name: 'tags', value: '["玄幻","克苏鲁"]' },
    ]);
    const uploadGbkRes = await app.inject({
      method: 'POST',
      url: '/api/books/upload',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': mpGbk.contentType,
      },
      payload: mpGbk.payload,
    });
    expect(uploadGbkRes.statusCode).toBe(201);
    const book2 = uploadGbkRes.json<Book>();
    expect(book2.title).toBe('诡秘之主');
    expect(book2.author).toBe('爱潜水的乌贼');
    expect(book2.chapterCount).toBe(2);

    // 4. Metadata search & multi-tag AND filtering
    const listAll = await app.inject({
      method: 'GET',
      url: '/api/books',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(listAll.statusCode).toBe(200);
    expect(listAll.json<BookListResponse>().total).toBe(2);

    const searchQ = await app.inject({
      method: 'GET',
      url: '/api/books?q=乌贼',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(searchQ.json<BookListResponse>().items.map((b) => b.id)).toEqual([book2.id]);

    const searchTagAnd = await app.inject({
      method: 'GET',
      url: '/api/books?tags=玄幻,修仙',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(searchTagAnd.json<BookListResponse>().items.map((b) => b.id)).toEqual([book1.id]);

    const tagsRes = await app.inject({
      method: 'GET',
      url: '/api/books/tags',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(tagsRes.statusCode).toBe(200);
    const tagList = tagsRes.json<{ tags: TagCount[] }>().tags;
    expect(tagList.find((t) => t.name === '玄幻')?.count).toBe(2);
    expect(tagList.find((t) => t.name === '修仙')?.count).toBe(1);

    // 5. Chapters list & pread chapter detail
    const chListRes = await app.inject({
      method: 'GET',
      url: `/api/books/${book2.id}/chapters`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(chListRes.statusCode).toBe(200);
    expect(chListRes.json<ChapterListResponse>().total).toBe(2);

    const ch1Res = await app.inject({
      method: 'GET',
      url: `/api/books/${book2.id}/chapters/1`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(ch1Res.statusCode).toBe(200);
    const ch1 = ch1Res.json<ChapterDetail>();
    expect(ch1.title).toBe('第二章 占卜');
    expect(ch1.content).toContain('塔罗会');
    expect(ch1.prevIndex).toBe(0);
    expect(ch1.nextIndex).toBeNull();
    expect(ch1.totalChapters).toBe(2);

    // 6. In-book full-text search
    const inBookRes = await app.inject({
      method: 'GET',
      url: `/api/books/${book1.id}/search?q=${encodeURIComponent('王林')}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(inBookRes.statusCode).toBe(200);
    const searchData = inBookRes.json<InBookSearchResponse>();
    expect(searchData.totalMatches).toBe(3);
    expect(searchData.matches).toHaveLength(3);

    // 7. Reading progress + last_read_desc sort
    const progRes = await app.inject({
      method: 'PUT',
      url: `/api/books/${book1.id}/progress`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { chapterIndex: 2, scrollRatio: 0.42, paragraphIndex: 0, paragraphOffset: 2 },
    });
    expect(progRes.statusCode).toBe(200);
    expect(progRes.json<ReadingProgress>()).toMatchObject({
      chapterIndex: 2,
      scrollRatio: 0.42,
    });

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/books/${book1.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(detailRes.json<Book>().readingProgress).toMatchObject({
      chapterIndex: 2, paragraphIndex: 0, paragraphOffset: 2,
    });
    // An older reader has no source anchor. It must not inherit a previous location.
    const legacy = await app.inject({
      method: 'PUT',
      url: '/api/books/' + book1.id + '/progress',
      headers: { authorization: 'Bearer ' + tokenA },
      payload: { chapterIndex: 2, scrollRatio: 0.54 },
    });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).not.toHaveProperty('paragraphIndex');
    expect(legacy.json()).not.toHaveProperty('paragraphOffset');

    const lastReadSort = await app.inject({
      method: 'GET',
      url: '/api/books?sort=last_read_desc',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(lastReadSort.json<BookListResponse>().items[0]?.id).toBe(book1.id);

    // 8. Download streams UTF-8 content with Content-Disposition
    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/books/${book2.id}/download`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers['content-disposition']).toContain('attachment;');
    expect(dlRes.body).toContain('塔罗会');
    expect(dlRes.headers['accept-ranges']).toBe('bytes');
    const etag = '"' + book2.contentSha256 + '"';
    expect(dlRes.headers.etag).toBe(etag);
    const bytes = dlRes.rawPayload;
    const download = (range: string, validator = etag) => app.inject({
      method: 'GET',
      url: '/api/books/' + book2.id + '/download',
      headers: { authorization: 'Bearer ' + tokenA, range, 'if-range': validator },
    });
    const tail = await download('bytes=7-');
    expect(tail.statusCode).toBe(206);
    expect(tail.headers['content-range']).toBe('bytes 7-' + (bytes.length - 1) + '/' + bytes.length);
    expect(tail.headers['content-length']).toBe(String(bytes.length - 7));
    expect(tail.rawPayload).toEqual(bytes.subarray(7));
    const head = await download('bytes=0-6');
    expect(Buffer.concat([head.rawPayload, tail.rawPayload])).toEqual(bytes);
    expect((await download('bytes=-6')).rawPayload).toEqual(bytes.subarray(-6));
    const stale = await download('bytes=7-', '"stale"');
    expect(stale.statusCode).toBe(200);
    expect(stale.rawPayload).toEqual(bytes);
    const invalid = await download('bytes=' + bytes.length + '-');
    expect(invalid.statusCode).toBe(416);
    expect(invalid.headers['content-range']).toBe('bytes */' + bytes.length);


    // 9. PATCH metadata, tags, category & serialStatus + GET /api/books/categories
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/books/${book1.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        title: '仙逆（精校版）',
        tags: ['仙侠', '经典'],
        category: '仙侠修真',
        serialStatus: 'completed',
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const patchedBook = patchRes.json<Book>();
    expect(patchedBook.title).toBe('仙逆（精校版）');
    expect(patchedBook.tags.sort()).toEqual(['仙侠', '经典'].sort());
    expect(patchedBook.category).toBe('仙侠修真');
    expect(patchedBook.categoryLocked).toBe(true);
    expect(patchedBook.serialStatus).toBe('completed');

    const categoriesRes = await app.inject({
      method: 'GET',
      url: '/api/books/categories',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(categoriesRes.statusCode).toBe(200);
    const categoryItems = categoriesRes.json<{ items: CategoryCount[] }>().items;
    expect(categoryItems.find((c) => c.category === '仙侠修真')?.count).toBe(1);
    expect(categoryItems.find((c) => c.category === 'uncategorized')?.count).toBe(1);

    // 10. Multi-user isolation: User B gets 404 on User A's book & sees empty list
    const listB = await app.inject({
      method: 'GET',
      url: '/api/books',
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(listB.json<BookListResponse>().total).toBe(0);

    for (const reqSpec of [
      { method: 'GET' as const, url: `/api/books/${book1.id}` },
      { method: 'GET' as const, url: `/api/books/${book1.id}/chapters` },
      { method: 'GET' as const, url: `/api/books/${book1.id}/chapters/0` },
      { method: 'GET' as const, url: `/api/books/${book1.id}/search?q=王林` },
      { method: 'GET' as const, url: `/api/books/${book1.id}/download` },
      { method: 'PATCH' as const, url: `/api/books/${book1.id}`, payload: { title: 'hack' } },
      { method: 'PUT' as const, url: `/api/books/${book1.id}/progress`, payload: { chapterIndex: 0 } },
      { method: 'DELETE' as const, url: `/api/books/${book1.id}` },
    ]) {
      const r = await app.inject({
        ...reqSpec,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect(r.statusCode).toBe(404);
    }

    // 11. Cover confirm rejects keys from another user/book
    const badCover = await app.inject({
      method: 'POST',
      url: `/api/books/${book1.id}/cover/confirm`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { key: `covers/${userAId}/${book2.id}/11111111-1111-4111-8111-111111111111.jpg` },
    });
    expect(badCover.statusCode).toBe(400);

    // 12. Reusable ingestNormalizedBook helper for Wave 2 sync worker (create + update existingBookId)
    const synced = await ingestNormalizedBook({
      userId: userAId,
      title: '同步测试小说',
      author: '测试作者',
      tags: ['同步'],
      utf8Content: '第一章 开始\n这是第一章内容。\n\n第二章 继续\n这是第二章内容。',
      sourceId: 'demo-source',
      sourceUrl: 'https://example.com/book/1',
    });
    expect(synced.chapterCount).toBe(2);
    expect(synced.lastSyncedAt).toBeTruthy();
    const syncPath = await localPath(synced.id);

    const resynced = await ingestNormalizedBook({
      userId: userAId,
      existingBookId: synced.id,
      utf8Content:
        '第一章 开始\n这是第一章内容。\n\n第二章 继续\n这是第二章内容。\n\n第三章 更新\n新增章节。',
      sourceId: 'demo-source',
      sourceUrl: 'https://example.com/book/1',
    });
    expect(resynced.id).toBe(synced.id);
    expect(resynced.chapterCount).toBe(3);
    expect(await localPath(resynced.id)).not.toBe(syncPath);

    // 13. DELETE removes DB row and local disk file
    const diskPath = await localPath(book1.id);
    expect(diskPath).not.toBe(initialPath);
    expect(existsSync(diskPath)).toBe(true);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/books/${book1.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(delRes.statusCode).toBe(204);
    expect(existsSync(diskPath)).toBe(false);
  });

  it('reads legacy PG chapters and retires them on the first replacement', async () => {
    const utf8Content = '旧书唯一正文，来自历史书库。';
    const book = await ingestNormalizedBook({ userId: userAId, utf8Content });
    const current = await localPath(book.id);
    const fileRelPath = `books/${userAId}/${book.id}/book.txt`;
    await rename(current, path.join(tempDataDir, fileRelPath));
    await iso.db.update(books).set({ fileRelPath, storedSizeBytes: 0 }).where(eq(books.id, book.id));
    const chapter = {
      chapterIndex: 0, title: '旧标题', byteOffset: 0, byteLength: Buffer.byteLength(utf8Content),
      wordCount: book.wordCount,
    };
    await iso.db.insert(bookChapters).values({ ...chapter, bookId: book.id });
    expect(await getBookChapter(userAId, book.id, 0)).toMatchObject({
      title: chapter.title, content: utf8Content,
    });
    const replacement = await ingestNormalizedBook({
      userId: userAId,
      existingBookId: book.id,
      utf8Content,
      explicitChapters: [{ ...chapter, title: '新标题' }],
    });
    expect(replacement.contentSha256).toBe(book.contentSha256);
    await localPath(book.id);
    expect((await getBookChapter(userAId, book.id, 0)).title).toBe('新标题');
  });

  it('keeps the previous revision readable when the database rejects replacement', async () => {
    const utf8Content = '这段正文不应被回滚的更新覆盖。';
    const book = await ingestNormalizedBook({ userId: userAId, utf8Content });
    const previous = await localPath(book.id);
    await expect(ingestNormalizedBook({
      userId: userAId,
      existingBookId: book.id,
      utf8Content: '未发布的正文。',
      sourceId: 'x'.repeat(65), // exceeds varchar(64) after the blobs have been written
    })).rejects.toThrow();
    expect(await localPath(book.id)).toBe(previous);
    expect((await getBookChapter(userAId, book.id, 0)).content).toBe(utf8Content);
    const pending = await iso.db.select().from(bookBlobCleanup).where(eq(bookBlobCleanup.bookId, book.id));
    expect(pending).toHaveLength(1);
    expect(path.join(tempDataDir, pending[0]!.fileRelPath)).not.toBe(previous);
  });

  it('rejects a stale writer and cleans up only unpublished or retired revisions', async () => {
    const book = await ingestNormalizedBook({ userId: userAId, utf8Content: '最初的章节。' });
    const target = { userId: userAId, existingBookId: book.id };
    const winner = '先完成的更新。';
    const write = store.writeBookBlobs;
    const slow = vi.spyOn(store, 'writeBookBlobs').mockImplementationOnce(async (input) => {
      const staged = await write(input);
      await ingestNormalizedBook({ ...target, utf8Content: winner });
      return staged;
    });
    try {
      await expect(ingestNormalizedBook({ ...target, utf8Content: '已经过时的章节。' }))
        .rejects.toMatchObject({ code: 'BOOK_CHANGED', status: 409 });
    } finally {
      slow.mockRestore();
    }
    const cleanup = await iso.db.update(bookBlobCleanup).set({ runAfter: new Date(0) })
      .where(eq(bookBlobCleanup.bookId, book.id)).returning();
    expect(cleanup).toHaveLength(2);
    for (const job of cleanup) {
      await runBlobCleanup(job.id);
      expect(existsSync(path.join(tempDataDir, job.fileRelPath))).toBe(false);
    }
    expect((await getBookChapter(userAId, book.id, 0)).content).toBe(winner);
  });

  it('uses explicitChapters verbatim in ingestNormalizedBook without regex re-splitting inner fake headings', async () => {
    const assembled = assembleTxtWithChapters('庆余年', '猫腻', [
      {
        index: 0,
        title: '第1章 楔子 一块黑布',
        url: 'https://www.zeta.test/book/1/1.html',
        content: '少年翻开旧书，上面写着：\n\n第一章 故事会\n\n第二章 假标题\n\n真正的故事才刚开始。',
        status: 'fetched',
      },
      {
        index: 1,
        title: '第2章 澹州海风',
        url: 'https://www.zeta.test/book/1/2.html',
        content: '海风吹过窗棂。\n\n序章 幻觉\n\n一切平静如常。',
        status: 'fetched',
      },
    ]);

    const book = await ingestNormalizedBook({
      userId: userAId,
      title: '庆余年',
      author: '猫腻',
      utf8Content: assembled.txtContent,
      explicitChapters: assembled.chapters,
      sourceId: 'zeta',
      sourceUrl: 'https://www.zeta.test/book/1/',
    });

    expect(book.chapterCount).toBe(2);

    const chaptersRes = await app.inject({
      method: 'GET',
      url: `/api/books/${book.id}/chapters`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(chaptersRes.statusCode).toBe(200);
    const listBody = chaptersRes.json<ChapterListResponse>();
    expect(listBody.total).toBe(2);
    expect(listBody.chapters.map((c) => c.title)).toEqual([
      '第1章 楔子 一块黑布',
      '第2章 澹州海风',
    ]);

    const ch0Res = await app.inject({
      method: 'GET',
      url: `/api/books/${book.id}/chapters/0`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(ch0Res.statusCode).toBe(200);
    const ch0 = ch0Res.json<ChapterDetail>();
    expect(ch0.title).toBe('第1章 楔子 一块黑布');
    expect(ch0.content).toBe(
      '第1章 楔子 一块黑布\n\n少年翻开旧书，上面写着：\n\n第一章 故事会\n\n第二章 假标题\n\n真正的故事才刚开始。',
    );
    expect(ch0.nextIndex).toBe(1);
    expect(ch0.totalChapters).toBe(2);

    const ch1Res = await app.inject({
      method: 'GET',
      url: `/api/books/${book.id}/chapters/1`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(ch1Res.statusCode).toBe(200);
    const ch1 = ch1Res.json<ChapterDetail>();
    expect(ch1.title).toBe('第2章 澹州海风');
    expect(ch1.content).toBe('第2章 澹州海风\n\n海风吹过窗棂。\n\n序章 幻觉\n\n一切平静如常。');
    expect(ch1.prevIndex).toBe(0);
    expect(ch1.nextIndex).toBeNull();
  });

  it('deduplicates near-duplicate alias books on ingest and merges existing near-duplicates via POST /api/books/dedup', async () => {
    function makeNovelProse(seed: number, length: number): string {
      const chars: string[] = [];
      let state = (seed * 2654435761) >>> 0;
      for (let i = 0; i < length; i += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        chars.push(String.fromCharCode(0x4e00 + (state % 2800)));
      }
      return chars.join('');
    }

    const body1 = makeNovelProse(101, 2500);
    const body2 = makeNovelProse(102, 2500);

    // 1. Ingest original book: 医胥叶凡唐若雪
    const primary = await ingestNormalizedBook({
      userId: userAId,
      title: '医胥叶凡唐若雪',
      author: '一起成功',
      utf8Content: `书名：医胥叶凡唐若雪\n作者：一起成功\n\n第一章 初入唐家\n${body1}\n\n第二章 医道惊人\n${body2}`,
      sourceId: 'zeta',
      sourceName: '己站',
      sourceUrl: 'https://www.zeta.test/book/yixu-1/',
      onDuplicate: 'replace',
    });
    expect(primary.chapterCount).toBe(2);

    // 2. Near-duplicate retitled alias (王胥叶凡唐若雪) with identical prose merges into primary without creating a new row
    const mergedTitleAlias = await ingestNormalizedBook({
      userId: userAId,
      title: '王胥叶凡唐若雪',
      author: '一起成功',
      utf8Content: `书名：王胥叶凡唐若雪\n作者：一起成功\n\n第1章 初遇\n${body1}\n\n第2章 逆袭\n${body2}`,
      sourceId: 'alpha',
      sourceName: '甲站',
      sourceUrl: 'https://www.alpha.test/book/wangxu-1/',
      onDuplicate: 'replace',
    });
    expect(mergedTitleAlias.id).toBe(primary.id);

    // 3. Same prose with DIFFERENT upstream author string (锤子5920 vs 炎黄暴君) also merges into primary
    const mergedAuthorAlias = await ingestNormalizedBook({
      userId: userAId,
      title: '为了炎黄',
      author: '炎黄暴君',
      utf8Content: `书名：为了炎黄\n作者：炎黄暴君\n\n第一章 启程\n${body1}\n\n第二章 征途\n${body2}`,
      sourceId: 'gamma',
      sourceName: '丙站',
      sourceUrl: 'https://www.gamma.test/1/yanhuang/',
      onDuplicate: 'replace',
    });
    expect(mergedAuthorAlias.id).toBe(primary.id);

    // Verify all 3 source URLs are linked to the single primary book
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/books/${primary.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json<BookDetail>();
    expect(detail.sources.map((s) => s.sourceUrl).sort()).toEqual([
      'https://www.alpha.test/book/wangxu-1/',
      'https://www.gamma.test/1/yanhuang/',
      'https://www.zeta.test/book/yixu-1/',
    ]);

    // 4. Create an explicit near-duplicate pair using onDuplicate='keep' (simulating legacy pre-dedup books)
    //    One shorter with 1 missing chapter + reading progress; one longer & complete with 3,307-char prologue
    const scifiMain = makeNovelProse(202, 26_000);
    const scifiPrologue = makeNovelProse(203, 3307);

    const dupShorter = await ingestNormalizedBook({
      userId: userAId,
      title: '球状闪电',
      author: '刘慈欣',
      missingChapterCount: 1,
      utf8Content: `书名：球状闪电\n作者：刘慈欣\n\n第一章 生日\n${scifiMain.slice(0, 12_000)}\n\n第二章 闪电\n${scifiMain.slice(12_000)}`,
      sourceId: 'alpha',
      sourceName: '甲站',
      sourceUrl: 'https://www.alpha.test/book/ball-lightning-short/',
      onDuplicate: 'keep',
    });

    // Save reading progress on the shorter duplicate to verify migration to primary
    const progPut = await app.inject({
      method: 'PUT',
      url: `/api/books/${dupShorter.id}/progress`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { chapterIndex: 1, scrollRatio: 0.75 },
    });
    expect(progPut.statusCode).toBe(200);

    const dupLonger = await ingestNormalizedBook({
      userId: userAId,
      title: '三体前传：球状闪电',
      author: '刘慈欣',
      missingChapterCount: 0,
      utf8Content: `书名：三体前传：球状闪电\n作者：刘慈欣\n\n序 曲\n${scifiPrologue}\n\n第一章 生日\n${scifiMain.slice(0, 12_000)}\n\n第二章 闪电\n${scifiMain.slice(12_000)}\n\n第三章 尾声\n${makeNovelProse(204, 1500)}`,
      sourceId: 'zeta',
      sourceName: '己站',
      sourceUrl: 'https://www.zeta.test/book/ball-lightning-full/',
      onDuplicate: 'keep',
    });
    expect(dupLonger.id).not.toBe(dupShorter.id);

    const dupShorterDiskPath = await localPath(dupShorter.id);
    expect(existsSync(dupShorterDiskPath)).toBe(true);

    // 5. Call POST /api/books/dedup -> keeps dupLonger (3 chapters, 0 missing) and removes dupShorter
    const dedupRes = await app.inject({
      method: 'POST',
      url: '/api/books/dedup',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(dedupRes.statusCode).toBe(200);
    const dedupBody = dedupRes.json<DedupBooksResponse>();
    expect(dedupBody.removedBookIds).toContain(dupShorter.id);
    expect(dedupBody.mergedPairs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          keptBookId: dupLonger.id,
          removedBookId: dupShorter.id,
        }),
      ]),
    );

    // Duplicate book row and disk file are gone
    expect(existsSync(dupShorterDiskPath)).toBe(false);
    const goneRes = await app.inject({
      method: 'GET',
      url: `/api/books/${dupShorter.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(goneRes.statusCode).toBe(404);

    // Kept primary inherited source link and reading progress
    const keptDetail = (
      await app.inject({
        method: 'GET',
        url: `/api/books/${dupLonger.id}`,
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json<BookDetail>();
    expect(keptDetail.sources.map((s) => s.sourceUrl).sort()).toEqual([
      'https://www.alpha.test/book/ball-lightning-short/',
      'https://www.zeta.test/book/ball-lightning-full/',
    ]);
    expect(keptDetail.readingProgress?.chapterIndex).toBe(1);
    expect(keptDetail.readingProgress?.scrollRatio).toBe(0.75);
  });
});
