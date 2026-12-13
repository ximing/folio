import { useMemo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { observer, useService } from '@rabjs/react';
import { Compass, DownloadCloud, Search } from 'lucide-react-native';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Chip';
import { EmptyState } from '../../components/EmptyState';
import { DiscoverService } from '../../services/discover.service';
import type { ThemeTokens } from '../../theme/palette';
import { useTheme } from '../../theme/use-theme';

export const SearchTab = observer(function SearchTab({
  onSynced,
}: {
  onSynced?: () => void;
}) {
  const t = useTheme();
  const styles = useMemo(() => createStyles(t), [t]);
  const discover = useService(DiscoverService);

  return (
    <View style={styles.flex}>
      <View style={styles.searchBar}>
        <View style={styles.inputWrap}>
          <Search size={16} color={t.fgTertiary} />
          <TextInput
            value={discover.keyword}
            onChangeText={(text) => discover.setKeyword(text)}
            onSubmitEditing={() => void discover.search()}
            returnKeyType="search"
            placeholder="输入书名或作者，聚合搜索书源..."
            placeholderTextColor={t.fgTertiary}
            style={styles.input}
          />
        </View>
        <Button
          size="md"
          loading={discover.searching}
          onPress={() => void discover.search()}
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
          <ActivityIndicator size="small" color={t.accent} />
          <Text style={styles.loadingText}>正在并发查询书源...</Text>
        </View>
      ) : (
        <FlatList
          data={discover.results}
          keyExtractor={(item) => `${item.sourceId}:${item.url}`}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => {
            const syncing = Boolean(discover.syncingUrls[item.url]);
            return (
              <View style={styles.card}>
                <View style={styles.cardTop}>
                  <Text style={styles.title} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Chip label={item.sourceName} tone="accent" />
                </View>

                <Text style={styles.author} numberOfLines={1}>
                  作者：{item.author?.trim() || '佚名'}
                </Text>

                {item.latestChapter ? (
                  <Text style={styles.latest} numberOfLines={1}>
                    最新：{item.latestChapter}
                  </Text>
                ) : null}

                <View style={styles.cardFooter}>
                  <Text style={styles.urlText} numberOfLines={1}>
                    {item.url}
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
            );
          }}
          ListEmptyComponent={
            <EmptyState
              icon={<Compass size={36} color={t.fgTertiary} />}
              title={discover.hasSearched ? '未找到相关小说' : '聚合书源找书'}
              description={
                discover.hasSearched
                  ? '可以换一个关键词或只输入书名主干再试'
                  : '输入书名或作者，一键搜索已启用的在线书源并后台同步入库'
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
      backgroundColor: t.bgCard,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.border,
      padding: t.space[4],
      gap: t.space[2],
    },
    cardTop: {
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
    author: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
    latest: {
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
    urlText: {
      flex: 1,
      fontSize: t.type.caption.fontSize,
      color: t.fgTertiary,
    },
  });
