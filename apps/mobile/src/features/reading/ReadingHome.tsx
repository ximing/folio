import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  calendarCells,
  formatActiveDuration,
  localToday,
  shiftMonth,
  zonedParts,
  type ReadingCalendar,
  type ReadingDay,
  type ReadingSummary,
  type ReadingYear,
} from '@folio/dto';
import { Button } from '../../components/Button.js';
import { EmptyState } from '../../components/EmptyState.js';
import { Loading } from '../../components/Loading.js';
import { PullToRefresh } from '../../components/PullToRefresh.js';
import { Screen } from '../../components/Screen.js';
import { Segments } from '../../components/Segments.js';
import { useAuth } from '../../services/auth.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';
import { isCurrentReader, type PanelLoad } from './panels.js';
import { deviceTimeZone, readingPanels, readingQueue } from './runtime.js';
import { unsyncedSeconds } from './queue.js';

type Tab = 'summary' | 'calendar' | 'year';

const TABS: readonly { value: Tab; label: string }[] = [
  { value: 'summary', label: '总览' },
  { value: 'calendar', label: '日历' },
  { value: 'year', label: '年度' },
];

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const;

function durationText(seconds: number): string {
  if (seconds <= 0) return '尚无记录';
  return formatActiveDuration(seconds);
}

function monthStartIndex(year: number, month: number): number {
  return year * 12 + month;
}

