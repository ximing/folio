import { PullToRefresh } from '../../components/PullToRefresh.js';
import { Spinner } from '../../components/Spinner.js';
import { useEffect, useMemo, useRef } from 'react';
import {
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import { BookOpen, ListChecks, RotateCcw, XCircle } from 'lucide-react-native';
import type { SyncJob, SyncJobStatus } from '@folio/dto';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import { EmptyState } from '../../components/EmptyState.js';
import { formatRelativeTime, formatSyncJobStatus } from '../../lib/format.js';
import { DiscoverService } from '../../services/discover.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

const filters: readonly (SyncJobStatus | undefined)[] = [
  undefined, 'running', 'pending', 'partial_completed', 'failed', 'completed', 'skipped', 'cancelled',
];

function statusTone(
  status: SyncJobStatus,
): 'default' | 'accent' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
    case 'pending':
      return 'accent';
    case 'partial_completed':
      return 'warning';
    case 'failed':
      return 'danger';
    default:
      return 'default';
  }
}

export const SyncJobsTab = observer(function SyncJobsTab() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const discover = useService(DiscoverService);

  const list = useRef<FlatList<SyncJob>>(null);
  useEffect(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [discover.jobPage, discover.jobStatus]);

  const pages = Math.ceil(discover.jobsTotal / discover.pageSize);
  return (
    <FlatList
      ref={list}
      data={discover.jobs}
      extraData={discover.busyJobIds}
      ListHeaderComponent={
        <View style={styles.filters}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.actionsRow}>
            {filters.map((status) => (
              <Chip
                key={status ?? 'all'}
                label={status ? formatSyncJobStatus(status) : '全部'}
                selected={status === discover.jobStatus}
                onPress={() => void discover.selectJobs(status)}
              />
            ))}
          </ScrollView>
          {discover.jobsError ? (
            <Button variant="ghost" size="sm" onPress={() => void discover.loadJobs()}>
              {discover.jobsError} · 重试
            </Button>
          ) : discover.jobsLoading ? (
            <Spinner color={t.accent} />
          ) : (
            <Text style={styles.subtitle}>共 {discover.jobsTotal.toLocaleString()} 条任务</Text>
          )}
        </View>
      }
      ListFooterComponent={pages > 1 ? (
        <View style={styles.progressRow}>
          <Button size="sm" variant="secondary" disabled={discover.jobPage <= 1}
            onPress={() => void discover.selectJobs(discover.jobStatus, discover.jobPage - 1)}>上一页</Button>
          <Text style={styles.subtitle}>{discover.jobPage} / {pages}</Text>
          <Button size="sm" variant="secondary" disabled={discover.jobPage >= pages}
            onPress={() => void discover.selectJobs(discover.jobStatus, discover.jobPage + 1)}>下一页</Button>
        </View>
      ) : null}
      keyExtractor={(item) => item.id}
      contentContainerStyle={styles.listContent}
      refreshControl={
        <PullToRefresh
          refreshing={discover.jobsRefreshing}
          onRefresh={() => void discover.loadJobs(true)}
        />
      }
      renderItem={({ item }) => {
        const busy = Boolean(discover.busyJobIds[item.id]);
        const pct =
          item.totalChapters > 0
            ? Math.max(0, Math.min(100, Math.round((item.fetchedChapters / item.totalChapters) * 100)))
            : item.status === 'completed'
              ? 100
              : 0;
        const canCancel = item.status === 'pending' || item.status === 'running';
        const canRetry =
          item.status === 'failed' ||
          item.status === 'partial_completed' ||
          item.status === 'cancelled';

        return (
          <View style={styles.card}>
            <View style={styles.cardTop}>
              <View style={styles.titleBlock}>
                <Text style={styles.title} numberOfLines={1}>
                  {item.title || item.sourceUrl || '未命名任务'}
                </Text>
                <Text style={styles.subtitle} numberOfLines={1}>
                  {item.repairMissing ? '补章 · ' : item.autoRefresh ? '追更 · ' : ''}
                  {item.author ? `${item.author} · ` : ''}
                  {item.sourceName || item.sourceId || '书源'} ·{' '}
                  {formatRelativeTime(item.updatedAt)}
                </Text>
              </View>
              <Chip label={item.repairMissing && item.status === 'running' ? '补章中' : formatSyncJobStatus(item.status)} tone={statusTone(item.status)} />
            </View>

            {item.status === 'skipped' ? (
              <Text style={styles.subtitle}>{item.skippedReason || '已跳过同步'}</Text>
            ) : (
              <View style={styles.progressSection}>
                <View style={styles.progressRow}>
                  <Text style={styles.progressText}>
                    {item.repairMissing ? '已补' : '已抓取'} {item.fetchedChapters} / {item.totalChapters || '—'} 章
                    {item.failedChapters > 0 ? `（${item.repairMissing && item.status === 'partial_completed' ? '待补' : '失败'} ${item.failedChapters}）` : ''}
                  </Text>
                  <Text style={styles.progressPct}>{pct}%</Text>
                </View>
                <View style={styles.track}>
                  <View
                    style={[
                      styles.fill,
                      { width: `${pct}%` },
                      item.status === 'failed' ? styles.fillDanger : null,
                      item.status === 'completed' ? styles.fillSuccess : null,
                    ]}
                  />
                </View>
              </View>
            )}

            {item.errorMessage ? (
              <Text style={styles.errorText} numberOfLines={2}>
                {item.errorMessage}
              </Text>
            ) : null}

            <View style={styles.actions}>
              {item.bookId ? (
                <Button
                  size="sm"
                  icon={<BookOpen size={14} color={t.fgOnAccent} />}
                  onPress={() => router.push(`/reader/${item.bookId}`)}
                >
                  去阅读
                </Button>
              ) : null}

              {canCancel ? (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  icon={<XCircle size={14} color={t.fgPrimary} />}
                  onPress={() => void discover.cancelJob(item.id)}
                >
                  取消任务
                </Button>
              ) : null}

              {canRetry ? (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  icon={<RotateCcw size={14} color={t.accent} />}
                  onPress={() =>
                    void discover.retryJob(
                      item.id,
                      item.status === 'partial_completed' ? 'failed_chapters_only' : 'resume',
                    )
                  }
                >
                  {item.status === 'partial_completed' ? '补抓缺章' : '重试任务'}
                </Button>
              ) : null}
            </View>
          </View>
        );
      }}
      ListEmptyComponent={discover.jobsLoading || discover.jobsError ? null : (
        <EmptyState
          icon={<ListChecks size={36} color={t.fgTertiary} />}
          title="暂无同步任务"
          description={discover.jobStatus ? '试试切换其他任务状态' : '从在线搜书或网址导入开始同步'}
        />
      )}
    />
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    filters: { gap: t.space[3] },
    actionsRow: { gap: t.space[2] },
    listContent: {
      padding: t.space[4],
      gap: t.space[3],
      flexGrow: 1,
    },
    card: {
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[4],
      gap: t.space[3],
    },
    cardTop: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: t.space[2],
    },
    titleBlock: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    title: {
      fontFamily: 'serif',
      fontSize: t.type.body.fontSize + 1,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    subtitle: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgSecondary,
    },
    progressSection: {
      gap: 6,
    },
    progressRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    progressText: {
      flex: 1,
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgSecondary,
    },
    progressPct: {
      fontVariant: ['tabular-nums'],
      fontSize: t.type.caption.fontSize + 1,
      fontWeight: '600',
      color: t.fgPrimary,
    },
    track: {
      height: 5,
      borderRadius: 3,
      backgroundColor: t.bgSubtle,
      overflow: 'hidden',
    },
    fill: {
      height: 5,
      borderRadius: 3,
      backgroundColor: t.accent,
    },
    fillSuccess: {
      backgroundColor: t.success,
    },
    fillDanger: {
      backgroundColor: t.danger,
    },
    errorText: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.danger,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.space[2],
    },
  });
