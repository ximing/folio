import { BookCover } from '../../components/BookCover.js';
import { Field } from '../../components/Field.js';
import { Spinner } from '../../components/Spinner.js';
import { useMemo } from 'react';
import {
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { observer, useService } from '@rabjs/react';
import { Compass, DownloadCloud, Search, X } from 'lucide-react-native';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import { EmptyState } from '../../components/EmptyState.js';
import { DiscoverService } from '../../services/discover.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';

export const SearchTab = observer(function SearchTab({
  onSynced,
}: {
  onSynced?: () => void;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const discover = useService(DiscoverService);

  const search = () => {
    Keyboard.dismiss();
    void discover.search();
  };

  return (
    <View style={styles.flex}>
      <View style={styles.searchBar}>
        <View style={styles.inputWrap}>
          <Search size={16} color={t.fgTertiary} />
          <Field
            value={discover.keyword}
            onChangeText={(text) => discover.setKeyword(text)}
            onSubmitEditing={search}
            returnKeyType="search"
            accessibilityLabel="搜索在线书源"
            placeholder="搜索书名或作者"
            placeholderTextColor={t.fgTertiary}
            style={styles.input}
          />
          {discover.keyword.length > 0 && (
            <Pressable hitSlop={8} accessibilityLabel="清除关键词" onPress={() => discover.setKeyword('')}>
              <X size={16} color={t.fgSecondary} />
            </Pressable>
          )}
        </View>
        <Button
          size="md"
          loading={discover.searching}
          disabled={!discover.keyword.trim()}
          onPress={search}
        >
          搜索
        </Button>
      </View>

      {discover.searchErrors.length > 0 ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText} numberOfLines={2}>
            部分书源响应异常：{discover.searchErrors.map((e) => e.sourceName).join('、')}
          </Text>
        </View>
      ) : null}

      {discover.searching && discover.results.length === 0 ? (
        <View style={styles.center}>
          <Spinner color={t.accent} />
          <Text style={styles.loadingText}>正在搜索书源…</Text>
        </View>
      ) : (
        <FlatList
          data={discover.results}
          extraData={discover.syncingUrls}
          ListHeaderComponent={discover.results.length ? (
            <Text style={styles.author}>{discover.results.length} 条结果 · 选择书源同步入库</Text>
          ) : null}
          keyExtractor={(item) => `${item.sourceId}:${item.url}`}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => {
            const syncing = Boolean(discover.syncingUrls[item.url]);
            return (
              <View style={styles.card}>
                <BookCover title={item.title} author={item.author} size="sm" />
                <View style={styles.flex}>
                  <View style={styles.cardTop}>
                    <Text style={styles.title} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <Chip label={item.sourceName} tone="accent" />
                  </View>

                  <Text style={styles.author} numberOfLines={1}>
                    {item.author?.trim() || '佚名'}
                  </Text>

                  <View style={styles.cardFooter}>
                    <Text style={styles.latest} numberOfLines={2} selectable>
                      {item.latestChapter ? `最新 · ${item.latestChapter}` : item.url}
                    </Text>
                    <Button
                      size="sm"
                      loading={syncing}
                      icon={<DownloadCloud size={14} color={t.fgOnAccent} />}
                      onPress={() => {
                        void discover.enqueueSync(item).then((job) => {
                          if (job) onSynced?.();
                        });
                      }}
                    >
                      同步入库
                    </Button>
                  </View>
                </View>
              </View>
            );
          }}
          ListEmptyComponent={
            <EmptyState
              icon={<Compass size={36} color={t.fgTertiary} />}
              action={discover.searchErrorMsg ? <Button onPress={search}>重试</Button> : undefined}
              title={discover.searchErrorMsg ? '搜索失败' : discover.hasSearched ? '未找到相关小说' : '想读哪本书？'}
              description={
                discover.searchErrorMsg ?? (discover.hasSearched
                  ? '可以换一个关键词或只输入书名主干再试'
                  : '输入书名或作者，搜索已启用的书源。也可以切到「网址导入」粘贴链接。')
              }
            />
          }
        />
      )}
    </View>
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    flex: {
      flex: 1,
    },
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
      paddingHorizontal: t.space[4],
      paddingVertical: t.space[3],
      borderBottomWidth: 1,
      borderBottomColor: t.border,
    },
    inputWrap: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
      height: 42,
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.borderStrong,
      backgroundColor: t.bgCard,
      paddingHorizontal: t.space[3],
    },
    input: {
      flex: 1,
      fontSize: t.type.meta.fontSize + 1,
      color: t.fgPrimary,
      paddingVertical: 0,
    },
    errorBanner: {
      marginHorizontal: t.space[4],
      marginTop: t.space[3],
      paddingHorizontal: t.space[3],
      paddingVertical: t.space[2],
      borderRadius: t.radius.md,
      backgroundColor: t.warningSoft,
      borderWidth: 1,
      borderColor: t.warningBorder,
    },
    errorBannerText: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.warning,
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
    listContent: {
      padding: t.space[4],
      gap: t.space[3],
      flexGrow: 1,
    },
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[4],
      gap: t.space[2],
    },
    cardTop: {
      marginBottom: 4,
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
    author: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
    latest: {
      flex: 1,
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgTertiary,
    },
    cardFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: t.space[3],
      marginTop: t.space[1],
    },
  });