export function ReadingHome() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const userRef = useRef(userId);
  userRef.current = userId;
  const zone = deviceTimeZone();
  const today = localToday(Date.now(), zone);
  const todayParts = zonedParts(Date.now(), zone);

  const [tab, setTab] = useState<Tab>('summary');
  const [monthCursor, setMonthCursor] = useState({ year: todayParts.year, month: todayParts.month });
  const [yearCursor, setYearCursor] = useState(todayParts.year);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingLabel, setPendingLabel] = useState('');

  const [summary, setSummary] = useState<PanelLoad<ReadingSummary>>({
    value: null, status: 'loading', stale: false, offline: false, error: null,
  });
  const [calendar, setCalendar] = useState<PanelLoad<ReadingCalendar>>({
    value: null, status: 'loading', stale: false, offline: false, error: null,
  });
  const [yearReport, setYearReport] = useState<PanelLoad<ReadingYear>>({
    value: null, status: 'loading', stale: false, offline: false, error: null,
  });
  const [day, setDay] = useState<PanelLoad<ReadingDay> | null>(null);

  const reload = useCallback(async (date = selectedDate) => {
    if (!userId) return;
    const owner = userId;
    const queue = readingQueue();
    await queue.flush(owner).catch(() => undefined);
    if (!isCurrentReader(owner, userRef.current)) return;
    const pending = await queue.pending(owner);
    const seconds = unsyncedSeconds(pending);
    setPendingLabel(seconds > 0
      ? `本机还有 ${formatActiveDuration(seconds)} 待同步。写入成功后计入日历，同一次阅读沿用原来的事件编号。`
      : '');
    const api = readingPanels();
    const [nextSummary, nextCalendar, nextYear] = await Promise.all([
      api.summary(owner, zone),
      api.calendar(owner, monthCursor.year, monthCursor.month, zone),
      api.year(owner, yearCursor, zone),
    ]);
    if (!isCurrentReader(owner, userRef.current)) return;
    setSummary(nextSummary);
    setCalendar(nextCalendar);
    setYearReport(nextYear);
    if (date) {
      const nextDay = await api.day(owner, date, zone);
      if (!isCurrentReader(owner, userRef.current)) return;
      setDay(nextDay);
    }
  }, [monthCursor.month, monthCursor.year, selectedDate, userId, yearCursor, zone]);

  useEffect(() => {
    setPendingLabel('');
    setSummary({ value: null, status: 'loading', stale: false, offline: false, error: null });
    setCalendar({ value: null, status: 'loading', stale: false, offline: false, error: null });
    setYearReport({ value: null, status: 'loading', stale: false, offline: false, error: null });
    setDay(null);
  }, [userId]);

  useFocusEffect(useCallback(() => {
    let active = true;
    void reload().finally(() => {
      if (active) setRefreshing(false);
    });
    return () => {
      active = false;
    };
  }, [reload]));

  const onRefresh = () => {
    setRefreshing(true);
    void reload().finally(() => setRefreshing(false));
  };

  const selectDate = (date: string) => {
    setSelectedDate(date);
    if (!userId) return;
    const owner = userId;
    setDay({ value: null, status: 'loading', stale: false, offline: false, error: null });
    void readingPanels().day(owner, date, zone).then((next) => {
      if (isCurrentReader(owner, userRef.current)) setDay(next);
    });
  };

  const shiftCalendar = (delta: number) => {
    const next = shiftMonth(monthCursor.year, monthCursor.month, delta);
    const todayIndex = monthStartIndex(todayParts.year, todayParts.month);
    const nextIndex = monthStartIndex(next.year, next.month);
    if (next.year < 2000 || nextIndex > todayIndex) return;
    setMonthCursor(next);
    setSelectedDate(null);
    setDay(null);
  };

  const shiftYear = (delta: number) => {
    const next = yearCursor + delta;
    if (next < 2000 || next > todayParts.year) return;
    setYearCursor(next);
  };

  const stale = summary.stale || calendar.stale || yearReport.stale || day?.stale;
  const offline = summary.offline || calendar.offline || yearReport.offline || day?.offline;
  const blocking = summary.status === 'loading' && !summary.value;

  return (
    <Screen edges={['bottom']}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<PullToRefresh refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <Text style={styles.heading}>我的阅读</Text>
        <Text style={styles.lead}>统计前台里持续阅读的时间。同步成功后，时长、天数和书目进入日历与年度报告。</Text>
        <Segments label="阅读统计" options={TABS} value={tab} onChange={setTab} />

        {pendingLabel ? <Text style={styles.note}>{pendingLabel}</Text> : null}
        {stale ? (
          <Text style={styles.note}>
            {offline ? '暂时连不上服务器，下面是上次同步下来的记录。' : '刚同步的结果不完整，先显示上次的记录。'}
          </Text>
        ) : null}

        {blocking ? <Loading label="正在读取阅读统计..." /> : null}

        {!blocking && summary.status !== 'ready' && !summary.value ? (
          <EmptyState
            title={summary.offline ? '离线，还没有可显示的统计' : '阅读统计没有载入'}
            description={summary.error ?? '请稍后重试'}
            action={<Button onPress={onRefresh}>重试</Button>}
          />
        ) : null}

        {!blocking && tab === 'summary' && summary.value ? (
          <SummaryPane styles={styles} summary={summary.value} />
        ) : null}

        {!blocking && tab === 'calendar' ? (
          <CalendarPane
            styles={styles}
            theme={t}
            year={monthCursor.year}
            month={monthCursor.month}
            today={today}
            canPrev={monthStartIndex(monthCursor.year, monthCursor.month) > monthStartIndex(2000, 1)}
            canNext={monthStartIndex(monthCursor.year, monthCursor.month) < monthStartIndex(todayParts.year, todayParts.month)}
            calendar={calendar}
            selectedDate={selectedDate}
            day={day}
            onShift={shiftCalendar}
            onSelect={selectDate}
            onRetry={onRefresh}
          />
        ) : null}

        {!blocking && tab === 'year' ? (
          <YearPane
            styles={styles}
            theme={t}
            year={yearCursor}
            canPrev={yearCursor > 2000}
            canNext={yearCursor < todayParts.year}
            report={yearReport}
            onShift={shiftYear}
            onRetry={onRefresh}
          />
        ) : null}
      </ScrollView>
    </Screen>
  );
}

