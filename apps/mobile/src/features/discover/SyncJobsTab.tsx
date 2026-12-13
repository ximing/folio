import { useMemo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import { BookOpen, ListChecks, RotateCcw, XCircle } from 'lucide-react-native';
import type { SyncJobStatus } from '@folio/dto';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Chip';
import { EmptyState } from '../../components/EmptyState';
import { formatRelativeTime, formatSyncJobStatus } from '../../lib/format';
import { DiscoverService } from '../../services/discover.service';
import type { ThemeTokens } from '../../theme/palette';
import { useTheme } from '../../theme/use-theme';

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

  if (discover.jobsLoading && discover.jobs.length === 0) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="small" color={t.accent} />
        <Text style={styles.loadingText}>正在加载同步任务...</Text>
      </View>
    );
  }

  if (discover.jobsError && discover.jobs.length === 0) {
    return (
      <EmptyState
        title="加载失败"
        description={discover.jobsError}
        action={<Button onPress={() => void discover.loadJobs(false)}>重试</Button>}
      />
    );
  }

  return (
    <FlatList
      data={discover.jobs}
      keyExtractor={(item) => item.id}
      contentContainerStyle={styles.listContent}
      refreshControl={
        <RefreshControl
          refreshing={discover.jobsRefreshing}
          onRefresh={() => void discover.loadJobs(true)}
          tintColor={t.accent}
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
                  {item.title || '未命名任务'}
                </Text>
                <Text style={styles.subtitle} numberOfLines={1}>
                  {item.author ? `${item.author} · ` : ''}
                  {item.sourceName || item.sourceId || '书源'} ·{' '}
                  {formatRelativeTime(item.updatedAt)}
                </Text>
              </View>
              <Chip label={formatSyncJobStatus(item.status)} tone={statusTone(item.status)} />
            </View>

            <View style={styles.progressSection}>
              <View style={styles.progressRow}>
                <Text style={styles.progressText}>
                  已抓取 {item.fetchedChapters} / {item.totalChapters || '—'} 章
                  {item.failedChapters > 0 ? `（失败 ${item.failedChapters}）` : ''}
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
      ListEmptyComponent={
        <EmptyState
          icon={<ListChecks size={36} color={t.fgTertiary} />}
          title="暂无同步任务"
          description="在「聚合搜书」中找到小说并点击同步入库后，任务进度会显示在这里"
        />
      }
    />
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: t.space[2],
    },
    loadingText: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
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
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgSecondary,
    },
    progressPct: {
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
