import {
  READING_MAX_AGE_MS,
  READING_MAX_FUTURE_MS,
  READING_MAX_WALL_MS,
  isDateString,
  localToday,
  monthRange,
  splitReadingSpan,
  yearRange,
  zonedParts,
  type ReadingCalendar,
  type ReadingDay,
  type ReadingSessionInput,
  type ReadingSessionBatchResult,
  type ReadingSummary,
  type ReadingYear,
} from '@folio/dto';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { books, readingSessions } from '../db/schema.js';
import { AppError } from '../errors.js';

function num(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
}

function classify(input: ReadingSessionInput, now: number): 'ok' | 'reject' | 'retry' {
  const start = Date.parse(input.startedAt);
  const end = Date.parse(input.endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 'reject';
  if (end - start > READING_MAX_WALL_MS) return 'reject';
  if (start < now - READING_MAX_AGE_MS || end < now - READING_MAX_AGE_MS) return 'reject';
  if (start > now + READING_MAX_FUTURE_MS || end > now + READING_MAX_FUTURE_MS) return 'retry';
  if (splitReadingSpan(input).length === 0) return 'reject';
  return 'ok';
}

export async function recordReadingSessions(
  userId: string,
  sessions: ReadingSessionInput[],
  now = Date.now(),
): Promise<ReadingSessionBatchResult> {
  const acceptedIds: string[] = [];
  const rejectedIds: string[] = [];
  const retryableIds: string[] = [];
  const bookIds = [...new Set(sessions.map((session) => session.bookId))];
  const ownedRows = bookIds.length === 0
    ? []
    : await getDb()
      .select({ id: books.id })
      .from(books)
      .where(and(eq(books.userId, userId), inArray(books.id, bookIds)));
  const owned = new Set(ownedRows.map((row) => row.id));
  const accepted: ReadingSessionInput[] = [];
  for (const session of sessions) {
    if (!owned.has(session.bookId)) {
      rejectedIds.push(session.clientEventId);
      continue;
    }
    const kind = classify(session, now);
    if (kind === 'retry') retryableIds.push(session.clientEventId);
    else if (kind === 'reject') rejectedIds.push(session.clientEventId);
    else accepted.push(session);
  }

  if (accepted.length > 0) {
    await getDb().transaction(async (tx) => {
      for (const session of accepted) {
        for (const piece of splitReadingSpan(session)) {
          await tx.insert(readingSessions).values({
            userId,
            bookId: piece.bookId,
            clientEventId: piece.clientEventId,
            dedupKey: piece.dedupKey,
            startedAt: new Date(piece.startedAt),
            endedAt: new Date(piece.endedAt),
            timeZone: piece.timeZone,
            localDate: piece.localDate,
            activeSeconds: piece.activeSeconds,
            chapterIndex: piece.chapterIndex,
            paragraphIndex: piece.paragraphIndex ?? null,
          }).onConflictDoNothing({
            target: [readingSessions.userId, readingSessions.dedupKey],
          });
        }
        acceptedIds.push(session.clientEventId);
      }
    });
  }

  return { acceptedIds, rejectedIds, retryableIds };
}

async function summedSeconds(userId: string, start?: string, end?: string): Promise<number> {
  const filters = [eq(readingSessions.userId, userId)];
  if (start) filters.push(gte(readingSessions.localDate, start));
  if (end) filters.push(lt(readingSessions.localDate, end));
  const [row] = await getDb()
    .select({ total: sql<string>`coalesce(sum(${readingSessions.activeSeconds}), 0)` })
    .from(readingSessions)
    .where(and(...filters));
  return num(row?.total);
}

export async function getReadingSummary(userId: string, timeZone: string, now = Date.now()): Promise<ReadingSummary> {
  const parts = zonedParts(now, timeZone);
  const today = localToday(now, timeZone);
  const month = monthRange(parts.year, parts.month);
  const year = yearRange(parts.year);
  const [totals] = await getDb()
    .select({
      total: sql<string>`coalesce(sum(${readingSessions.activeSeconds}), 0)`,
      days: sql<string>`count(distinct ${readingSessions.localDate})`,
      bookCount: sql<string>`count(distinct ${readingSessions.bookId})`,
    })
    .from(readingSessions)
    .where(eq(readingSessions.userId, userId));
  const [todayRow] = await getDb()
    .select({ total: sql<string>`coalesce(sum(${readingSessions.activeSeconds}), 0)` })
    .from(readingSessions)
    .where(and(eq(readingSessions.userId, userId), eq(readingSessions.localDate, today)));
  const [monthSeconds, yearSeconds] = await Promise.all([
    summedSeconds(userId, month.start, month.end),
    summedSeconds(userId, year.start, year.end),
  ]);
  return {
    timeZone,
    today,
    totalActiveSeconds: num(totals?.total),
    readingDays: num(totals?.days),
    bookCount: num(totals?.bookCount),
    todayActiveSeconds: num(todayRow?.total),
    monthActiveSeconds: monthSeconds,
    yearActiveSeconds: yearSeconds,
    year: parts.year,
    month: parts.month,
  };
}

export async function getReadingCalendar(
  userId: string,
  year: number,
  month: number,
  timeZone: string,
): Promise<ReadingCalendar> {
  const range = monthRange(year, month);
  const rows = await getDb()
    .select({
      date: readingSessions.localDate,
      activeSeconds: sql<string>`coalesce(sum(${readingSessions.activeSeconds}), 0)`,
      bookCount: sql<string>`count(distinct ${readingSessions.bookId})`,
    })
    .from(readingSessions)
    .where(and(
      eq(readingSessions.userId, userId),
      gte(readingSessions.localDate, range.start),
      lt(readingSessions.localDate, range.end),
    ))
    .groupBy(readingSessions.localDate);
  return {
    year,
    month,
    timeZone,
    days: rows
      .map((row) => ({
        date: row.date,
        activeSeconds: num(row.activeSeconds),
        bookCount: num(row.bookCount),
      }))
      .filter((row) => row.activeSeconds > 0)
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export async function getReadingDay(userId: string, date: string, timeZone: string): Promise<ReadingDay> {
  if (!isDateString(date)) throw AppError.of(400, 'VALIDATION_ERROR');
  const rows = await getDb()
    .select({
      bookId: readingSessions.bookId,
      title: books.title,
      author: books.author,
      activeSeconds: sql<string>`coalesce(sum(${readingSessions.activeSeconds}), 0)`,
      sessions: sql<string>`count(*)`,
    })
    .from(readingSessions)
    .innerJoin(books, and(eq(books.id, readingSessions.bookId), eq(books.userId, userId)))
    .where(and(eq(readingSessions.userId, userId), eq(readingSessions.localDate, date)))
    .groupBy(readingSessions.bookId, books.title, books.author);
  const items = rows
    .map((row) => ({
      bookId: row.bookId,
      title: row.title,
      author: row.author,
      activeSeconds: num(row.activeSeconds),
      sessions: num(row.sessions),
    }))
    .filter((row) => row.activeSeconds > 0)
    .sort((a, b) => b.activeSeconds - a.activeSeconds || a.title.localeCompare(b.title, 'zh'));
  return {
    date,
    timeZone,
    activeSeconds: items.reduce((sum, item) => sum + item.activeSeconds, 0),
    books: items,
  };
}

export async function getReadingYear(userId: string, year: number, timeZone: string): Promise<ReadingYear> {
  const range = yearRange(year);
  const rows = await getDb()
    .select({
      localDate: readingSessions.localDate,
      bookId: readingSessions.bookId,
      title: books.title,
      author: books.author,
      activeSeconds: sql<string>`coalesce(sum(${readingSessions.activeSeconds}), 0)`,
    })
    .from(readingSessions)
    .innerJoin(books, and(eq(books.id, readingSessions.bookId), eq(books.userId, userId)))
    .where(and(
      eq(readingSessions.userId, userId),
      gte(readingSessions.localDate, range.start),
      lt(readingSessions.localDate, range.end),
    ))
    .groupBy(readingSessions.localDate, readingSessions.bookId, books.title, books.author);

  const months = Array.from({ length: 12 }, (_, index) => ({
    month: index + 1,
    activeSeconds: 0,
    days: new Set<string>(),
    books: new Set<string>(),
  }));
  const byBook = new Map<string, {
    bookId: string;
    title: string;
    author: string;
    activeSeconds: number;
    days: Set<string>;
    lastReadOn: string;
  }>();
  const allDays = new Set<string>();
  for (const row of rows) {
    const seconds = num(row.activeSeconds);
    if (seconds < 1) continue;
    const monthIndex = Number(row.localDate.slice(5, 7)) - 1;
    const month = months[monthIndex];
    if (month) {
      month.activeSeconds += seconds;
      month.days.add(row.localDate);
      month.books.add(row.bookId);
    }
    allDays.add(row.localDate);
    const existing = byBook.get(row.bookId);
    if (!existing) {
      byBook.set(row.bookId, {
        bookId: row.bookId,
        title: row.title,
        author: row.author,
        activeSeconds: seconds,
        days: new Set([row.localDate]),
        lastReadOn: row.localDate,
      });
    } else {
      existing.activeSeconds += seconds;
      existing.days.add(row.localDate);
      if (row.localDate > existing.lastReadOn) existing.lastReadOn = row.localDate;
    }
  }
  const ranked = [...byBook.values()]
    .sort((a, b) => b.activeSeconds - a.activeSeconds || a.title.localeCompare(b.title, 'zh'));
  const booksRanked = ranked.slice(0, 40);
  return {
    year,
    timeZone,
    totalActiveSeconds: ranked.reduce((sum, book) => sum + book.activeSeconds, 0),
    readingDays: allDays.size,
    bookCount: byBook.size,
    months: months.map((month) => ({
      month: month.month,
      activeSeconds: month.activeSeconds,
      readingDays: month.days.size,
      bookCount: month.books.size,
    })),
    books: booksRanked.map((book) => ({
      bookId: book.bookId,
      title: book.title,
      author: book.author,
      activeSeconds: book.activeSeconds,
      readingDays: book.days.size,
      lastReadOn: book.lastReadOn,
    })),
  };
}
