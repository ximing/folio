import { Bookplate } from '../../components/Bookplate.js';
import { useMemo } from 'react';
import { Linking, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { observer, useService } from '@rabjs/react';
import { Button } from '../../components/Button.js';
import { AppUpdateService } from '../../services/app-update.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';
import { formatProgress, progressRatio } from './app-update.js';

export const UpdateHost = observer(function UpdateHost() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const s = useService(AppUpdateService);

  if (!s.forced || !s.remote) return null;
  const remote = s.remote;
  const ratio = progressRatio(s.bytesDownloaded, s.totalBytes);
  const pct = formatProgress(s.bytesDownloaded, s.totalBytes);
  const canInstall = s.phase === 'ready';
  const downloading = s.phase === 'downloading' || s.phase === 'checking';

  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen">
      <ScrollView contentContainerStyle={styles.screen} style={{ backgroundColor: t.bgCanvas }}>
        <Bookplate />
        <Text accessibilityRole="header" style={styles.title}>更新应用</Text>
        <Text style={styles.body}>
          当前版本已过旧，请更新到 v{remote.versionName} 以继续使用。
        </Text>
        {remote.releaseNotes ? (
          <Text style={styles.notes}>{remote.releaseNotes}</Text>
        ) : null}
        {downloading ? (
          <View style={styles.progressBlock}>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${Math.round(ratio * 100)}%` }]} />
            </View>
            <Text style={styles.meta}>{pct || '正在下载更新包...'}</Text>
          </View>
        ) : null}
        {s.phase === 'failed' ? (
          <Text style={styles.error}>{s.error || '下载失败，请重试'}</Text>
        ) : null}
        {s.pendingPermission ? (
          <Text style={styles.meta}>请在系统设置中允许 Folio 安装未知来源应用，返回后将自动继续</Text>
        ) : null}
        <View style={styles.actions}>
          {s.supported ? (
            <Button
              size="lg"
              loading={s.phase === 'installing'}
              disabled={!canInstall && s.phase !== 'failed' && !s.pendingPermission}
              onPress={() => void (s.phase === 'failed' ? s.check({ user: true }) : s.install())}
            >
              {s.phase === 'failed'
                ? '重试下载'
                : s.pendingPermission
                  ? '前往授权安装'
                  : '立即安装'}
            </Button>
          ) : (
            <Button size="lg" onPress={() => void Linking.openURL(remote.apkUrl)}>
              前往下载更新
            </Button>
          )}
        </View>
      </ScrollView>
    </Modal>
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    screen: {
      flexGrow: 1,
      backgroundColor: t.bgCanvas,
      paddingHorizontal: t.space[6],
      paddingVertical: t.space[8],
      justifyContent: 'center',
      gap: t.space[4],
    },
    title: {
      fontSize: t.type.heading.fontSize,
      lineHeight: t.type.heading.lineHeight,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    body: {
      fontSize: t.type.body.fontSize + 1,
      lineHeight: 24,
      color: t.fgSecondary,
    },
    notes: {
      fontSize: t.type.meta.fontSize,
      lineHeight: 20,
      color: t.fgPrimary,
      backgroundColor: t.bgCard,
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[3],
    },
    progressBlock: { gap: t.space[2] },
    track: {
      height: 8,
      borderRadius: 4,
      backgroundColor: t.bgSubtle,
      overflow: 'hidden',
    },
    fill: {
      height: 8,
      borderRadius: 4,
      backgroundColor: t.accent,
    },
    meta: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
    error: {
      fontSize: t.type.meta.fontSize,
      color: t.danger,
    },
    actions: {
      marginTop: t.space[2],
    },
  });