function SummaryPane({ styles, summary }: { styles: ReturnType<typeof createStyles>; summary: ReadingSummary }) {
  const empty = summary.totalActiveSeconds === 0 && summary.readingDays === 0 && summary.bookCount === 0;
  return (
    <View style={styles.stack}>
      {empty ? (
        <EmptyState
          title="还没有阅读记录"
          description="打开一本书并在前台阅读后，这里显示时长、天数和书目。没有记录的日子保持空白。"
        />
      ) : null}
      <View style={styles.tileRow}>
        <Tile styles={styles} label="累计" value={durationText(summary.totalActiveSeconds)} />
        <Tile styles={styles} label="阅读天数" value={summary.readingDays > 0 ? `${summary.readingDays} 天` : '尚无记录'} />
        <Tile styles={styles} label="书籍" value={summary.bookCount > 0 ? `${summary.bookCount} 本` : '尚无记录'} />
        <Tile styles={styles} label="今日" value={durationText(summary.todayActiveSeconds)} />
        <Tile styles={styles} label="本月" value={durationText(summary.monthActiveSeconds)} />
        <Tile styles={styles} label="今年" value={durationText(summary.yearActiveSeconds)} />
      </View>
    </View>
  );
}

function Tile({ styles, label, value }: { styles: ReturnType<typeof createStyles>; label: string; value: string }) {
  return (
    <View style={styles.tile}>
      <Text style={styles.tileLabel}>{label}</Text>
      <Text style={styles.tileValue}>{value}</Text>
    </View>
  );
}

function CalendarPane({
  styles, theme, year, month, today, canPrev, canNext, calendar, selectedDate, day, onShift, onSelect, onRetry,
}: {
  styles: ReturnType<typeof createStyles>;
  theme: ThemeTokens;
  year: number;
  month: number;
  today: string;
  canPrev: boolean;
  canNext: boolean;
  calendar: PanelLoad<ReadingCalendar>;
  selectedDate: string | null;
  day: PanelLoad<ReadingDay> | null;
  onShift: (delta: number) => void;
  onSelect: (date: string) => void;
  onRetry: () => void;
}) {
  const cells = calendarCells(year, month, calendar.value?.days ?? []);
  const marked = (calendar.value?.days.length ?? 0) > 0;
  return (
    <View style={styles.stack}>
      <View style={styles.switchRow}>
        <Pressable accessibilityRole="button" accessibilityLabel="上个月" disabled={!canPrev} onPress={() => onShift(-1)} style={styles.switchBtn}>
          <Text style={[styles.switchText, !canPrev && styles.disabled]}>上月</Text>
        </Pressable>
        <Text style={styles.switchTitle}>{year}年{month}月</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="下个月" disabled={!canNext} onPress={() => onShift(1)} style={styles.switchBtn}>
          <Text style={[styles.switchText, !canNext && styles.disabled]}>下月</Text>
        </Pressable>
      </View>
      {calendar.status !== 'ready' && !calendar.value ? (
        <EmptyState
          title={calendar.offline ? '离线，这个月还没有缓存' : '日历没有载入'}
          description={calendar.error ?? '请稍后重试'}
          action={<Button onPress={onRetry}>重试</Button>}
        />
      ) : (
        <>
          {!marked ? <Text style={styles.note}>这个月没有阅读记录。</Text> : null}
          <View style={styles.weekRow}>
            {WEEKDAYS.map((label) => <Text key={label} style={styles.weekday}>{label}</Text>)}
          </View>
          <View style={styles.grid}>
            {cells.map((cell, index) => cell ? (
              <Pressable
                key={cell.date}
                accessibilityRole="button"
                accessibilityLabel={cell.activeSeconds > 0
                  ? `${cell.date}，阅读 ${formatActiveDuration(cell.activeSeconds)}`
                  : `${cell.date}，没有阅读`}
                accessibilityState={{ selected: selectedDate === cell.date }}
                onPress={() => onSelect(cell.date)}
                style={[
                  styles.cell,
                  cell.date === today && { borderColor: theme.accent },
                  selectedDate === cell.date && { backgroundColor: theme.accentSoft },
                ]}
              >
                <Text style={[styles.cellDay, cell.activeSeconds > 0 && styles.cellActive]}>{cell.day}</Text>
                {cell.activeSeconds > 0 ? <View style={styles.dot} /> : <View style={styles.dotSpacer} />}
              </Pressable>
            ) : <View key={`blank-${index}`} style={styles.cell} />)}
          </View>
          <DayDetail styles={styles} day={day} selectedDate={selectedDate} />
        </>
      )}
    </View>
  );
}

