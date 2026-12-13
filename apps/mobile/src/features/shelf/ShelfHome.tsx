import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import { BookOpen, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Chip';
import { EmptyState } from '../../components/EmptyState';
import { Screen } from '../../components/Screen';
import { OfflineService } from '../../services/offline.service';
import { ShelfService } from '../../services/shelf.service';
import type { ThemeTokens } from '../../theme/palette';
import { useTheme } from '../../theme/use-theme';
import { BookCard } from './BookCard';
import { FilterSheet, SORT_OPTIONS } from './FilterSheet';

export const ShelfHome = observer(function ShelfHome() {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const shelf = useService(ShelfService);
  const offline = useService(OfflineService);

  const [searchDraft, setSearchDraft] = useState(shelf.query);
  const [filterOpen, setFilterOpen] = useState(false);

  useEffect(() => {
    void shelf.loadInitial();
    void offline.refresh();
  }, [shelf, offline]);

  useFocusEffect(
    useCallback(() => {
      if (shelf.books.length > 0) {
        void shelf.refresh(true);
      }
      void offline.refresh();
    }, [shelf, offline]),
  );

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
          <Text style={styles.heading}>书架</Text>
          <Text style={styles.totalText}>{shelf.total} 本</Text>
        </View>

        <View style={styles.searchRow}>
          <View style={styles.searchBox}>
            <Search size={16} color={t.fgTertiary} />
            <TextInput
              value={searchDraft}
              onChangeText={setSearchDraft}
              onSubmitEditing={handleSearchSubmit}
              returnKeyType="search"
              placeholder="搜索书名、作者..."
              placeholderTextColor={t.fgTertiary}
              style={styles.searchInput}
            />
            {searchDraft.length > 0 ? (
              <Pressable onPress={handleClearSearch} hitSlop={8}>
                <X size={16} color={t.fgTertiary} />
              </Pressable>
            ) : null}
          </View>

          <Pressable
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

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.quickBar}
        >
          <Chip
            label={`排序：${currentSortLabel}`}
            tone="accent"
            onPress={() => setFilterOpen(true)}
          />
          <Chip
            label="连载中"
            selected={shelf.serialStatus === 'ongoing'}
            onPress={() =>
              void shelf.applyFilters({
                serialStatus: shelf.serialStatus === 'ongoing' ? '' : 'ongoing',
              })
            }
          />
          <Chip
            label="已完结"
            selected={shelf.serialStatus === 'completed'}
            onPress={() =>
              void shelf.applyFilters({
                serialStatus: shelf.serialStatus === 'completed' ? '' : 'completed',
              })
            }
          />
          {shelf.categories.slice(0, 6).map((cat) => (
            <Chip
              key={cat.category}
              label={`${cat.category} ${cat.count}`}
              selected={shelf.category === cat.category}
              onPress={() =>
                void shelf.applyFilters({
                  category:
                    shelf.category === cat.category
                      ? ''
                      : (cat.category as typeof shelf.category),
                })
              }
            />
          ))}
        </ScrollView>
      </View>

      {shelf.loading && shelf.books.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator size="small" color={t.accent} />
          <Text style={styles.loadingText}>正在加载书架...</Text>
        </View>
      ) : shelf.error && shelf.books.length === 0 ? (
        <EmptyState
          title="加载书架失败"
          description={shelf.error}
          action={<Button onPress={() => void shelf.loadInitial()}>重新加载</Button>}
        />
      ) : (
        <FlatList
          data={shelf.books}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={shelf.refreshing}
              onRefresh={() => void shelf.refresh(false)}
              tintColor={t.accent}
            />
          }
          renderItem={({ item }) => (
            <BookCard
              book={item}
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
                  : '书架还是空的'
              }
              description={
                shelf.query || shelf.activeFilterCount > 0
                  ? '试试调整搜索词或清除筛选条件'
                  : '前往「书源」搜索并同步第一本小说，或在网页端上传 TXT'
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
                <ActivityIndicator size="small" color={t.accent} />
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
      paddingBottom: t.space[2],
      gap: t.space[3],
      borderBottomWidth: 1,
      borderBottomColor: t.border,
      backgroundColor: t.bgCanvas,
    },
    headerTop: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    heading: {
      fontSize: t.type.heading.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    totalText: {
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
      height: 40,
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
      width: 40,
      height: 40,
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
    quickBar: {
      gap: t.space[2],
      paddingBottom: 2,
    },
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
