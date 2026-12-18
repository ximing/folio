import { useConfirmDialog } from '../../components/ConfirmDialog.js';
import { useCallback, useMemo, useState } from 'react';
import {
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
  CalendarRange,
  Languages,
  ChevronRight,
  Download,
  HardDrive,
  LogOut,
  Palette,
  RefreshCw,
  Trash2,
} from 'lucide-react-native';
import { Button } from '../../components/Button.js';
import { Segments } from '../../components/Segments.js';
import { Screen } from '../../components/Screen.js';
import { formatFileSize } from '../../lib/format.js';
import { AppUpdateService } from '../../services/app-update.service.js';
import { useAuth } from '../../services/auth.service.js';
import { OfflineService } from '../../services/offline.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { themeService, useThemeChoice, type ThemeChoice } from '../../theme/theme.service.js';
import { useTheme } from '../../theme/use-theme.js';
import { formatProgress, progressRatio } from './app-update.js';
import { TranslationSheet } from './TranslationSheet.js';
import { ReaderPrefsSheet } from './ReaderPrefsSheet.js';

const THEME_OPTIONS: readonly { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

export const SettingsHome = observer(function SettingsHome() {
  const t = useTheme();
  const { confirm, dialog } = useConfirmDialog();
  const styles = useMemo(() => createStyles(t), [t]);
  const auth = useAuth();
  const themeChoice = useThemeChoice();
  const offline = useService(OfflineService);
  const update = useService(AppUpdateService);

  const [translationOpen, setTranslationOpen] = useState(false);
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
    confirm({
      title: '清空离线缓存',
      message: `确定清空全部 ${offline.bookCount} 本离线书籍（共 ${formatFileSize(offline.totalBytes)}）吗？不会影响云端书库。`,
      action: '全部清空',
      onConfirm: () => void offline.clearAll(),
    });
  };

  const handleLogout = () => {
    confirm({
      title: '退出登录',
      message: '确定要退出当前账号吗？',
      action: '退出登录',
      onConfirm: () => {
        void auth.logout().then(() => {
          router.replace('/login');
        });
      },
    });
  };

  const ratio = progressRatio(update.bytesDownloaded, update.totalBytes);
  const pct = formatProgress(update.bytesDownloaded, update.totalBytes);

  return (
    <Screen scroll edges={['top']}>
      <Text style={styles.heading}>个人设置</Text>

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
          <Text selectable style={styles.serverText} numberOfLines={1}>{auth.serverUrl}</Text>
        </View>
      </View>

      <Text style={styles.groupTitle}>阅读记录</Text>
      <View style={styles.card}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="我的阅读"
          onPress={() => router.push('/reading')}
          style={({ pressed }) => [styles.rowBetween, pressed && styles.pressed]}
        >
          <View style={styles.cardHeader}>
            <CalendarRange size={18} color={t.accent} />
            <View style={styles.rowText}>
              <Text style={styles.cardTitle}>我的阅读</Text>
              <Text style={styles.cardSub}>统计、阅读日历和年度报告</Text>
            </View>
          </View>
          <ChevronRight size={18} color={t.fgSecondary} />
        </Pressable>
      </View>

      <Text style={styles.groupTitle}>外观与阅读</Text>
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={styles.cardHeader}>
            <Palette size={18} color={t.accent} />
            <Text style={styles.cardTitle}>应用主题</Text>
          </View>
        </View>
        <Segments label="应用主题" options={THEME_OPTIONS} value={themeChoice}
          onChange={(choice) => themeService().setChoice(choice)} />

        <Pressable
          accessibilityRole="button"
          onPress={() => setPrefsOpen(true)}
          style={({ pressed }) => [styles.rowBetween, styles.divider, pressed && styles.pressed]}
        >
          <View style={styles.cardHeader}>
            <BookType size={18} color={t.accent} />
            <View style={styles.rowText}>
              <Text style={styles.cardTitle}>阅读偏好</Text>
              <Text style={styles.cardSub}>翻页方式、主题、字号与行高</Text>
            </View>
          </View>
          <ChevronRight size={18} color={t.fgSecondary} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={() => setTranslationOpen(true)}
          style={({ pressed }) => [styles.rowBetween, styles.divider, pressed && styles.pressed]}
        >
          <View style={styles.cardHeader}>
            <Languages size={18} color={t.accent} />
            <View style={styles.rowText}>
              <Text style={styles.cardTitle}>翻译模型</Text>
              <Text style={styles.cardSub}>模型、密钥与默认翻译方向</Text>
            </View>
          </View>
          <ChevronRight size={18} color={t.fgSecondary} />
        </Pressable>
      </View>

      <Text style={styles.groupTitle}>存储与更新</Text>
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={styles.cardHeader}>
            <HardDrive size={18} color={t.accent} />
            <View style={styles.rowText}>
              <Text style={styles.cardTitle}>离线缓存</Text>
              <Text style={styles.cardSub}>
                {offline.bookCount} 本 · {formatFileSize(offline.totalBytes)}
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
            <Download size={18} color={t.accent} />
            <View style={styles.rowText}>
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
        variant="ghost"
        size="md"
        icon={<LogOut size={16} color={t.danger} />}
        onPress={handleLogout}
        style={styles.logoutBtn}
      >
        退出登录
      </Button>

      {translationOpen && <TranslationSheet onClose={() => setTranslationOpen(false)} />}
      <ReaderPrefsSheet visible={prefsOpen} onClose={() => setPrefsOpen(false)} />
      {dialog}
    </Screen>
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    heading: {
      fontFamily: 'serif',
      fontSize: t.type.heading.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
      marginBottom: t.space[1],
    },
    profileCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[3],
      backgroundColor: t.accentSoft,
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
      backgroundColor: t.bgCard,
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
      fontFamily: 'serif',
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
    divider: { borderTopWidth: 1, borderTopColor: t.border, paddingTop: t.space[3] },
    groupTitle: { color: t.accent, ...t.type.body, fontWeight: '600', marginTop: t.space[1] },
    rowText: { flexShrink: 1 },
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
    serverText: { ...t.type.caption, color: t.fgSecondary },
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