function DayDetail({
  styles, day, selectedDate,
}: {
  styles: ReturnType<typeof createStyles>;
  day: PanelLoad<ReadingDay> | null;
  selectedDate: string | null;
}) {
  if (!selectedDate) return <Text style={styles.note}>点一天，查看当天读过的书。</Text>;
  if (!day || (day.status === 'loading' && !day.value)) return <Text style={styles.note}>正在读取这一天...</Text>;
  if (!day.value) return <Text style={styles.note}>{day.error ?? '这一天没有载入'}</Text>;
  if (day.value.activeSeconds <= 0 || day.value.books.length === 0) {
    return <Text style={styles.note}>{selectedDate} 没有阅读记录。</Text>;
  }
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{selectedDate}</Text>
      <Text style={styles.cardSub}>{formatActiveDuration(day.value.activeSeconds)}</Text>
      {day.value.books.map((book) => (
        <View key={book.bookId} style={styles.bookRow}>
          <View style={styles.bookText}>
            <Text style={styles.bookTitle} numberOfLines={1}>{book.title}</Text>
            <Text style={styles.cardSub} numberOfLines={1}>{book.author || '佚名'}</Text>
          </View>
          <Text style={styles.bookTime}>{formatActiveDuration(book.activeSeconds)}</Text>
        </View>
      ))}
    </View>
  );
}

function YearPane({
  styles, theme, year, canPrev, canNext, report, onShift, onRetry,
}: {
  styles: ReturnType<typeof createStyles>;
  theme: ThemeTokens;
  year: number;
  canPrev: boolean;
  canNext: boolean;
  report: PanelLoad<ReadingYear>;
  onShift: (delta: number) => void;
  onRetry: () => void;
}) {
  const data = report.value;
  const max = Math.max(1, ...(data?.months.map((month) => month.activeSeconds) ?? [1]));
  return (
    <View style={styles.stack}>
      <View style={styles.switchRow}>
        <Pressable accessibilityRole="button" accessibilityLabel="上一年" disabled={!canPrev} onPress={() => onShift(-1)} style={styles.switchBtn}>
          <Text style={[styles.switchText, !canPrev && styles.disabled]}>上年</Text>
        </Pressable>
        <Text style={styles.switchTitle}>{year} 年</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="下一年" disabled={!canNext} onPress={() => onShift(1)} style={styles.switchBtn}>
          <Text style={[styles.switchText, !canNext && styles.disabled]}>下年</Text>
        </Pressable>
      </View>
      {report.status !== 'ready' && !data ? (
        <EmptyState
          title={report.offline ? '离线，这一年还没有缓存' : '年度报告没有载入'}
          description={report.error ?? '请稍后重试'}
          action={<Button onPress={onRetry}>重试</Button>}
        />
      ) : data && data.totalActiveSeconds === 0 ? (
        <EmptyState title="这一年还没有阅读记录" description="换一年，或等这次阅读同步完成后再看。" />
      ) : data ? (
        <>
          <View style={styles.tileRow}>
            <Tile styles={styles} label="全年" value={durationText(data.totalActiveSeconds)} />
            <Tile styles={styles} label="阅读天数" value={`${data.readingDays} 天`} />
            <Tile styles={styles} label="书籍" value={`${data.bookCount} 本`} />
          </View>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>各月</Text>
            <View style={styles.bars}>
              {data.months.map((month) => {
                const barHeight = month.activeSeconds > 0 ? Math.max(4, Math.round((month.activeSeconds / max) * 72)) : 0;
                return (
                  <View key={month.month} style={styles.barCol} accessibilityLabel={
                    month.activeSeconds > 0
                      ? `${month.month} 月，${formatActiveDuration(month.activeSeconds)}`
                      : `${month.month} 月，没有阅读`
                  }>
                    <View style={styles.barTrack}>
                      {barHeight > 0 ? <View style={[styles.barFill, { height: barHeight, backgroundColor: theme.accent }]} /> : null}
                    </View>
                    <Text style={styles.barLabel}>{month.month}</Text>
                  </View>
                );
              })}
            </View>
          </View>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>书籍排行</Text>
            {data.books.length === 0 ? <Text style={styles.cardSub}>没有可排的书。</Text> : data.books.map((book, index) => (
              <View key={book.bookId} style={styles.bookRow}>
                <Text style={styles.rank}>{index + 1}</Text>
                <View style={styles.bookText}>
                  <Text style={styles.bookTitle} numberOfLines={1}>{book.title}</Text>
                  <Text style={styles.cardSub} numberOfLines={1}>
                    {book.author || '佚名'} · {book.readingDays} 天 · 最近 {book.lastReadOn}
                  </Text>
                </View>
                <Text style={styles.bookTime}>{formatActiveDuration(book.activeSeconds)}</Text>
              </View>
            ))}
          </View>
        </>
      ) : null}
    </View>
  );
}

