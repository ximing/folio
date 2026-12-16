import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CheckCircle2, Info } from 'lucide-react-native';
import type { Book } from '@folio/dto';
import { BookCover } from '../../components/BookCover.js';
import {
  computeReadingPercent,
  formatRelativeTime,
  formatSerialStatus,
  formatWordCount,
} from '../../lib/format.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

export function BookCard({
  book,
  tileWidth,
  offlineCached,
  onOpenReader,
  onOpenDetail,
}: {
  book: Book;
  tileWidth?: number;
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

  if (tileWidth) {
    return (
      <View style={[styles.tile, { width: tileWidth }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`阅读《${book.title}》，${progressLabel}`}
          accessibilityHint="长按查看详情"
          onPress={onOpenReader}
          onLongPress={onOpenDetail}
          style={({ pressed }) => [styles.cover, pressed && { opacity: 0.75 }]}
        >
          <BookCover title={book.title} author={book.author} coverUrl={book.coverUrl} size="fluid" />
          {progress && (
            <View style={styles.gridTrack}>
              <View style={[styles.fill, { width: `${percent}%` }]} />
            </View>
          )}
          {offlineCached && (
            <View style={styles.cached}>
              <CheckCircle2 size={14} color={t.success} accessibilityLabel="已离线" />
            </View>
          )}
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onOpenDetail} accessibilityLabel={`查看《${book.title}》详情`}>
          <Text style={styles.tileTitle} numberOfLines={1}>{book.title}</Text>
          <Text style={styles.tileMeta} numberOfLines={1}>
            {progress ? `已读 ${percent}%` : book.author || '佚名'}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onOpenReader}
      onLongPress={onOpenDetail}
      style={({ pressed }) => [styles.card, pressed ? styles.cardPressed : null]}
    >
      <BookCover title={book.title} author={book.author} coverUrl={book.coverUrl} size="md" />

      <View style={styles.main}>
        <View style={styles.titleRow}>
          <Text style={styles.title} numberOfLines={2}>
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
          {book.missingChapterCount > 0 && (
            <Text style={styles.missing}>缺 {book.missingChapterCount} 章</Text>
          )}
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
              {progress ? `续读 · ${progressLabel}` : '开始阅读'}
            </Text>
            <Text style={styles.timeText}>{timeLabel}</Text>
          </View>
          {progress && (
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${percent}%` }]} />
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    tile: { minWidth: 0, gap: t.space[2] },
    cover: { alignItems: 'stretch' },
    gridTrack: {
      position: 'absolute', bottom: 0, right: 0, left: 0,
      height: 4, backgroundColor: t.border, overflow: 'hidden', borderRadius: 2,
    },
    cached: {
      position: 'absolute', top: 5, right: 5,
      borderRadius: t.radius.pill, padding: 3, backgroundColor: t.successSoft,
    },
    tileTitle: { fontFamily: 'serif', color: t.fgPrimary, fontSize: t.type.body.fontSize, fontWeight: '600' },
    tileMeta: { color: t.fgSecondary, fontSize: t.type.meta.fontSize, marginTop: 3 },
    missing: { color: t.warning, fontSize: t.type.caption.fontSize, alignSelf: 'center' },
    card: {
      flexDirection: 'row',
      gap: t.space[3],
      alignItems: 'center',
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: t.borderStrong,
      paddingTop: t.space[1],
      paddingBottom: t.space[4],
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
      fontFamily: 'serif',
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
      color: t.accent,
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
