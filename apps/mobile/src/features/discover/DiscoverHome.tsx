import { useCallback, useMemo, useState } from 'react';
import { AppState, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import { Button } from '../../components/Button';
import { Screen } from '../../components/Screen';
import { DiscoverService } from '../../services/discover.service';
import type { ThemeTokens } from '../../theme/palette';
import { useTheme } from '../../theme/use-theme';
import { SearchTab } from './SearchTab';
import { SyncJobsTab } from './SyncJobsTab';

const sections = [
  { id: 'search', title: '在线搜书' },
  { id: 'url', title: '网址导入' },
  { id: 'jobs', title: '任务队列' },
] as const;
type DiscoverTab = typeof sections[number]['id'];

export const DiscoverHome = observer(function DiscoverHome() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const discover = useService(DiscoverService);
  const [tab, setTab] = useState<DiscoverTab>('search');

  const [draft, setDraft] = useState('');
  const url = draft.trim();
  const valid = url.length <= 1000 && /^https?:\/\/[^\s/]+(?:[/?#]\S*)?$/i.test(url);

  useFocusEffect(
    useCallback(() => {
      if (tab !== 'jobs') return;
      void discover.loadJobs(discover.jobs.length > 0);
      const timer = setInterval(() => {
        if (AppState.currentState !== 'active') return;
        if (discover.jobs.some((job) => job.status === 'pending' || job.status === 'running')) {
          void discover.loadJobs(false, true);
        }
      }, 5000);
      return () => clearInterval(timer);
    }, [tab, discover]),
  );

  const submit = async () => {
    if (!valid || discover.syncingUrls[url]) return;
    Keyboard.dismiss();
    const job = await discover.enqueueSync({ url });
    if (job) {
      setDraft((value) => value.trim() === url ? '' : value);
      setTab((current) => current === 'url' ? 'jobs' : current);
    }
  };

  return (
    <Screen edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.heading}>书源同步</Text>
        <View style={styles.segment}>
          {sections.map(({ id, title }) => (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === id }}
              onPress={() => { Keyboard.dismiss(); setTab(id); }}
              style={[styles.segmentItem, tab === id && styles.segmentActive]}
            >
              <Text style={[styles.segmentText, tab === id && styles.segmentTextActive]}>{title}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {tab === 'search' && (
        <SearchTab onSynced={() => setTab((current) => current === 'search' ? 'jobs' : current)} />
      )}
      {tab === 'jobs' && <SyncJobsTab />}
      {tab === 'url' && (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
          <Text style={styles.label}>书籍详情页网址</Text>
          <TextInput
            accessibilityLabel="书籍详情页网址"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={() => void submit()}
            placeholder="https://"
            placeholderTextColor={t.fgTertiary}
            style={styles.input}
          />
          <Text style={styles.hint}>
            {url.length > 1000 ? '网址长度不能超过 1000 个字符。' : url && !valid ? '请填写完整的 HTTP 或 HTTPS 网址。'
              : '粘贴已支持书源的书籍链接，系统会自动匹配书源。'}
          </Text>
          <Button disabled={!valid} loading={Boolean(discover.syncingUrls[url])}
            onPress={() => void submit()}>开始同步</Button>
        </ScrollView>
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
      minHeight: 42,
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
    form: { padding: t.space[4], gap: t.space[3] },
    label: { fontSize: t.type.body.fontSize, fontWeight: '600', color: t.fgPrimary },
    hint: { ...t.type.meta, color: t.fgSecondary },
    input: {
      backgroundColor: t.bgCard, color: t.fgPrimary, borderColor: t.borderStrong,
      borderWidth: 1, borderRadius: t.radius.md, paddingHorizontal: t.space[3], minHeight: 48,
    },
    segmentTextActive: {
      color: t.accent,
      fontWeight: '700',
    },
  });
