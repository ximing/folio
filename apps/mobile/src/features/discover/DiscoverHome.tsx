import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import { Screen } from '../../components/Screen';
import { DiscoverService } from '../../services/discover.service';
import type { ThemeTokens } from '../../theme/palette';
import { useTheme } from '../../theme/use-theme';
import { SearchTab } from './SearchTab';
import { SyncJobsTab } from './SyncJobsTab';

type DiscoverTab = 'search' | 'jobs';

export const DiscoverHome = observer(function DiscoverHome() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const discover = useService(DiscoverService);
  const [tab, setTab] = useState<DiscoverTab>('search');

  useFocusEffect(
    useCallback(() => {
      if (tab === 'jobs') {
        void discover.loadJobs(discover.jobs.length > 0);
      }
    }, [tab, discover]),
  );

  const switchTab = (next: DiscoverTab) => {
    setTab(next);
    if (next === 'jobs') {
      void discover.loadJobs(discover.jobs.length > 0);
    }
  };

  return (
    <Screen edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.heading}>书源</Text>
        <View style={styles.segment}>
          <Pressable
            onPress={() => switchTab('search')}
            style={[styles.segmentItem, tab === 'search' ? styles.segmentActive : null]}
          >
            <Text style={[styles.segmentText, tab === 'search' ? styles.segmentTextActive : null]}>
              聚合搜书
            </Text>
          </Pressable>
          <Pressable
            onPress={() => switchTab('jobs')}
            style={[styles.segmentItem, tab === 'jobs' ? styles.segmentActive : null]}
          >
            <Text style={[styles.segmentText, tab === 'jobs' ? styles.segmentTextActive : null]}>
              同步任务
            </Text>
          </Pressable>
        </View>
      </View>

      {tab === 'search' ? (
        <SearchTab onSynced={() => switchTab('jobs')} />
      ) : (
        <SyncJobsTab />
      )}
    </Screen>
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    header: {
      paddingHorizontal: t.space[4],
      paddingTop: t.space[2],
      paddingBottom: t.space[3],
      gap: t.space[3],
      borderBottomWidth: 1,
      borderBottomColor: t.border,
    },
    heading: {
      fontSize: t.type.heading.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    segment: {
      flexDirection: 'row',
      backgroundColor: t.bgSubtle,
      borderRadius: t.radius.md,
      padding: 3,
      gap: 4,
    },
    segmentItem: {
      flex: 1,
      height: 36,
      borderRadius: t.radius.sm + 2,
      alignItems: 'center',
      justifyContent: 'center',
    },
    segmentActive: {
      backgroundColor: t.bgCard,
    },
    segmentText: {
      fontSize: t.type.meta.fontSize + 1,
      fontWeight: '500',
      color: t.fgSecondary,
    },
    segmentTextActive: {
      color: t.fgPrimary,
      fontWeight: '700',
    },
  });