const createStyles = (t: ThemeTokens) => StyleSheet.create({
  content: { padding: t.space[4], gap: t.space[3], paddingBottom: t.space[8] },
  heading: {
    fontFamily: 'serif',
    fontSize: t.type.heading.fontSize,
    fontWeight: '700',
    color: t.fgPrimary,
  },
  lead: { ...t.type.meta, color: t.fgSecondary },
  note: { ...t.type.meta, color: t.fgSecondary },
  stack: { gap: t.space[3] },
  tileRow: { flexDirection: 'row', flexWrap: 'wrap', gap: t.space[2] },
  tile: {
    flexGrow: 1,
    flexBasis: '46%',
    backgroundColor: t.bgCard,
    borderRadius: t.radius.lg,
    borderWidth: 1,
    borderColor: t.border,
    padding: t.space[3],
    gap: 4,
  },
  tileLabel: { ...t.type.caption, color: t.fgSecondary },
  tileValue: { ...t.type.body, fontWeight: '700', color: t.fgPrimary },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switchBtn: { minWidth: 56, minHeight: 40, justifyContent: 'center' },
  switchText: { ...t.type.body, color: t.accent, fontWeight: '700' },
  switchTitle: { ...t.type.title, color: t.fgPrimary, fontWeight: '700' },
  disabled: { color: t.fgTertiary },
  weekRow: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', ...t.type.caption, color: t.fgSecondary },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: {
    width: '14.28%',
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: t.radius.sm,
    borderWidth: 1,
    borderColor: 'transparent',
    gap: 3,
  },
  cellDay: { ...t.type.meta, color: t.fgPrimary },
  cellActive: { color: t.accent, fontWeight: '700' },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: t.accent },
  dotSpacer: { width: 6, height: 6 },
  card: {
    backgroundColor: t.bgCard,
    borderRadius: t.radius.lg,
    borderWidth: 1,
    borderColor: t.border,
    padding: t.space[3],
    gap: t.space[2],
  },
  cardTitle: { ...t.type.body, fontWeight: '700', color: t.fgPrimary },
  cardSub: { ...t.type.caption, color: t.fgSecondary },
  bookRow: { flexDirection: 'row', alignItems: 'center', gap: t.space[2] },
  bookText: { flex: 1, minWidth: 0 },
  bookTitle: { ...t.type.meta, fontWeight: '600', color: t.fgPrimary },
  bookTime: { ...t.type.caption, color: t.accent, fontWeight: '700' },
  rank: { width: 18, ...t.type.meta, color: t.fgSecondary, fontWeight: '700' },
  bars: { flexDirection: 'row', alignItems: 'flex-end', height: 108, gap: 3 },
  barCol: { flex: 1, alignItems: 'center', gap: 4 },
  barTrack: {
    flex: 1,
    width: '70%',
    justifyContent: 'flex-end',
    backgroundColor: t.bgSubtle,
    borderRadius: t.radius.sm,
    overflow: 'hidden',
  },
  barFill: { width: '100%', borderRadius: t.radius.sm },
  barLabel: { ...t.type.caption, color: t.fgSecondary },
});
