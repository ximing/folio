import { Button } from '../components/controls.js';
import { AppShell } from '../components/AppShell.js';
import {
  calendarCells,
  formatActiveDuration,
  panelStatus,
  shiftMonth,
  zonedParts,
  READING_IDLE_MS,
  type ReadingCalendar,
  type ReadingDay,
  type ReadingSessionInput,
  type ReadingSummary,
  type ReadingYear,
} from '@folio/dto';
import { AlertCircle, CalendarDays, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../context/AuthContext.js';
import { ApiError, api } from '../lib/api.js';
import { browserTimeZone } from '../lib/reading-tracker.js';
import {
  bookTitles,
  pendingReading,
  readReadingCache,
  readReadingQueue,
  syncReadingQueueOnce,
  updateReadingCache,
  type PendingReading,
} from '../lib/reading-log.js';

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function level(seconds: number): 0 | 1 | 2 | 3 {
  if (seconds <= 0) return 0;
  if (seconds < 15 * 60) return 1;
  if (seconds < 45 * 60) return 2;
  return 3;
}

function monthKey(year: number, month: number): string {
  return `${year}-${month}`;
}

function isFutureMonth(year: number, month: number, todayYear: number, todayMonth: number): boolean {
  return year > todayYear || (year === todayYear && month > todayMonth);
}

export interface ReadingStatsModel {
  zone: string;
  loading: boolean;
  offline: boolean;
  stale: boolean;
  error: string | null;
  summary: ReadingSummary | null;
  calendar: ReadingCalendar | null;
  yearReport: ReadingYear | null;
  day: ReadingDay | null;
  dayLoading: boolean;
  selectedDate: string | null;
  pending: PendingReading;
  sessions: ReadingSessionInput[];
  titles: Record<string, string>;
  year: number;
  month: number;
}

export function ReadingStatsView({
  model,
  onMonth,
  onYear,
  onSelectDate,
  onRetry,
}: {
  model: ReadingStatsModel;
  onMonth: (delta: number) => void;
  onYear: (delta: number) => void;
  onSelectDate: (date: string) => void;
  onRetry: () => void;
}) {
  const cells = model.calendar ? calendarCells(model.year, model.month, model.calendar.days) : [];
  const todayParts = zonedParts(Date.now(), model.zone);
  const noHistory = Boolean(model.summary)
    && model.summary?.totalActiveSeconds === 0
    && model.summary.readingDays === 0
    && model.pending.sessionCount === 0
    && !model.error;
  const idleMinutes = Math.round(READING_IDLE_MS / 1000);
  const maxMonth = Math.max(0, ...(model.yearReport?.months.map((item) => item.activeSeconds) ?? [0]));

  return (
    <div className="insights-page">
      <div className="insights-head">
        <div>
          <h1 className="page-title">阅读统计</h1>
          <p className="insights-note">
            只统计阅读器在前台的有效时间。离开页面，或超过 {idleMinutes} 秒没有翻页、滚动和按键，这段时间就不计入。没有采集到的往日阅读不会被补上。
          </p>
        </div>
        <Button type="button" className="btn btn-secondary" onClick={onRetry}>重新加载</Button>
      </div>

      {model.loading && !model.summary && (
        <div className="empty-state" role="status">
          <Loader2 className="spinner" />
          <div className="empty-state-title">正在读取阅读记录</div>
        </div>
      )}
      {model.offline && (
        <div className="alert" role="status">
          当前离线。已显示上次成功同步的记录；尚未提交的本机片段列在下面，确认送达前不会算进日历。
        </div>
      )}
      {model.stale && !model.offline && (
        <div className="alert" role="status">统计暂时无法刷新，下面仍是上次成功读到的记录。</div>
      )}
      {model.error && (
        <div className="alert alert-error" role="alert">
          <AlertCircle size={16} />
          <span>{model.error}</span>
        </div>
      )}

      {noHistory && !model.loading && (
        <div className="empty-state">
          <CalendarDays size={28} />
          <div className="empty-state-title">还没有阅读记录</div>
          <p>打开一本书并停留在阅读器里之后，才会开始记录。更早的阅读不会被估出来。</p>
        </div>
      )}

      {model.summary && (
        <section className="insights-metrics" aria-label="累计">
          <article className="card insights-metric">
            <span>累计有效阅读</span>
            <strong>{formatActiveDuration(model.summary.totalActiveSeconds)}</strong>
          </article>
          <article className="card insights-metric">
            <span>阅读天数</span>
            <strong>{model.summary.readingDays} 天</strong>
          </article>
          <article className="card insights-metric">
            <span>读过的书</span>
            <strong>{model.summary.bookCount} 本</strong>
          </article>
          <article className="card insights-metric">
            <span>今天</span>
            <strong>{formatActiveDuration(model.summary.todayActiveSeconds)}</strong>
          </article>
          <article className="card insights-metric">
            <span>本月</span>
            <strong>{formatActiveDuration(model.summary.monthActiveSeconds)}</strong>
          </article>
          <article className="card insights-metric">
            <span>今年</span>
            <strong>{formatActiveDuration(model.summary.yearActiveSeconds)}</strong>
          </article>
        </section>
      )}

      {model.pending.sessionCount > 0 && (
        <section className="card card-body">
          <h2 className="section-title">尚未同步</h2>
          <p className="insights-note">
            {model.pending.sessionCount} 段、{formatActiveDuration(model.pending.activeSeconds)} 还在本机。联网后会按同一次阅读的编号重试，不会另算一份。
          </p>
          <ul className="pending-list">
            {model.sessions.map((session) => (
              <li key={session.clientEventId}>
                <span>{model.titles[session.bookId] ?? '未命名书籍'} · 第 {session.chapterIndex + 1} 章</span>
                <span>{formatActiveDuration(session.activeSeconds)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card card-body">
        <div className="insights-toolbar">
          <h2 className="section-title" style={{ margin: 0 }}>阅读日历</h2>
          <div className="insights-switch">
            <Button type="button" className="btn btn-secondary btn-sm" aria-label="上个月"
              onClick={() => onMonth(-1)} disabled={model.year <= 2000 && model.month === 1}>
              <ChevronLeft size={16} />
            </Button>
            <strong>{model.year} 年 {model.month} 月</strong>
            <Button type="button" className="btn btn-secondary btn-sm" aria-label="下个月"
              disabled={model.year > todayParts.year || (model.year === todayParts.year && model.month >= todayParts.month)}
              onClick={() => onMonth(1)}>
              <ChevronRight size={16} />
            </Button>
          </div>
        </div>
        <div className="reading-calendar" role="grid" aria-label="阅读日历">
          {WEEKDAYS.map((label) => <div key={label} className="reading-calendar-label">{label}</div>)}
          {cells.map((cell, index) => cell ? (
            <button
              key={cell.date}
              type="button"
              className="reading-day"
              role="gridcell"
              data-level={level(cell.activeSeconds)}
              aria-pressed={model.selectedDate === cell.date}
              aria-label={`${cell.date} ${cell.activeSeconds > 0 ? formatActiveDuration(cell.activeSeconds) : '没有记录'}`}
              onClick={() => onSelectDate(cell.date)}
            >
              <b>{cell.day}</b>
              <small>{cell.activeSeconds > 0 ? formatActiveDuration(cell.activeSeconds) : ''}</small>
            </button>
          ) : <div key={`blank-${index}`} />)}
        </div>
        <div style={{ marginTop: 16 }}>
          {model.dayLoading && <p className="insights-note">正在读取这一天。</p>}
          {model.day && model.selectedDate === model.day.date && model.day.books.length === 0 && (
            <p className="insights-note">这一天没有阅读记录。</p>
          )}
          {model.day && model.selectedDate === model.day.date && model.day.books.length > 0 && (
            <ul className="rank-list">
              {model.day.books.map((book) => (
                <li key={book.bookId}>
                  <Link to={`/books/${book.bookId}`}>
                    <span>{book.title || '未命名书籍'}{book.author ? ` · ${book.author}` : ''}</span>
                    <span>{formatActiveDuration(book.activeSeconds)} · {book.sessions} 段</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {!model.selectedDate && <p className="insights-note">点选有颜色的日期，查看当天读过的书。</p>}
        </div>
      </section>

      <section className="card card-body">
        <div className="insights-toolbar">
          <h2 className="section-title" style={{ margin: 0 }}>年度报告</h2>
          <div className="insights-switch">
            <Button type="button" className="btn btn-secondary btn-sm" aria-label="上一年"
              disabled={model.year <= 2000} onClick={() => onYear(-1)}>
              <ChevronLeft size={16} />
            </Button>
            <strong>{model.year} 年</strong>
            <Button type="button" className="btn btn-secondary btn-sm" aria-label="下一年"
              disabled={model.year >= todayParts.year} onClick={() => onYear(1)}>
              <ChevronRight size={16} />
            </Button>
          </div>
        </div>
        {model.yearReport && model.yearReport.totalActiveSeconds === 0 && (
          <p className="insights-note">这一年还没有阅读记录。</p>
        )}
        {model.yearReport && (
          <>
            <p className="insights-note">
              {formatActiveDuration(model.yearReport.totalActiveSeconds)} · {model.yearReport.readingDays} 天 · {model.yearReport.bookCount} 本书
            </p>
            {model.yearReport.months.map((item) => (
              <div key={item.month} className="year-month">
                <span>{item.month} 月</span>
                <div className="year-month-bar">
                  <span style={{ width: maxMonth > 0 ? `${(item.activeSeconds / maxMonth) * 100}%` : '0%' }} />
                </div>
                <span>{item.activeSeconds > 0 ? formatActiveDuration(item.activeSeconds) : '没有记录'}</span>
              </div>
            ))}
            <h3 className="section-title">书籍排行</h3>
            {model.yearReport.books.length === 0 && <p className="insights-note">这一年还没有可排名的书。</p>}
            <ol className="rank-list">
              {model.yearReport.books.map((book, index) => (
                <li key={book.bookId}>
                  <Link to={`/books/${book.bookId}`}>
                    <span>{index + 1}. {book.title || '未命名书籍'}{book.author ? ` · ${book.author}` : ''}</span>
                    <span>{formatActiveDuration(book.activeSeconds)} · {book.readingDays} 天 · 最近 {book.lastReadOn}</span>
                  </Link>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}

export function ReadingStatsPage() {
  const { user } = useAuth();
  const zone = useMemo(() => browserTimeZone(), []);
  const initial = zonedParts(Date.now(), zone);
  const [year, setYear] = useState(initial.year);
  const [month, setMonth] = useState(initial.month);
  const [summary, setSummary] = useState<ReadingSummary | null>(null);
  const [calendar, setCalendar] = useState<ReadingCalendar | null>(null);
  const [yearReport, setYearReport] = useState<ReadingYear | null>(null);
  const [day, setDay] = useState<ReadingDay | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [sessions, setSessions] = useState<ReadingSessionInput[]>([]);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [dayLoading, setDayLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const userId = user?.id ?? null;
  const [seenUserId, setSeenUserId] = useState(userId);
  if (seenUserId !== userId) {
    setSeenUserId(userId);
    setSummary(null);
    setCalendar(null);
    setYearReport(null);
    setDay(null);
    setSessions([]);
    setTitles({});
    setSelectedDate(null);
    setError(null);
    setOffline(false);
  }

  const remember = useCallback((
    patch: Parameters<typeof updateReadingCache>[2],
  ) => {
    if (!user) return;
    updateReadingCache(user.id, zone, patch);
  }, [user, zone]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      setSessions(readReadingQueue(user.id));
      setTitles(bookTitles(user.id));
      await syncReadingQueueOnce(user.id, (batch) => api.submitReadingSessions({ sessions: batch }));
      if (cancelled) return;
      const queued = readReadingQueue(user.id);
      setSessions(queued);
      try {
        const [nextSummary, nextCalendar, nextYear] = await Promise.all([
          api.getReadingSummary(zone),
          api.getReadingCalendar(year, month, zone),
          api.getReadingYear(year, zone),
        ]);
        if (cancelled) return;
        remember({
          summary: nextSummary,
          calendars: { [monthKey(year, month)]: nextCalendar },
          years: { [String(year)]: nextYear },
        });
        setSummary(nextSummary);
        setCalendar(nextCalendar);
        setYearReport(nextYear);
        setOffline(false);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        const network = err instanceof TypeError || (err instanceof ApiError && err.status >= 502);
        const saved = readReadingCache(user.id, zone);
        const savedSummary = saved?.summary ?? null;
        const savedCalendar = saved?.calendars[monthKey(year, month)] ?? null;
        const savedYear = saved?.years[String(year)] ?? null;
        setOffline(network);
        setSummary(savedSummary);
        setCalendar(savedCalendar);
        setYearReport(savedYear);
        setError(savedSummary || savedCalendar || savedYear
          ? null
          : (err instanceof ApiError ? err.message : '阅读统计暂时无法加载。'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, zone, year, month, reloadKey, remember]);

  useEffect(() => {
    if (!calendar) return;
    setSelectedDate((current) => {
      const prefix = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-`;
      if (current?.startsWith(prefix)) return current;
      return calendar.days.at(-1)?.date ?? null;
    });
  }, [calendar, year, month]);

  useEffect(() => {
    if (!user || !selectedDate) {
      setDay(null);
      return;
    }
    const known = calendar?.days.find((item) => item.date === selectedDate);
    if (!known || known.activeSeconds <= 0) {
      setDay({ date: selectedDate, timeZone: zone, activeSeconds: 0, books: [] });
      setDayLoading(false);
      return;
    }
    let cancelled = false;
    setDayLoading(true);
    void (async () => {
      try {
        const next = await api.getReadingDay(selectedDate, zone);
        if (cancelled) return;
        remember({ days: { [selectedDate]: next } });
        setDay(next);
      } catch (err) {
        if (cancelled) return;
        const saved = readReadingCache(user.id, zone)?.days[selectedDate] ?? null;
        setDay(saved);
        if (!saved) setError(err instanceof ApiError ? err.message : '这一天的记录暂时无法加载。');
      } finally {
        if (!cancelled) setDayLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, selectedDate, zone, calendar, remember]);

  const pending = useMemo(() => pendingReading(sessions), [sessions]);
  const view = panelStatus({
    loading,
    error: Boolean(error),
    offline,
    hasCache: Boolean(summary || calendar || yearReport),
  });
  const model: ReadingStatsModel = {
    zone,
    loading,
    offline,
    stale: view.stale,
    error,
    summary,
    calendar,
    yearReport,
    day,
    dayLoading,
    selectedDate,
    pending,
    sessions,
    titles,
    year,
    month,
  };

  return (
    <AppShell>
      <main className="page-main">
        <div className="container">
          <ReadingStatsView
            model={model}
            onRetry={() => setReloadKey((value) => value + 1)}
            onSelectDate={setSelectedDate}
            onMonth={(delta) => {
              const next = shiftMonth(year, month, delta);
              const todayParts = zonedParts(Date.now(), zone);
              if (next.year < 2000) return;
              if (isFutureMonth(next.year, next.month, todayParts.year, todayParts.month)) return;
              setYear(next.year);
              setMonth(next.month);
            }}
            onYear={(delta) => {
              const next = year + delta;
              const todayParts = zonedParts(Date.now(), zone);
              if (next < 2000 || next > todayParts.year) return;
              setYear(next);
              if (next === todayParts.year && month > todayParts.month) setMonth(todayParts.month);
            }}
          />
        </div>
      </main>
    </AppShell>
  );
}
