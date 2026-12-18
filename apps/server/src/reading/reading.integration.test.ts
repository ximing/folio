import {
  READING_MAX_WALL_MS,
  splitReadingSpan,
  zonedParts,
  zonedTimeToUtc,
  type ReadingSessionInput,
} from '@folio/dto';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../app.js';
import { ingestNormalizedBook, upsertReadingProgress } from '../books/books.service.js';
import { config } from '../config.js';
import { setDb } from '../db/index.js';
import { readingSessions } from '../db/schema.js';
import { closeIsolatedDb, createIsolatedDb, dropIsolatedDb, type IsolatedDb } from '../testkit/isolated-db.js';

describe.runIf(inject('isolatedDb').available)('reading stats', () => {
  const original = { ...config };
  let db: IsolatedDb;
  let app: FastifyInstance;
  let owner: { headers: { authorization: string }; id: string };
  let other: { headers: { authorization: string }; id: string };

  async function account() {
    const reply = await app.inject({
      url: '/api/auth/register',
      method: 'POST',
      payload: { email: `${randomUUID()}@example.org`, password: randomUUID() },
    });
    expect(reply.statusCode).toBe(201);
    const body = reply.json();
    return { headers: { authorization: `Bearer ${body.accessToken}` }, id: body.user.id as string };
  }

  async function bookFor(userId: string, title: string) {
    const book = await ingestNormalizedBook({
      userId,
      title,
      author: '测试作者',
      utf8Content: `第一章 ${title}\n\n${title}的正文。`,
    });
    return book.id;
  }

  function span(bookId: string, start: number, end: number, activeSeconds: number): ReadingSessionInput {
    return {
      clientEventId: randomUUID(),
      bookId,
      startedAt: new Date(start).toISOString(),
      endedAt: new Date(end).toISOString(),
      timeZone: 'Asia/Shanghai',
      activeSeconds,
      chapterIndex: 0,
      paragraphIndex: 0,
    };
  }

  async function post(user: { headers: { authorization: string } }, sessions: ReadingSessionInput[]) {
    return app.inject({
      url: '/api/reading/sessions',
      method: 'POST',
      headers: user.headers,
      payload: { sessions },
    });
  }

  async function secondsFor(bookId: string) {
    const [row] = await db.db
      .select({ total: sql<string>`coalesce(sum(${readingSessions.activeSeconds}), 0)` })
      .from(readingSessions)
      .where(eq(readingSessions.bookId, bookId));
    return Number(row?.total ?? 0);
  }

  beforeAll(async () => {
    db = await createIsolatedDb('folio_read');
    config.DATA_DIR = await mkdtemp(join(tmpdir(), 'folio-reading-'));
    config.BOOK_STORAGE_DRIVER = 'local';
    config.TRANSLATION_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    app = await buildApp({ db: db.db });
    owner = await account();
    other = await account();
  });

  afterAll(async () => {
    await app?.close();
    setDb(null);
    if (config.DATA_DIR !== original.DATA_DIR) await rm(config.DATA_DIR, { recursive: true, force: true });
    Object.assign(config, original);
    if (db) {
      await closeIsolatedDb(db);
      await dropIsolatedDb(db.schemaName);
    }
  });

  it('requires auth and does not invent history from reading progress', async () => {
    expect((await app.inject({ url: '/api/reading/summary?timeZone=Asia%2FShanghai' })).statusCode).toBe(401);
    const bookId = await bookFor(owner.id, '未读统计');
    await upsertReadingProgress(owner.id, bookId, { chapterIndex: 0, paragraphIndex: 0, scrollRatio: 0.4 });
    expect(await secondsFor(bookId)).toBe(0);
    const summary = await app.inject({
      url: '/api/reading/summary?timeZone=Asia%2FShanghai',
      headers: owner.headers,
    });
    expect(summary.statusCode).toBe(200);
    const year = zonedParts(Date.now(), 'Asia/Shanghai').year;
    const emptyYear = await app.inject({
      url: `/api/reading/years/2099?timeZone=Asia%2FShanghai`,
      headers: owner.headers,
    });
    expect(emptyYear.json().months).toHaveLength(12);
    expect(emptyYear.json().totalActiveSeconds).toBe(0);
    expect(emptyYear.json().books).toEqual([]);
    const emptyDay = await app.inject({
      url: '/api/reading/days/2000-01-02?timeZone=Asia%2FShanghai',
      headers: owner.headers,
    });
    expect(emptyDay.statusCode).toBe(200);
    expect(emptyDay.json().books).toEqual([]);
    expect((await app.inject({
      url: '/api/reading/days/2026-02-31?timeZone=Asia%2FShanghai',
      headers: owner.headers,
    })).statusCode).toBe(400);
    expect(year).toBeGreaterThan(2000);
  });

  it('deduplicates retries, caps active time, and isolates accounts', async () => {
    const ownedId = await bookFor(owner.id, '雨夜');
    const foreignId = await bookFor(other.id, '别人的书');
    const end = Date.now() - 60_000;
    const start = end - 10_000;
    const counted = span(ownedId, start, end, 10);
    const inflated = span(ownedId, start, end, 3600);
    const foreign = span(foreignId, start, end, 10);
    const future = span(ownedId, Date.now() + 60 * 60 * 1000, Date.now() + 60 * 60 * 1000 + 10_000, 10);
    const staleEnd = Date.now() - 121 * 24 * 60 * 60 * 1000;
    const stale = span(ownedId, staleEnd - 10_000, staleEnd, 10);
    const tooLong = span(ownedId, end - READING_MAX_WALL_MS - 1000, end, 10);

    const first = await post(owner, [counted, inflated, foreign, future, stale, tooLong]);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      acceptedIds: [counted.clientEventId, inflated.clientEventId],
      rejectedIds: [foreign.clientEventId, stale.clientEventId, tooLong.clientEventId],
      retryableIds: [future.clientEventId],
    });
    const replay = await post(owner, [counted, inflated]);
    expect(replay.json().acceptedIds).toEqual([counted.clientEventId, inflated.clientEventId]);
    expect(await secondsFor(ownedId)).toBe(20);
    expect(await secondsFor(foreignId)).toBe(0);

    const otherSession = span(foreignId, end - 77_000, end, 77);
    expect((await post(other, [otherSession])).json().acceptedIds).toEqual([otherSession.clientEventId]);
    expect(await secondsFor(foreignId)).toBe(77);
    const ownerDay = await app.inject({
      url: `/api/reading/days/${zonedParts(start, 'Asia/Shanghai').date}?timeZone=UTC`,
      headers: owner.headers,
    });
    const ownerBooks = ownerDay.json().books as { bookId: string }[];
    expect(ownerBooks.some((item) => item.bookId === foreignId)).toBe(false);
    expect(ownerDay.json().timeZone).toBe('UTC');
    const stored = await db.db.select().from(readingSessions).where(eq(readingSessions.bookId, foreignId));
    expect(stored.every((row) => row.userId === other.id)).toBe(true);
  });

  it('keeps event-local dates across midnight and ranks the year without rebucketing', async () => {
    const bookId = await bookFor(owner.id, '跨日');
    const zone = 'Asia/Shanghai';
    const now = Date.now();
    let midnight = zonedTimeToUtc(
      zonedParts(now, zone).year,
      zonedParts(now, zone).month,
      zonedParts(now, zone).day,
      0, 0, 0, zone,
    );
    if (midnight + 30 * 60 * 1000 > now - 5_000) {
      const previous = zonedParts(midnight - 36 * 60 * 60 * 1000, zone);
      midnight = zonedTimeToUtc(previous.year, previous.month, previous.day, 0, 0, 0, zone);
    }
    const start = midnight - 30 * 60 * 1000;
    const end = midnight + 30 * 60 * 1000;
    const activeSeconds = Math.floor((end - start) / 1000);
    const input = span(bookId, start, end, activeSeconds);
    const pieces = splitReadingSpan(input);
    expect(pieces).toHaveLength(2);
    expect((await post(owner, [input])).json().acceptedIds).toEqual([input.clientEventId]);
    expect((await post(owner, [input])).json().acceptedIds).toEqual([input.clientEventId]);
    expect(await secondsFor(bookId)).toBe(activeSeconds);
    for (const piece of pieces) {
      const day = await app.inject({
        url: `/api/reading/days/${piece.localDate}?timeZone=Asia%2FShanghai`,
        headers: owner.headers,
      });
      const match = (day.json().books as { bookId: string; activeSeconds: number }[])
        .find((item) => item.bookId === bookId);
      expect(match?.activeSeconds).toBe(piece.activeSeconds);
    }
    const quiet = await bookFor(owner.id, '短读');
    const anchor = pieces[0]!;
    expect((await post(owner, [span(quiet, Date.parse(anchor.startedAt), Date.parse(anchor.endedAt), 40)])).statusCode).toBe(200);
    const year = Number(anchor.localDate.slice(0, 4));
    const report = await app.inject({
      url: `/api/reading/years/${year}?timeZone=Asia%2FShanghai`,
      headers: owner.headers,
    });
    const body = report.json();
    expect(body.months).toHaveLength(12);
    expect(body.totalActiveSeconds).toBe(body.months.reduce((sum: number, month: { activeSeconds: number }) => sum + month.activeSeconds, 0));
    const ranked = body.books as { bookId: string; activeSeconds: number }[];
    const cross = ranked.find((item) => item.bookId === bookId);
    const short = ranked.find((item) => item.bookId === quiet);
    const inYear = pieces.filter((piece) => piece.localDate.startsWith(String(year)))
      .reduce((sum, piece) => sum + piece.activeSeconds, 0);
    expect(cross?.activeSeconds).toBe(inYear);
    expect(short?.activeSeconds).toBe(40);
    expect(ranked.findIndex((item) => item.bookId === bookId)).toBeLessThan(ranked.findIndex((item) => item.bookId === quiet));
    const month = Number(pieces[0]?.localDate.slice(5, 7));
    const calendar = await app.inject({
      url: `/api/reading/calendar?year=${year}&month=${month}&timeZone=UTC`,
      headers: owner.headers,
    });
    expect(calendar.json().timeZone).toBe('UTC');
    expect(calendar.json().days.some((day: { date: string }) => day.date === pieces[0]?.localDate)).toBe(true);
    const otherReport = await app.inject({
      url: `/api/reading/years/${year}?timeZone=Asia%2FShanghai`,
      headers: other.headers,
    });
    expect((otherReport.json().books as { bookId: string }[]).some((item) => item.bookId === bookId)).toBe(false);
  });
});
