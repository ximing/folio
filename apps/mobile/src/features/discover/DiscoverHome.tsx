import { Segments } from '../../components/Segments.js';
import { Field } from '../../components/Field.js';
import { useCallback, useMemo, useState } from 'react';
import { AppState, Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import { Button } from '../../components/Button.js';
import { Screen } from '../../components/Screen.js';
import { DiscoverService } from '../../services/discover.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';
import { SearchTab } from './SearchTab.js';
import { SyncJobsTab } from './SyncJobsTab.js';

const sections = [
  { value: 'search', label: '在线搜书' },
  { value: 'url', label: '网址导入' },
  { value: 'jobs', label: '任务队列' },
] as const;
type DiscoverTab = typeof sections[number]['value'];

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
        <Segments label="书源操作" options={sections} value={tab}
          onChange={(value) => { Keyboard.dismiss(); setTab(value); }} />
      </View>

      {tab === 'search' && (
        <SearchTab onSynced={() => setTab((current) => current === 'search' ? 'jobs' : current)} />
      )}
      {tab === 'jobs' && <SyncJobsTab />}
      {tab === 'url' && (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
          <Text style={styles.label}>书籍详情页网址</Text>
          <Field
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
      fontFamily: 'serif',
      fontSize: t.type.heading.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    form: {
      margin: t.space[4], padding: t.space[4], gap: t.space[3],
      borderRadius: t.radius.lg, backgroundColor: t.bgCard,
    },
    label: { fontSize: t.type.body.fontSize, fontWeight: '600', color: t.fgPrimary },
    hint: { ...t.type.meta, color: t.fgSecondary },
    input: {
      backgroundColor: t.bgCanvas, color: t.fgPrimary, borderColor: t.borderStrong,
      borderWidth: 1, borderRadius: t.radius.md, paddingHorizontal: t.space[3], minHeight: 48,
    },
  });
