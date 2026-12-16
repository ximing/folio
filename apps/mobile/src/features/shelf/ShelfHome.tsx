import { PullToRefresh } from '../../components/PullToRefresh.js';
import { Bookplate } from '../../components/Bookplate.js';
import { ContinueReading } from './ContinueReading.js';
import { Field } from '../../components/Field.js';
import { Spinner } from '../../components/Spinner.js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  useWindowDimensions,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import { ArrowDownWideNarrow, BookOpen, LayoutGrid, List, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { Button } from '../../components/Button.js';
import { EmptyState } from '../../components/EmptyState.js';
import { Screen } from '../../components/Screen.js';
import { OfflineService } from '../../services/offline.service.js';
import { ShelfService } from '../../services/shelf.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';
import { BookCard } from './BookCard.js';
import { FilterSheet, SORT_OPTIONS } from './FilterSheet.js';

const VIEW_KEY = 'folio.library.view';

export const ShelfHome = observer(function ShelfHome() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const shelf = useService(ShelfService);
  const offline = useService(OfflineService);

  const [searchDraft, setSearchDraft] = useState(shelf.query);
  const [filterOpen, setFilterOpen] = useState(false);

  const [grid, setGrid] = useState<boolean | null>(null);
  useEffect(() => {
    let mounted = true;
    void AsyncStorage.getItem(VIEW_KEY).then((value) => {
      if (mounted) setGrid((current) => current ?? (value !== 'list'));
    }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  const toggleLayout = () => {
    setGrid(!grid);
    void AsyncStorage.setItem(VIEW_KEY, grid ? 'list' : 'grid').catch(() => undefined);
  };

  const { width, fontScale } = useWindowDimensions();
  const available = width - 2 * t.space[4] + t.space[3];
  const columns = grid ? Math.max(2, Math.floor(available / (112 * fontScale))) : 1;
  const tileWidth = Math.floor(available / columns - t.space[3]);

  useFocusEffect(
    useCallback(() => {
      if (shelf.books.length) void shelf.refresh(true);
      else void shelf.loadInitial();
      void offline.refresh();
    }, [shelf, offline]),
  );

  const recent = !shelf.query && shelf.activeFilterCount === 0 && shelf.sort === 'last_read_desc'
    ? shelf.books.find((book) => book.readingProgress)
    : undefined;
  const currentSortLabel =
    SORT_OPTIONS.find((opt) => opt.value === shelf.sort)?.label ?? '最近阅读';

  const handleSearchSubmit = () => {
    void shelf.applyFilters({ query: searchDraft });
  };

  const handleClearSearch = () => {
    setSearchDraft('');
    void shelf.applyFilters({ query: '' });
  };

  return (
    <Screen edges={['top']}>
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <Bookplate />
          <Text style={styles.totalText} numberOfLines={1}>
            {shelf.loading && !shelf.books.length ? '加载中…' : `${shelf.total.toLocaleString()} 本`}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={grid ? '切换列表' : '切换封面网格'}
            onPress={toggleLayout}
            style={styles.viewToggle}
          >
            {grid ? <List size={21} color={t.fgPrimary} /> : <LayoutGrid size={20} color={t.fgPrimary} />}
          </Pressable>
        </View>

        <View style={styles.searchRow}>
          <View style={styles.searchBox}>
            <Search size={16} color={t.fgTertiary} />
            <Field
              value={searchDraft}
              onChangeText={setSearchDraft}
              onSubmitEditing={handleSearchSubmit}
              returnKeyType="search"
              accessibilityLabel="搜索书库"
              placeholder="搜索书名或作者"
              placeholderTextColor={t.fgTertiary}
              style={styles.searchInput}
            />
            {searchDraft.length > 0 ? (
              <Pressable accessibilityLabel="清空搜索" onPress={handleClearSearch} hitSlop={8}>
                <X size={16} color={t.fgTertiary} />
              </Pressable>
            ) : null}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="排序与筛选"
            onPress={() => setFilterOpen(true)}
            style={[
              styles.filterBtn,
              shelf.activeFilterCount > 0 ? styles.filterBtnActive : null,
            ]}
          >
            <SlidersHorizontal
              size={18}
              color={shelf.activeFilterCount > 0 ? t.accent : t.fgSecondary}
            />
            {shelf.activeFilterCount > 0 ? (
              <View style={styles.filterBadge}>
                <Text style={styles.filterBadgeText}>{shelf.activeFilterCount}</Text>
              </View>
            ) : null}
          </Pressable>
        </View>

        <View style={styles.quickBar}>
          {(['', 'ongoing', 'completed'] as const).map((status, index) => {
            const active = shelf.serialStatus === status;
            return (
              <Pressable
                key={status || 'all'}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[styles.status, active && styles.activeStatus]}
                onPress={() => void shelf.applyFilters({ serialStatus: status })}
              >
                <Text style={[styles.statusLabel, active && styles.activeLabel]}>
                  {['全部', '连载', '完结'][index]}
                </Text>
              </Pressable>
            );
          })}
          <Pressable style={styles.sort} onPress={() => setFilterOpen(true)}>
            <ArrowDownWideNarrow size={15} color={t.fgSecondary} />
            <Text style={styles.sortLabel} numberOfLines={1}>{currentSortLabel}</Text>
          </Pressable>
        </View>
        {shelf.category || shelf.selectedTag ? (
          <Pressable
            accessibilityLabel="清除分类和标签"
            style={styles.applied}
            onPress={() => void shelf.applyFilters({ category: '', selectedTag: '' })}
          >
            <Text numberOfLines={1} style={styles.activeLabel}>
              {[shelf.category === 'uncategorized' ? '未分类' : shelf.category, shelf.selectedTag].filter(Boolean).join(' · ')}
            </Text>
            <X size={14} color={t.accent} />
          </Pressable>
        ) : null}
      </View>

      {shelf.loading && shelf.books.length === 0 ? (
        <View style={styles.center}>
          <Spinner color={t.accent} />
          <Text style={styles.loadingText}>正在加载书库...</Text>
        </View>
      ) : shelf.error && shelf.books.length === 0 ? (
        <EmptyState
          title="加载书库失败"
          description={shelf.error}
          action={<Button onPress={() => void shelf.loadInitial()}>重新加载</Button>}
        />
      ) : (
        <FlatList
          key={columns}
          numColumns={columns}
          columnWrapperStyle={grid ? styles.gridRow : undefined}
          keyboardDismissMode="on-drag"
          data={shelf.books}
          extraData={offline.books}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <PullToRefresh
              refreshing={shelf.refreshing}
              onRefresh={() => void shelf.refresh(false)}
            />
          }
          ListHeaderComponent={recent ? <ContinueReading book={recent} /> : null}
          renderItem={({ item }) => (
            <BookCard
              book={item}
              tileWidth={grid ? tileWidth : undefined}
              offlineCached={offline.isCached(item.id)}
              onOpenReader={() => router.push(`/reader/${item.id}`)}
              onOpenDetail={() => router.push(`/book/${item.id}`)}
            />
          )}
          onEndReachedThreshold={0.4}
          onEndReached={() => void shelf.loadMore()}
          ListEmptyComponent={
            <EmptyState
              icon={<BookOpen size={36} color={t.fgTertiary} />}
              title={
                shelf.query || shelf.activeFilterCount > 0
                  ? '没有匹配的书籍'
                  : '书库还是空的'
              }
              description={
                shelf.query || shelf.activeFilterCount > 0
                  ? '试试调整搜索词或清除筛选条件'
                  : '前往「同步」搜索并同步第一本小说，或在网页端上传 TXT'
              }
              action={
                shelf.query || shelf.activeFilterCount > 0 ? (
                  <Button
                    variant="secondary"
                    onPress={() => {
                      setSearchDraft('');
                      void shelf.resetFilters();
                    }}
                  >
                    清除筛选
                  </Button>
                ) : (
                  <Button onPress={() => router.push('/(tabs)/discover')}>去书源找书</Button>
                )
              }
            />
          }
          ListFooterComponent={
            shelf.loadingMore ? (
              <View style={styles.footerLoader}>
                <Spinner color={t.accent} />
              </View>
            ) : null
          }
        />
      )}

      <FilterSheet
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        sort={shelf.sort}
        category={shelf.category}
        serialStatus={shelf.serialStatus}
        selectedTag={shelf.selectedTag}
        categories={shelf.categories}
        tags={shelf.tags}
        onChangeSort={(next) => void shelf.applyFilters({ sort: next })}
        onChangeCategory={(next) => void shelf.applyFilters({ category: next })}
        onChangeSerialStatus={(next) => void shelf.applyFilters({ serialStatus: next })}
        onChangeTag={(next) => void shelf.applyFilters({ selectedTag: next })}
        onReset={() => {
          setSearchDraft('');
          void shelf.resetFilters();
        }}
      />
    </Screen>
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    header: {
      paddingHorizontal: t.space[4],
      paddingTop: t.space[2],
      gap: t.space[2],
      borderBottomWidth: 1,
      borderBottomColor: t.border,
      backgroundColor: t.bgCanvas,
    },
    headerTop: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
    },
    totalText: {
      flex: 1,
      textAlign: 'right',
      fontSize: t.type.meta.fontSize,
      color: t.fgTertiary,
    },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
    },
    searchBox: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
      height: 44,
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.bgCard,
      paddingHorizontal: t.space[3],
    },
    searchInput: {
      flex: 1,
      fontSize: t.type.meta.fontSize + 1,
      color: t.fgPrimary,
      paddingVertical: 0,
    },
    filterBtn: {
      width: 44,
      height: 44,
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.bgCard,
      alignItems: 'center',
      justifyContent: 'center',
      position: 'relative',
    },
    filterBtnActive: {
      borderColor: t.accentBorder,
      backgroundColor: t.accentSoft,
    },
    filterBadge: {
      position: 'absolute',
      top: 4,
      right: 4,
      minWidth: 14,
      height: 14,
      borderRadius: 7,
      backgroundColor: t.accent,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 3,
    },
    filterBadgeText: {
      fontSize: 9,
      fontWeight: '700',
      color: t.fgOnAccent,
    },
    viewToggle: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    quickBar: { flexDirection: 'row', alignItems: 'center', gap: t.space[4] },
    status: {
      minHeight: 40,
      justifyContent: 'center',
      paddingHorizontal: 2,
      borderBottomWidth: 2,
      borderBottomColor: t.bgCanvas,
    },
    activeStatus: { borderBottomColor: t.accent },
    statusLabel: { fontSize: t.type.body.fontSize, color: t.fgSecondary },
    activeLabel: { color: t.accent, fontWeight: '700', flexShrink: 1 },
    sort: {
      marginLeft: 'auto',
      minHeight: 40,
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 1,
      gap: 4,
    },
    sortLabel: { color: t.fgSecondary, fontSize: t.type.meta.fontSize, flexShrink: 1 },
    applied: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      alignSelf: 'flex-start',
      backgroundColor: t.accentSoft,
      borderRadius: t.radius.sm,
      padding: t.space[2],
      marginBottom: t.space[2],
    },
    gridRow: { gap: t.space[3], marginBottom: t.space[2] },
    listContent: {
      padding: t.space[4],
      gap: t.space[3],
      flexGrow: 1,
    },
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
    footerLoader: {
      paddingVertical: t.space[4],
      alignItems: 'center',
    },
  });
