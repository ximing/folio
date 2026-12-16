import { Field } from '../../components/Field.js';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  BOOK_CATEGORIES,
  type BookSerialStatus,
  type BookSort,
  type CategoryCount,
  type TagCount,
} from '@folio/dto';
import { BottomSheet } from '../../components/BottomSheet.js';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import type { CategoryFilter } from '../../services/shelf.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

export const SORT_OPTIONS: readonly { value: BookSort; label: string }[] = [
  { value: 'last_read_desc', label: '最近阅读' },
  { value: 'updated_desc', label: '最近更新' },
  { value: 'created_desc', label: '最新入库' },
  { value: 'title_asc', label: '书名排序' },
];

const SERIAL_OPTIONS: readonly { value: '' | BookSerialStatus; label: string }[] = [
  { value: '', label: '全部状态' },
  { value: 'ongoing', label: '连载中' },
  { value: 'completed', label: '已完结' },
];

export function FilterSheet({
  visible,
  onClose,
  sort,
  category,
  serialStatus,
  selectedTag,
  categories,
  tags,
  onChangeSort,
  onChangeCategory,
  onChangeSerialStatus,
  onChangeTag,
  onReset,
}: {
  visible: boolean;
  onClose: () => void;
  sort: BookSort;
  category: CategoryFilter;
  serialStatus: '' | BookSerialStatus;
  selectedTag: string;
  categories: CategoryCount[];
  tags: TagCount[];
  onChangeSort: (next: BookSort) => void;
  onChangeCategory: (next: CategoryFilter) => void;
  onChangeSerialStatus: (next: '' | BookSerialStatus) => void;
  onChangeTag: (next: string) => void;
  onReset: () => void;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);

  const [keyword, setKeyword] = useState('');
  const [limit, setLimit] = useState(24);
  const query = keyword.trim().toLowerCase();
  const matches = query ? tags.filter((tag) => tag.name.toLowerCase().includes(query)) : tags;

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of categories) map.set(c.category, c.count);
    return map;
  }, [categories]);

  return (
    <BottomSheet visible={visible} title="排序与筛选" onClose={onClose}>
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>排序方式</Text>
        <View style={styles.chipWrap}>
          {SORT_OPTIONS.map((opt) => (
            <Chip
              key={opt.value}
              label={opt.label}
              selected={sort === opt.value}
              onPress={() => onChangeSort(opt.value)}
            />
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>连载状态</Text>
        <View style={styles.chipWrap}>
          {SERIAL_OPTIONS.map((opt) => (
            <Chip
              key={opt.value || 'all'}
              label={opt.label}
              selected={serialStatus === opt.value}
              onPress={() => onChangeSerialStatus(opt.value)}
            />
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>书籍分类</Text>
        <View style={styles.chipWrap}>
          <Chip
            label="全部分类"
            selected={category === ''}
            onPress={() => onChangeCategory('')}
          />
          {BOOK_CATEGORIES.map((cat) => {
            const count = categoryCounts.get(cat);
            return (
              <Chip
                key={cat}
                label={count !== undefined ? `${cat} (${count})` : cat}
                selected={category === cat}
                onPress={() => onChangeCategory(category === cat ? '' : cat)}
              />
            );
          })}
          <Chip
            label="未分类"
            selected={category === 'uncategorized'}
            onPress={() =>
              onChangeCategory(category === 'uncategorized' ? '' : 'uncategorized')
            }
          />
        </View>
      </View>

      {tags.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>标签 · {matches.length}</Text>
          <Field
            accessibilityLabel="搜索标签"
            placeholder="搜索全部标签"
            placeholderTextColor={t.fgTertiary}
            style={styles.search}
            value={keyword}
            onChangeText={(text) => { setKeyword(text); setLimit(24); }}
          />
          <View style={styles.chipWrap}>
            <Chip
              label="全部标签"
              selected={selectedTag === ''}
              onPress={() => onChangeTag('')}
            />
            {matches.slice(0, limit).map((tag) => (
              <Chip
                key={tag.name}
                label={`${tag.name} (${tag.count})`}
                selected={selectedTag === tag.name}
                onPress={() => onChangeTag(selectedTag === tag.name ? '' : tag.name)}
              />
            ))}
          </View>
          {matches.length > limit && (
            <Button size="sm" variant="ghost" onPress={() => setLimit(limit + 24)}>更多标签</Button>
          )}
        </View>
      ) : null}

      <View style={styles.footer}>
        <Button variant="secondary" style={styles.footerBtn} onPress={() => { setKeyword(''); setLimit(24); onReset(); }}>
          重置筛选
        </Button>
        <Button style={styles.footerBtn} onPress={onClose}>
          完成
        </Button>
      </View>
    </BottomSheet>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    search: {
      color: t.fgPrimary, backgroundColor: t.bgCanvas, borderRadius: t.radius.md,
      paddingHorizontal: t.space[3], minHeight: 42,
    },
    section: {
      gap: t.space[2],
    },
    sectionTitle: {
      fontSize: t.type.meta.fontSize,
      fontWeight: '600',
      color: t.fgSecondary,
    },
    chipWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.space[2],
    },
    footer: {
      flexDirection: 'row',
      gap: t.space[3],
      marginTop: t.space[2],
    },
    footerBtn: {
      flex: 1,
    },
  });
