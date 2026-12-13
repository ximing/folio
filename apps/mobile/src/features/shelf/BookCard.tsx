import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CheckCircle2, Info } from 'lucide-react-native';
import type { Book } from '@folio/dto';
import { BookCover } from '../../components/BookCover';
import {
  computeReadingPercent,
  formatRelativeTime,
  formatSerialStatus,
  formatWordCount,
} from '../../lib/format';
import type { ThemeTokens } from '../../theme/palette';
import { useTheme } from '../../theme/use-theme';

export function BookCard({
  book,
  offlineCached,
  onOpenReader,
  onOpenDetail,
}: {
  book: Book;
  offlineCached: boolean;
  onOpenReader: () => void;
  onOpenDetail: () => void;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);

  const progress = book.readingProgress;
  const percent = computeReadingPercent(
    progress?.chapterIndex,
    progress?.scrollRatio,
    book.chapterCount,
  );
  const progressLabel = progress
    ? `第 ${progress.chapterIndex + 1} 章 · ${percent}%`
    : '尚未开始阅读';
  const timeLabel = progress
    ? formatRelativeTime(progress.updatedAt)
    : formatRelativeTime(book.updatedAt);

  return (
    <Pressable
      onPress={onOpenReader}
      onLongPress={onOpenDetail}
      style={({ pressed }) => [styles.card, pressed ? styles.cardPressed : null]}
    >
      <BookCover title={book.title} author={book.author} coverUrl={book.coverUrl} size="md" />

      <View style={styles.main}>
        <View style={styles.titleRow}>
          <Text style={styles.title} numberOfLines={1}>
            {book.title}
          </Text>
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onOpenDetail();
            }}
            hitSlop={10}
            style={styles.detailBtn}
            accessibilityLabel={`查看《${book.title}》详情`}
          >
            <Info size={18} color={t.fgTertiary} />
          </Pressable>
        </View>

        <View style={styles.metaRow}>
          <Text style={styles.author} numberOfLines={1}>
            {book.author?.trim() || '佚名'}
          </Text>
          <Text style={styles.dot}>·</Text>
          <Text style={styles.metaText}>{formatWordCount(book.wordCount)}</Text>
          {book.chapterCount > 0 ? (
            <>
              <Text style={styles.dot}>·</Text>
              <Text style={styles.metaText}>{book.chapterCount} 章</Text>
            </>
          ) : null}
        </View>

        <View style={styles.badges}>
          {book.category ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{book.category}</Text>
            </View>
          ) : null}
          {book.serialStatus !== 'unknown' ? (
            <View
              style={[
                styles.badge,
                book.serialStatus === 'completed' ? styles.badgeSuccess : styles.badgeAccent,
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  book.serialStatus === 'completed'
                    ? styles.badgeTextSuccess
                    : styles.badgeTextAccent,
                ]}
              >
                {formatSerialStatus(book.serialStatus)}
              </Text>
            </View>
          ) : null}
          {offlineCached ? (
            <View style={[styles.badge, styles.badgeSuccess]}>
              <CheckCircle2 size={11} color={t.success} />
              <Text style={[styles.badgeText, styles.badgeTextSuccess]}>已离线</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.progressSection}>
          <View style={styles.progressRow}>
            <Text style={styles.progressText} numberOfLines={1}>
              {progressLabel}
            </Text>
            <Text style={styles.timeText}>{timeLabel}</Text>
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${percent}%` }]} />
          </View>
        </View>
      </View>
    </Pressable>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    card: {
      flexDirection: 'row',
      gap: t.space[3],
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[3],
    },
    cardPressed: {
      backgroundColor: t.bgHover,
    },
    main: {
      flex: 1,
      minWidth: 0,
      justifyContent: 'space-between',
      gap: 4,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: t.space[2],
    },
    title: {
      flex: 1,
      fontSize: t.type.body.fontSize + 1,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    detailBtn: {
      padding: 2,
    },
    metaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    author: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
      flexShrink: 1,
    },
    dot: {
      fontSize: t.type.caption.fontSize,
      color: t.fgTertiary,
    },
    metaText: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgTertiary,
    },
    badges: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: 2,
    },
    badge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: t.radius.sm,
      backgroundColor: t.bgSubtle,
    },
    badgeAccent: {
      backgroundColor: t.accentSoft,
    },
    badgeSuccess: {
      backgroundColor: t.successSoft,
    },
    badgeText: {
      fontSize: 11,
      color: t.fgSecondary,
      fontWeight: '500',
    },
    badgeTextAccent: {
      color: t.accent,
    },
    badgeTextSuccess: {
      color: t.success,
    },
    progressSection: {
      gap: 5,
      marginTop: 4,
    },
    progressRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: t.space[2],
    },
    progressText: {
      flex: 1,
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgSecondary,
    },
    timeText: {
      fontSize: t.type.caption.fontSize,
      color: t.fgTertiary,
    },
    track: {
      height: 4,
      borderRadius: 2,
      backgroundColor: t.bgSubtle,
      overflow: 'hidden',
    },
    fill: {
      height: 4,
      borderRadius: 2,
      backgroundColor: t.accent,
    },
  });
