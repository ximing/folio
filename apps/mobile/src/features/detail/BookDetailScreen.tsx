import { useConfirmDialog } from '../../components/ConfirmDialog.js';
import { useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { observer, useService } from '@rabjs/react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  Edit3,
  Globe,
  Trash2,
  Users,
} from 'lucide-react-native';
import { BookCover } from '../../components/BookCover.js';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import { EmptyState } from '../../components/EmptyState.js';
import { Loading } from '../../components/Loading.js';
import { Screen } from '../../components/Screen.js';
import {
  computeReadingPercent,
  formatDateTime,
  formatFileSize,
  formatSerialStatus,
  formatWordCount,
} from '../../lib/format.js';
import { BookDetailService } from '../../services/book-detail.service.js';
import { OfflineService } from '../../services/offline.service.js';
import type { ThemeTokens } from '../../theme/palette.js';
import { useTheme } from '../../theme/use-theme.js';
import { EditBookSheet } from './EditBookSheet.js';

const DOWNLOAD_STAGE_LABEL: Record<'chapters' | 'downloading' | 'saving', string> = {
  chapters: '正在拉取目录...',
  downloading: '正在下载全本...',
  saving: '正在写入离线缓存...',
};

export const BookDetailScreen = observer(function BookDetailScreen({
  bookId,
}: {
  bookId: string;
}) {
  const t = useTheme();
  const { confirm, dialog } = useConfirmDialog();
  const styles = useMemo(() => createStyles(t), [t]);
  const detail = useService(BookDetailService);
  const offline = useService(OfflineService);

  const [descExpanded, setDescExpanded] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  useEffect(() => {
    void detail.load(bookId);
    void offline.refresh();
  }, [bookId, detail, offline]);

  if (detail.loading && detail.book?.id !== bookId) {
    return <Loading label="正在加载书籍详情..." />;
  }

  if (detail.error && detail.book?.id !== bookId) {
    return (
      <Screen edges={['bottom']}>
        <EmptyState
          title="加载失败"
          description={detail.error}
          action={<Button onPress={() => void detail.load(bookId)}>重试</Button>}
        />
      </Screen>
    );
  }

  const book = detail.book;
  if (!book || book.id !== bookId) {
    return <Loading label="正在加载书籍..." />;
  }

  const offlineMeta = offline.getMeta(book.id);
  const downloadStage = offline.downloading[book.id];
  const progress = book.readingProgress;
  const percent = computeReadingPercent(
    progress?.chapterIndex,
    progress?.scrollRatio,
    book.chapterCount,
  );

  const handleDelete = () => {
    confirm({
      title: '删除书籍',
      message: `确认删除《${book.title}》吗？云端数据与本地缓存将一并移除。`,
      action: '确认删除',
      onConfirm: () => {
        void detail.delete(book.id).then((ok) => {
          if (ok) router.back();
        });
      },
    });
  };

  const handleOfflinePress = () => {
    if (downloadStage) return;
    if (offlineMeta) {
      confirm({
        title: '清理离线缓存',
        message: `本书已离线缓存（${formatFileSize(offlineMeta.fileSizeBytes)}），确认清理本地缓存吗？`,
        action: '清理缓存',
        onConfirm: () => void offline.remove(book.id),
      });
      return;
    }
    void offline.download(book.id, book.title);
  };

  return (
    <Screen edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.heroCard}>
          <BookCover
            title={book.title}
            author={book.author}
            coverUrl={book.coverUrl}
            size="lg"
          />
          <View style={styles.heroInfo}>
            <Text style={styles.title}>{book.title}</Text>
            <Text style={styles.author}>{book.author?.trim() || '佚名'}</Text>

            <View style={styles.chipRow}>
              {book.category ? <Chip label={book.category} /> : null}
              <Chip
                label={formatSerialStatus(book.serialStatus)}
                tone={book.serialStatus === 'completed' ? 'success' : 'accent'}
              />
              {offlineMeta ? <Chip label="已离线" tone="success" /> : null}
            </View>
          </View>
        </View>

        <View style={styles.statsRow}>
          <Text style={styles.statText}>{formatWordCount(book.wordCount)}</Text>
          <Text style={styles.statDot}>·</Text>
          <Text style={styles.statText}>{book.chapterCount} 章</Text>
          <Text style={styles.statDot}>·</Text>
          <Text style={styles.statText}>{formatFileSize(book.fileSizeBytes)}</Text>
        </View>

        <View style={styles.primaryActions}>
          <Button
            size="lg"
            icon={<BookOpen size={18} color={t.fgOnAccent} />}
            onPress={() => router.push(`/reader/${book.id}`)}
          >
            {progress
              ? `继续阅读（第 ${progress.chapterIndex + 1} 章 · ${percent}%）`
              : '开始阅读'}
          </Button>
          <Button
            variant="secondary"
            icon={<Users size={16} color={t.accent} />}
            onPress={() => {
              const chapter = progress?.chapterIndex ?? 0;
              const paragraph = progress?.paragraphIndex ?? 0;
              router.push(`/characters/${book.id}?chapter=${String(chapter)}&paragraph=${String(paragraph)}&title=${encodeURIComponent(book.title)}`);
            }}
          >
            人物关系
          </Button>

          <View style={styles.secondaryRow}>
            <Button
              variant="secondary"
              style={styles.flexBtn}
              loading={Boolean(downloadStage)}
              icon={
                offlineMeta ? (
                  <CheckCircle2 size={16} color={t.success} />
                ) : (
                  <Download size={16} color={t.accent} />
                )
              }
              onPress={handleOfflinePress}
            >
              {downloadStage
                ? DOWNLOAD_STAGE_LABEL[downloadStage]
                : offlineMeta
                  ? `已缓存 (${formatFileSize(offlineMeta.fileSizeBytes)})`
                  : '离线缓存整本'}
            </Button>

            <Button
              variant="secondary"
              icon={<Edit3 size={16} color={t.fgPrimary} />}
              onPress={() => setEditOpen(true)}
            >
              编辑
            </Button>
          </View>
        </View>

        {book.missingChapterCount > 0 ? (
          <View style={styles.warningCard}>
            <View style={styles.warningHeader}>
              <AlertTriangle size={16} color={t.warning} />
              <Text style={styles.warningTitle}>
                存在 {book.missingChapterCount} 个缺失章节
              </Text>
            </View>
            {detail.missingChapters.length > 0 ? (
              <View style={styles.missingList}>
                {detail.missingChapters.slice(0, 5).map((item) => (
                  <Text key={item.id} style={styles.missingItem} numberOfLines={1}>
                    第 {item.chapterIndex + 1} 章 · {item.chapterTitle}
                  </Text>
                ))}
                {detail.missingChapters.length > 5 ? (
                  <Text style={styles.missingMore}>
                    其余 {detail.missingChapters.length - 5} 章可在书源同步任务中补抓
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>简介</Text>
          {book.description?.trim() ? (
            <>
              <Text
                style={styles.description}
                numberOfLines={descExpanded ? undefined : 4}
              >
                {book.description.trim()}
              </Text>
              {book.description.trim().length > 100 ? (
                <Pressable onPress={() => setDescExpanded((v) => !v)} hitSlop={6}>
                  <Text style={styles.expandLink}>{descExpanded ? '收起简介' : '展开全部'}</Text>
                </Pressable>
              ) : null}
            </>
          ) : (
            <Text style={styles.mutedText}>暂无简介</Text>
          )}
        </View>

        {book.tags.length > 0 ? (
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>标签</Text>
            <View style={styles.chipRow}>
              {book.tags.map((tag) => (
                <Chip key={tag} label={tag} tone="accent" />
              ))}
            </View>
          </View>
        ) : null}

        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>关联书源</Text>
          {book.sources.length > 0 ? (
            <View style={styles.sourceList}>
              {book.sources.map((src) => (
                <View key={src.id} style={styles.sourceItem}>
                  <View style={styles.sourceTop}>
                    <View style={styles.sourceNameRow}>
                      <Globe size={14} color={t.fgSecondary} />
                      <Text style={styles.sourceName}>
                        {src.sourceName || src.sourceId || '自定义书源'}
                      </Text>
                    </View>
                    {src.isPrimary ? <Chip label="主书源" tone="accent" /> : null}
                  </View>
                  <Text style={styles.sourceUrl} numberOfLines={1}>
                    {src.sourceUrl}
                  </Text>
                  <Text style={styles.sourceMeta}>
                    {src.lastChapterCount !== null ? `已抓取 ${src.lastChapterCount} 章 · ` : ''}
                    同步于 {formatDateTime(src.lastSyncedAt ?? src.createdAt)}
                  </Text>
                </View>
              ))}
            </View>
          ) : (
            <Text style={styles.mutedText}>本书为本地上传或未绑定书源</Text>
          )}
        </View>

        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>文件信息</Text>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>入库时间</Text>
            <Text style={styles.infoValue}>{formatDateTime(book.createdAt)}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>最近更新</Text>
            <Text style={styles.infoValue}>{formatDateTime(book.updatedAt)}</Text>
          </View>
          {book.originalFilename ? (
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>原始文件名</Text>
              <Text style={styles.infoValue} numberOfLines={1}>
                {book.originalFilename}
              </Text>
            </View>
          ) : null}
        </View>

        <Button
          variant="danger"
          loading={detail.deleting}
          icon={<Trash2 size={16} color={t.fgOnAccent} />}
          onPress={handleDelete}
        >
          删除书籍
        </Button>
      </ScrollView>

      <EditBookSheet
        visible={editOpen}
        book={book}
        saving={detail.saving}
        onClose={() => setEditOpen(false)}
        onSave={(input) => detail.update(book.id, input)}
      />
      {dialog}
    </Screen>
  );
});

const createStyles = (t: ThemeTokens) =>
  StyleSheet.create({
    content: {
      padding: t.space[4],
      gap: t.space[4],
      paddingBottom: t.space[8],
    },
    heroCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[5],
      paddingHorizontal: t.space[2],
    },
    heroInfo: {
      flex: 1,
      minWidth: 0,
      gap: t.space[2],
    },
    title: {
      fontSize: t.type.title.fontSize + 4,
      lineHeight: 31,
      fontFamily: 'serif',
      fontWeight: '700',
      color: t.fgPrimary,
    },
    author: {
      fontSize: t.type.body.fontSize,
      color: t.fgSecondary,
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    statsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      justifyContent: 'space-evenly',
      paddingVertical: 12,
      backgroundColor: t.accentSoft,
      borderRadius: t.radius.md,
    },
    statText: {
      fontSize: t.type.meta.fontSize,
      color: t.accent,
    },
    statDot: {
      fontSize: t.type.caption.fontSize,
      color: t.fgTertiary,
    },
    primaryActions: {
      gap: t.space[3],
    },
    secondaryRow: {
      flexDirection: 'row',
      gap: t.space[3],
    },
    flexBtn: {
      flex: 1,
    },
    warningCard: {
      backgroundColor: t.warningSoft,
      borderRadius: t.radius.lg,
      borderWidth: 1,
      borderColor: t.warningBorder,
      padding: t.space[4],
      gap: t.space[2],
    },
    warningHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space[2],
    },
    warningTitle: {
      fontSize: t.type.meta.fontSize + 1,
      fontWeight: '600',
      color: t.warning,
    },
    missingList: {
      gap: 4,
    },
    missingItem: {
      fontSize: t.type.meta.fontSize,
      color: t.fgPrimary,
    },
    missingMore: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgSecondary,
      marginTop: 2,
    },
    sectionCard: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: t.borderStrong,
      paddingTop: t.space[4],
      gap: t.space[3],
    },
    sectionTitle: {
      fontFamily: 'serif',
      fontSize: t.type.title.fontSize,
      fontWeight: '700',
      color: t.fgPrimary,
    },
    description: {
      fontSize: t.type.body.fontSize,
      lineHeight: 27,
      color: t.fgSecondary,
    },
    expandLink: {
      fontSize: t.type.meta.fontSize,
      fontWeight: '600',
      color: t.accent,
      alignSelf: 'flex-start',
    },
    mutedText: {
      fontSize: t.type.meta.fontSize,
      color: t.fgTertiary,
    },
    sourceList: {
      gap: t.space[3],
    },
    sourceItem: {
      gap: 4,
      paddingTop: t.space[2],
      borderTopWidth: 1,
      borderTopColor: t.border,
    },
    sourceTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: t.space[2],
    },
    sourceNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    sourceName: {
      fontSize: t.type.meta.fontSize + 1,
      fontWeight: '600',
      color: t.fgPrimary,
    },
    sourceUrl: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgTertiary,
    },
    sourceMeta: {
      fontSize: t.type.caption.fontSize + 1,
      color: t.fgSecondary,
    },
    infoRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: t.space[3],
    },
    infoLabel: {
      fontSize: t.type.meta.fontSize,
      color: t.fgSecondary,
    },
    infoValue: {
      flex: 1,
      textAlign: 'right',
      fontSize: t.type.meta.fontSize,
      color: t.fgPrimary,
    },
  });
