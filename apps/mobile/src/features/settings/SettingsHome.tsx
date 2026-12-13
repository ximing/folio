import { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import {
  BookType,
  ChevronRight,
  Download,
  HardDrive,
  LogOut,
  Palette,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react-native';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Chip';
import { Screen } from '../../components/Screen';
import { formatFileSize } from '../../lib/format';
import { AppUpdateService } from '../../services/app-update.service';
import { useAuth } from '../../services/auth.service';
import { OfflineService } from '../../services/offline.service';
import type { ThemeTokens } from '../../theme/palette';
import { themeService, useThemeChoice, type ThemeChoice } from '../../theme/theme.service';
import { useTheme } from '../../theme/use-theme';
import { formatProgress, progressRatio } from './app-update';
import { ReaderPrefsSheet } from './ReaderPrefsSheet';

const THEME_OPTIONS: readonly { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色暖纸' },
  { value: 'dark', label: '深色夜读' },
];

export const SettingsHome = observer(function SettingsHome() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const auth = useAuth();
  const themeChoice = useThemeChoice();
  const offline = useService(OfflineService);
  const update = useService(AppUpdateService);

  const [prefsOpen, setPrefsOpen] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void offline.refresh();
    }, [offline]),
  );

  const user = auth.user;
  const displayName = user?.displayName?.trim() || user?.email?.split('@')[0] || 'Folio 读者';
  const initials = displayName.slice(0, 1).toUpperCase();

  const handleClearCache = () => {
    if (offline.bookCount === 0) return;
    Alert.alert(
      '清空离线缓存',
      `确定清空全部 ${offline.bookCount} 本离线书籍（共 ${formatFileSize(offline.totalBytes)}）吗？不会影响云端书库。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '全部清空',
          style: 'destructive',
          onPress: () => void offline.clearAll(),
        },
      ],
    );
  };

  const handleLogout = () => {
    Alert.alert('退出登录', '确定要退出当前账号吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '退出登录',
        style: 'destructive',
        onPress: () => {
          void auth.logout().then(() => {
            router.replace('/login');
          });
        },
      },
    ]);
  };

  const ratio = progressRatio(update.bytesDownloaded, update.totalBytes);
  const pct = formatProgress(update.bytesDownloaded, update.totalBytes);

  return (
    <Screen scroll edges={['top']}>
      <Text style={styles.heading}>我的</Text>

      <View style={styles.profileCard}>
        {user?.avatarUrl ? (
          <Image source={{ uri: user.avatarUrl }} style={styles.avatarImg} />
        ) : (
          <View style={styles.avatarFallback}>
            <Text style={styles.avatarInitials}>{initials}</Text>
          </View>
        )}
        <View style={styles.profileText}>
          <Text style={styles.profileName} numberOfLines={1}>
            {displayName}
          </Text>
          <Text style={styles.profileEmail} numberOfLines={1}>
            {user?.email || '已登录'}
          </Text>
        </View>
      </View>

      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Server size={16} color={t.fgSecondary} />
          <Text style={styles.cardTitle}>当前服务器</Text>
        </View>
        <Text style={styles.serverText} numberOfLines={1}>
          {auth.serverUrl}
        </Text>
      </View>

      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Palette size={16} color={t.fgSecondary} />
          <Text style={styles.cardTitle}>应用主题</Text>
        </View>
        <View style={styles.chipRow}>
          {THEME_OPTIONS.map((opt) => (
            <Chip
              key={opt.value}
              label={opt.label}
              selected={themeChoice === opt.value}
              onPress={() => themeService().setChoice(opt.value)}
            />
          ))}
        </View>
      </View>

      <Pressable
        onPress={() => setPrefsOpen(true)}
        style={({ pressed }) => [styles.card, styles.rowCard, pressed ? styles.pressed : null]}
      >
        <View style={styles.cardHeader}>
          <BookType size={16} color={t.fgSecondary} />
          <View>
            <Text style={styles.cardTitle}>默认阅读排版</Text>
            <Text style={styles.cardSub}>阅读主题、翻页方式、字号与行高</Text>
          </View>
        </View>
        <ChevronRight size={18} color={t.fgTertiary} />
      </Pressable>

      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={styles.cardHeader}>
            <HardDrive size={16} color={t.fgSecondary} />
            <View>
              <Text style={styles.cardTitle}>离线缓存</Text>
              <Text style={styles.cardSub}>
                已缓存 {offline.bookCount} 本 · 共 {formatFileSize(offline.totalBytes)}
              </Text>
            </View>
          </View>
          <Button
            variant="secondary"
            size="sm"
            disabled={offline.bookCount === 0}
            icon={<Trash2 size={14} color={t.fgPrimary} />}
            onPress={handleClearCache}
          >
            清空
          </Button>
        </View>
      </View>

      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={styles.cardHeader}>
            <Download size={16} color={t.fgSecondary} />
            <View>
              <Text style={styles.cardTitle}>应用版本</Text>
              <Text style={styles.cardSub}>
                当前 v{update.current.versionName} ({update.current.versionCode})
                {update.hasUpdate && update.remote
                  ? ` → 新版本 v${update.remote.versionName}`
                  : ''}
              </Text>
            </View>
          </View>
          {update.phase === 'ready' ? (
            <Button size="sm" onPress={() => void update.install()}>
              立即安装
            </Button>
          ) : update.hasUpdate && !update.supported && update.remote ? (
            <Button
              size="sm"
              onPress={() => void Linking.openURL(update.remote!.apkUrl)}
            >
              下载 APK
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              loading={update.phase === 'checking' || update.phase === 'installing'}
              disabled={update.phase === 'downloading'}
              icon={<RefreshCw size={14} color={t.fgPrimary} />}
              onPress={() => void update.pressPrimary()}
            >
              {update.phase === 'downloading'
                ? pct || '下载中'
                : update.phase === 'failed'
                  ? '重试更新'
                  : '检查更新'}
            </Button>
          )}
        </View>

        {update.phase === 'downloading' ? (
          <View style={styles.progressWrap}>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${Math.round(ratio * 100)}%` }]} />
            </View>
            <Text style={styles.cardSub}>
              正在后台下载更新包 {pct ? `(${pct})` : ''}...
            </Text>
          </View>
        ) : null}

        {update.pendingPermission ? (
          <Text style={styles.warnText}>
            请在系统设置中开启「允许安装未知应用」，返回后自动继续安装。
          </Text>
        ) : null}

        {update.error ? <Text style={styles.errorText}>{update.error}</Text> : null}

        {update.hasUpdate && update.remote?.releaseNotes ? (
          <Text style={styles.notesText} numberOfLines={4}>
            {update.remote.releaseNotes}
          </Text>
        ) : null}
      </View>

      <Button
        variant="secondary"
        size="lg"
        icon={<LogOut size={16} color={t.danger} />}
        onPress={handleLogout}
        style={styles.logoutBtn}
      >
        退出登录
      </Button>

      <ReaderPrefsSheet visible={prefsOpen} onClose={() => setPrefsOpen(false)} />
    </Screen>
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    heading: {
      fontSize: t.type.heading.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
      marginBottom: t.space[1],
    },
    profileCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[4],
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[4],
    },
    avatarImg: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: t.bgSubtle,
    },
    avatarFallback: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: t.accentSoft,
      borderWidth: 1,
      borderColor: t.accentBorder,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarInitials: {
      fontSize: 20,
      fontWeight: '700',
      color: t.accent,
    },
    profileText: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    profileName: {
      fontSize: t.type.title.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    profileEmail: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
    card: {
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[4],
      gap: t.space[3],
    },
    rowCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    pressed: {
      backgroundColor: t.bgHover,
    },
    rowBetween: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: t.space[3],
    },
    cardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[3],
      flexShrink: 1,
    },
    cardTitle: {
      fontSize: t.type.body.fontSize,
      fontWeight: '600',
      color: t.fgPrimary,
    },
    cardSub: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgSecondary,
      marginTop: 2,
    },
    serverText: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
      backgroundColor: t.bgSubtle,
      paddingHorizontal: t.space[3],
      paddingVertical: t.space[2],
      borderRadius: t.radius.md,
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.space[2],
    },
    progressWrap: {
      gap: 6,
    },
    track: {
      height: 6,
      borderRadius: 3,
      backgroundColor: t.bgSubtle,
      overflow: 'hidden',
    },
    fill: {
      height: 6,
      borderRadius: 3,
      backgroundColor: t.accent,
    },
    warnText: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.warning,
    },
    errorText: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.danger,
    },
    notesText: {
      fontSize: t.type.caption.fontSize + 1,
      lineHeight: 18,
      color: t.fgSecondary,
      backgroundColor: t.bgSubtle,
      padding: t.space[3],
      borderRadius: t.radius.md,
    },
    logoutBtn: {
      marginTop: t.space[2],
    },
  });
