import { Field } from '../../components/Field.js';
import { Spinner } from '../../components/Spinner.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Search, X } from 'lucide-react-native';
import type { InBookSearchMatch, InBookSearchResponse } from '@folio/dto';
import { BottomSheet } from '../../components/BottomSheet.js';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import { client } from '../../lib/api.js';
import { humanError } from '../../lib/errors.js';
import type { ReaderThemeId, ThemeTokens } from '../../theme/palette.js';
import { useReaderTheme, useTheme } from '../../theme/use-theme.js';
import { searchOfflineBook } from './chapter-cache.js';
import { HighlightedText } from './HighlightedText.js';

export interface InBookSearchSheetProps {
  visible: boolean;
  bookId: string;
  readerThemeId: ReaderThemeId;
  initialQuery?: string;
  onSelectMatch: (chapterIndex: number, query: string) => void;
  onClose: () => void;
}

export function InBookSearchSheet({
  visible,
  bookId,
  readerThemeId,
  initialQuery = '',
  onSelectMatch,
  onClose,
}: InBookSearchSheetProps) {
  const t = useTheme();
  const rt = useReaderTheme(readerThemeId);
  const styles = useMemo(() => createStyles(t), [t]);

  const [input, setInput] = useState(initialQuery);
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [result, setResult] = useState<InBookSearchResponse | null>(null);
  const [source, setSource] = useState<'online' | 'offline' | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible && initialQuery && !input) {
      setInput(initialQuery);
    }
  }, [initialQuery, input, visible]);

  const runSearch = useCallback(
    async (rawQuery: string) => {
      const q = rawQuery.trim();
      if (!q) return;
      setLoading(true);
      setError(null);
      setSubmittedQuery(q);

      try {
        const remote = await client.searchInBook(bookId, q, 50);
        setResult(remote);
        setSource('online');
      } catch (err) {
        const offline = await searchOfflineBook(bookId, q, 50);
        if (offline) {
          setResult(offline);
          setSource('offline');
        } else {
          setResult(null);
          setSource(null);
          setError(humanError(err, '书内搜索失败（离线缓存整本后可无网检索）'));
        }
      } finally {
        setLoading(false);
      }
    },
    [bookId],
  );

  const renderMatch = useCallback(
    ({ item }: { item: InBookSearchMatch }) => (
      <Pressable
        onPress={() => {
          onSelectMatch(item.chapterIndex, submittedQuery);
          onClose();
        }}
        style={({ pressed }) => [styles.matchCard, pressed ? styles.pressed : null]}
      >
        <View style={styles.matchHeader}>
          <Text style={styles.matchTitle} numberOfLines={1}>
            {item.chapterTitle}
          </Text>
          <Text style={styles.matchCount}>{item.matchCount} 处</Text>
        </View>
        <HighlightedText
          text={item.snippet}
          query={submittedQuery}
          readerTheme={rt}
          style={styles.matchSnippet}
          numberOfLines={3}
        />
      </Pressable>
    ),
    [onClose, onSelectMatch, rt, styles, submittedQuery],
  );

  return (
    <BottomSheet visible={visible} title="书内搜索" onClose={onClose} scrollable={false}>
      <View style={styles.searchRow}>
        <View style={styles.inputBox}>
          <Search size={16} color={t.fgTertiary} />
          <Field
            value={input}
            onChangeText={setInput}
            placeholder="输入人物、招式或关键词..."
            placeholderTextColor={t.fgTertiary}
            style={styles.input}
            returnKeyType="search"
            onSubmitEditing={() => void runSearch(input)}
          />
          {input ? (
            <Pressable
              onPress={() => {
                setInput('');
                setResult(null);
                setError(null);
                setSubmittedQuery('');
                setSource(null);
              }}
              hitSlop={8}
            >
              <X size={16} color={t.fgTertiary} />
            </Pressable>
          ) : null}
        </View>
        <Button size="sm" loading={loading} onPress={() => void runSearch(input)}>
          搜索
        </Button>
      </View>

      {result ? (
        <View style={styles.metaBar}>
          <Text style={styles.metaText}>
            共 {result.matches.length} 章命中（{result.totalMatches} 处
            {result.truncated ? '，仅展示前 50 章' : ''}）
          </Text>
          {source === 'offline' ? <Chip label="离线全文检索" tone="success" /> : null}
        </View>
      ) : null}

      {loading ? (
        <View style={styles.centerBox}>
          <Spinner color={t.accent} />
          <Text style={styles.emptyText}>正在全文检索...</Text>
        </View>
      ) : error ? (
        <View style={styles.centerBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : result && result.matches.length === 0 ? (
        <View style={styles.centerBox}>
          <Text style={styles.emptyText}>未找到「{submittedQuery}」相关内容</Text>
        </View>
      ) : result ? (
        <FlatList
          data={result.matches}
          keyExtractor={(item) => `${item.chapterIndex}`}
          style={styles.list}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          renderItem={renderMatch}
        />
      ) : (
        <View style={styles.centerBox}>
          <Text style={styles.emptyText}>
            输入关键词检索全书正文；已离线缓存的书籍支持无网本地检索
          </Text>
        </View>
      )}
    </BottomSheet>
  );
}

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
    },
    inputBox: {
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
    input: {
      flex: 1,
      fontSize: t.type.meta.fontSize + 1,
      color: t.fgPrimary,
      paddingVertical: 0,
    },
    metaBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: t.space[2],
    },
    metaText: {
      flex: 1,
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgSecondary,
    },
    list: {
      height: 380,
    },
    listContent: {
      gap: t.space[2],
      paddingBottom: t.space[2],
    },
    matchCard: {
      padding: t.space[3],
      borderRadius: t.radius.md,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.bgSubtle,
      gap: 6,
    },
    pressed: {
      opacity: 0.78,
    },
    matchHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: t.space[2],
    },
    matchTitle: {
      flex: 1,
      fontSize: t.type.meta.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    matchCount: {
      fontSize: t.type.caption.fontSize,
      fontWeight: '600',
      color: t.accent,
    },
    matchSnippet: {
      fontSize: t.type.meta.fontSize,
      lineHeight: 20,
      color: t.fgSecondary,
    },
    centerBox: {
      height: 180,
      alignItems: 'center',
      justifyContent: 'center',
      gap: t.space[2],
      paddingHorizontal: t.space[4],
    },
    emptyText: {
      fontSize: t.type.meta.fontSize,
      color: t.fgTertiary,
      textAlign: 'center',
      lineHeight: 20,
    },
    errorText: {
      fontSize: t.type.meta.fontSize,
      color: t.danger,
      textAlign: 'center',
      lineHeight: 20,
    },
  });
