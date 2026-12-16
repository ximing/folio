import { Field } from '../../components/Field.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ArrowDownUp, Search, X } from 'lucide-react-native';
import type { ChapterSummary } from '@folio/dto';
import { BottomSheet } from '../../components/BottomSheet.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

export const TOC_ITEM_HEIGHT = 52;

export interface TocSheetProps {
  visible: boolean;
  chapters: ChapterSummary[];
  currentChapterIndex: number;
  onSelectChapter: (index: number) => void;
  onClose: () => void;
}

export function TocSheet({
  visible,
  chapters,
  currentChapterIndex,
  onSelectChapter,
  onClose,
}: TocSheetProps) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const listRef = useRef<FlatList<ChapterSummary>>(null);

  const [filter, setFilter] = useState('');
  const [descending, setDescending] = useState(false);

  const filteredChapters = useMemo(() => {
    const ordered = descending ? [...chapters].reverse() : chapters;
    const kw = filter.trim().toLowerCase();
    if (!kw) return ordered;
    return ordered.filter((ch) => ch.title.toLowerCase().includes(kw));
  }, [chapters, descending, filter]);

  useEffect(() => {
    if (!visible) return;
    if (filter.trim()) return;
    if (filteredChapters.length === 0) return;

    const targetPos = filteredChapters.findIndex((item) => item.index === currentChapterIndex);
    if (targetPos < 0) return;

    const timer = setTimeout(() => {
      listRef.current?.scrollToIndex({
        index: targetPos,
        viewPosition: 0.5,
        animated: false,
      });
    }, 60);
    return () => clearTimeout(timer);
  }, [visible, descending, currentChapterIndex, filter, filteredChapters]);

  const getItemLayout = useCallback(
    (_data: ArrayLike<ChapterSummary> | null | undefined, index: number) => ({
      length: TOC_ITEM_HEIGHT,
      offset: TOC_ITEM_HEIGHT * index,
      index,
    }),
    [],
  );

  const renderItem = useCallback(
    ({ item }: { item: ChapterSummary }) => {
      const active = item.index === currentChapterIndex;
      return (
        <Pressable
          onPress={() => {
            onSelectChapter(item.index);
            onClose();
          }}
          style={({ pressed }) => [
            styles.row,
            active ? styles.rowActive : null,
            pressed ? styles.rowPressed : null,
          ]}
        >
          <Text style={[styles.indexBadge, active ? styles.indexBadgeActive : null]}>
            {item.index + 1}
          </Text>
          <Text
            style={[styles.chapterTitle, active ? styles.chapterTitleActive : null]}
            numberOfLines={1}
          >
            {item.title}
          </Text>
          {active ? <Text style={styles.currentTag}>当前</Text> : null}
        </Pressable>
      );
    },
    [currentChapterIndex, onClose, onSelectChapter, styles],
  );

  return (
    <BottomSheet
      visible={visible}
      title={`目录（共 ${chapters.length} 章）`}
      onClose={onClose}
      scrollable={false}
    >
      <View style={styles.toolbar}>
        <View style={styles.searchBox}>
          <Search size={16} color={t.fgTertiary} />
          <Field
            value={filter}
            onChangeText={setFilter}
            placeholder="筛选章节标题..."
            placeholderTextColor={t.fgTertiary}
            style={styles.searchInput}
            returnKeyType="search"
          />
          {filter ? (
            <Pressable onPress={() => setFilter('')} hitSlop={8}>
              <X size={16} color={t.fgTertiary} />
            </Pressable>
          ) : null}
        </View>

        <Pressable
          onPress={() => setDescending((v) => !v)}
          style={({ pressed }) => [styles.sortBtn, pressed ? styles.rowPressed : null]}
        >
          <ArrowDownUp size={15} color={t.fgPrimary} />
          <Text style={styles.sortBtnText}>{descending ? '倒序' : '正序'}</Text>
        </Pressable>
      </View>

      {filteredChapters.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyText}>没有匹配的章节</Text>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={filteredChapters}
          keyExtractor={(item) => String(item.index)}
          style={styles.list}
          getItemLayout={getItemLayout}
          initialNumToRender={16}
          windowSize={7}
          maxToRenderPerBatch={20}
          keyboardShouldPersistTaps="handled"
          onScrollToIndexFailed={({ index }) => {
            listRef.current?.scrollToOffset({
              offset: Math.max(0, index * TOC_ITEM_HEIGHT - TOC_ITEM_HEIGHT * 3),
              animated: false,
            });
          }}
          renderItem={renderItem}
        />
      )}
    </BottomSheet>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
    },
    searchBox: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
      height: 40,
      paddingHorizontal: t.space[3],
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.bgSubtle,
    },
    searchInput: {
      flex: 1,
      fontSize: t.type.meta.fontSize + 1,
      color: t.fgPrimary,
      paddingVertical: 0,
    },
    sortBtn: {
      height: 40,
      paddingHorizontal: t.space[3],
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.bgSubtle,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    sortBtnText: {
      fontSize: t.type.meta.fontSize,
      fontWeight: '600',
      color: t.fgPrimary,
    },
    list: {
      height: 420,
    },
    row: {
      height: TOC_ITEM_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
      paddingHorizontal: t.space[2],
      borderBottomWidth: 1,
      borderBottomColor: t.border,
      borderRadius: t.radius.sm,
    },
    rowActive: {
      backgroundColor: t.accentSoft,
    },
    rowPressed: {
      opacity: 0.72,
    },
    indexBadge: {
      minWidth: 38,
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgTertiary,
      fontVariant: ['tabular-nums'],
    },
    indexBadgeActive: {
      color: t.accent,
      fontWeight: '700',
    },
    chapterTitle: {
      flex: 1,
      fontSize: t.type.meta.fontSize + 1,
      color: t.fgPrimary,
    },
    chapterTitleActive: {
      color: t.accent,
      fontWeight: '700',
    },
    currentTag: {
      fontSize: t.type.caption.fontSize,
      fontWeight: '600',
      color: t.accent,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: t.radius.pill,
      borderWidth: 1,
      borderColor: t.accentBorder,
    },
    emptyBox: {
      height: 160,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyText: {
      fontSize: t.type.meta.fontSize,
      color: t.fgTertiary,
    },
  });
