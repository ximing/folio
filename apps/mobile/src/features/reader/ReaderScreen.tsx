import { CharacterMarkSheet } from './CharacterMarkSheet.js';
import { WordSheet } from './WordSheet.js';
import { Spinner } from '../../components/Spinner.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import * as NavigationBar from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { observer, useService } from '@rabjs/react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Languages,
  List,
  ScrollText,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { splitTranslationParagraphs, type ChapterDetail, type ChapterSummary } from '@folio/dto';
import { Button } from '../../components/Button.js';
import { toast } from '../../components/toast.js';
import { client } from '../../lib/api.js';
import { humanError } from '../../lib/errors.js';
import { computeReadingPercent } from '../../lib/format.js';
import { getOfflineBookMeta, readOfflineChapters } from '../../lib/offline-storage.js';
import {
  DEFAULT_READER_PREFS,
  loadReaderPrefs,
  mergeReaderPrefs,
  saveReaderPrefs,
  type ReaderPrefs,
} from '../../lib/reader-prefs.js';
import { OfflineService } from '../../services/offline.service.js';
import { PaperChoices } from './PaperChoices.js';
import { ReadingSurface, useReaderTheme, useTheme } from '../../theme/use-theme.js';
import { chapterCache } from './chapter-cache.js';
import { ChapterScrubber } from './ChapterScrubber.js';
import { InBookSearchSheet } from './InBookSearchSheet.js';
import { PagedReaderView } from './PagedReaderView.js';
import {
  flushPendingProgress,
  loadLocalProgress,
  recordReadingProgress,
  resolveInitialProgress,
} from './progress-sync.js';
import { ReaderSettingsSheet } from './ReaderSettingsSheet.js';
import { ScrollReaderView } from './ScrollReaderView.js';
import { TranslationSheet } from '../settings/TranslationSheet.js';
import { useChapterTranslation } from './use-chapter-translation.js';
import type { ReadingAnchor } from './paginator.js';
import type { VisibleWindow } from './visible-window.js';
import { TocSheet } from './TocSheet.js';
import { useReadingCapture } from '../reading/use-reading-capture.js';
import { rememberCharacterCeiling } from '../characters/runtime.js';
import { useAuth } from '../../services/auth.service.js';

const KEEP_AWAKE_TAG = 'folio-reader';

export interface ReaderScreenProps {
  bookId: string;
  initialChapterIndex?: number;
  initialQuery?: string;
}

export const ReaderScreen = observer(function ReaderScreen({
  bookId,
  initialChapterIndex,
  initialQuery,
}: ReaderScreenProps) {
  const insets = useSafeAreaInsets();
  const offline = useService(OfflineService);

  const [prefs, setPrefs] = useState<ReaderPrefs>(DEFAULT_READER_PREFS);
  const [bookTitle, setBookTitle] = useState('阅读');
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [chapter, setChapter] = useState<ChapterDetail | null>(null);
  const sourceParagraphs = useMemo(
    () => (chapter ? splitTranslationParagraphs(chapter.content, chapter.title) : []),
    [chapter],
  );
  const [loading, setLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [chromeVisible, setChromeVisible] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [word, setWord] = useState<string | null>(null);
  const [markIndex, setMarkIndex] = useState<number | null>(null);
  useEffect(() => {
    setWord(null);
    setMarkIndex(null);
  }, [chapterIndex]);
  const translation = useChapterTranslation(bookId, chapter, chapterLoading);
  const [restoreAnchor, setRestoreAnchor] = useState<ReadingAnchor | undefined>();
  const liveAnchor = useRef<ReadingAnchor | undefined>(undefined);
  const currentChapterIndexRef = useRef(0);
  const visibleCursor = useRef<{ chapterIndex: number; paragraphIndex: number } | null>(null);
  const noteReading = useReadingCapture();
  const readerId = useAuth().user?.id ?? null;
  const readerIdRef = useRef(readerId);
  readerIdRef.current = readerId;
  const noteCeiling = useCallback((chapterIndex: number, paragraphIndex?: number) => {
    const id = readerIdRef.current;
    if (!id) return;
    void rememberCharacterCeiling(id, bookId, {
      chapterIndex,
      paragraphIndex: paragraphIndex ?? 0,
    });
  }, [bookId]);
  const visible = useCallback((window: VisibleWindow) => {
    liveAnchor.current = { paragraphIndex: window.paragraphIndex, paragraphOffset: window.paragraphOffset };
    visibleCursor.current = { chapterIndex: currentChapterIndexRef.current, paragraphIndex: window.last };
    noteReading(bookId, currentChapterIndexRef.current, window.last);
    translation.focus(window);
  }, [bookId, noteReading, translation.focus]);
  const [translationOpen, setTranslationOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [highlightQuery, setHighlightQuery] = useState(initialQuery?.trim() ?? '');
  const [scrubPreviewIndex, setScrubPreviewIndex] = useState<number | null>(null);

  const [restoreScrollRatio, setRestoreScrollRatio] = useState(0);
  const [enterAtEnd, setEnterAtEnd] = useState(false);

  const currentRatioRef = useRef(0);
  const chaptersLengthRef = useRef(0);
  const loadSeqRef = useRef(0);

  const rt = useReaderTheme(prefs.theme);
  const appTheme = useTheme();
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    void NavigationBar.setButtonStyleAsync(rt.isDark ? 'light' : 'dark').catch(() => {});
    return () => {
      void NavigationBar.setButtonStyleAsync(appTheme.scheme === 'dark' ? 'light' : 'dark').catch(() => {});
    };
  }, [rt.isDark, appTheme.scheme]));

  useEffect(() => {
    if (translation.mode === 'translated') setHighlightQuery('');
  }, [translation.mode]);

  useEffect(() => {
    setHighlightQuery(initialQuery?.trim() ?? '');
  }, [initialQuery]);

  useEffect(() => {
    void loadReaderPrefs().then(setPrefs);
    void offline.refresh();
  }, [offline]);

  // Dynamic keep-awake controlled by prefs.keepAwake
  useEffect(() => {
    if (!prefs.keepAwake) {
      try {
        void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
      } catch {
        // Ignore unsupported platform/test env
      }
      return;
    }

    try {
      void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
    } catch {
      // Ignore unsupported platform/test env
    }

    return () => {
      try {
        void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
      } catch {
        // Ignore unsupported platform/test env
      }
    };
  }, [prefs.keepAwake]);

  // Flush pending progress on app background & unmount
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        void flushPendingProgress(bookId);
      }
    });
    return () => {
      sub.remove();
      void flushPendingProgress(bookId);
    };
  }, [bookId]);

  const updatePrefs = useCallback((patch: Partial<ReaderPrefs>) => {
    setPrefs((prev) => {
      const next = mergeReaderPrefs(prev, patch);
      if (patch.mode && patch.mode !== prev.mode) {
        setRestoreScrollRatio(currentRatioRef.current);
        setRestoreAnchor(liveAnchor.current);
        setEnterAtEnd(false);
      }
      void saveReaderPrefs(next);
      return next;
    });
  }, []);

  const resetPrefs = useCallback(() => {
    setPrefs((prev) => {
      if (prev.mode !== DEFAULT_READER_PREFS.mode) {
        setRestoreScrollRatio(currentRatioRef.current);
        setRestoreAnchor(liveAnchor.current);
        setEnterAtEnd(false);
      }
      return { ...DEFAULT_READER_PREFS };
    });
    void saveReaderPrefs(DEFAULT_READER_PREFS);
    toast('已恢复默认排版');
  }, []);

  const loadChapter = useCallback(
    async (
      index: number,
      options?: {
        scrollRatio?: number;
        anchor?: ReadingAnchor;
        enterAtEnd?: boolean;
        totalCount?: number;
        skipRecord?: boolean;
      },
    ) => {
      const total = options?.totalCount ?? chaptersLengthRef.current;
      const clamped =
        total > 0 ? Math.max(0, Math.min(total - 1, index)) : Math.max(0, index);
      const seq = ++loadSeqRef.current;
      const targetEnterAtEnd = Boolean(options?.enterAtEnd);
      const targetRatio = targetEnterAtEnd
        ? 1
        : Math.max(0, Math.min(1, options?.scrollRatio ?? 0));

      setError(null);

      // Instant 0ms path from memory LRU
      const memHit = chapterCache.peek(bookId, clamped);
      if (memHit) {
        setChapter(memHit);
        setChapterIndex(clamped);
        currentChapterIndexRef.current = clamped;
        currentRatioRef.current = targetRatio;
        setEnterAtEnd(targetEnterAtEnd);
        setRestoreScrollRatio(targetRatio);
        liveAnchor.current = options?.anchor;
        setRestoreAnchor(options?.anchor);
        setLoading(false);
        setChapterLoading(false);
        chapterCache.prefetchNeighbors(bookId, clamped, total || memHit.totalChapters);
        if (!options?.skipRecord) {
          void recordReadingProgress(
            bookId,
            { chapterIndex: clamped, scrollRatio: targetRatio },
            { immediate: true },
          );
          noteCeiling(clamped, options?.anchor?.paragraphIndex);
        }
        return;
      }

      setChapterLoading(true);
      try {
        const detail = await chapterCache.getChapter(bookId, clamped);
        if (loadSeqRef.current !== seq) return;
        setChapter(detail);
        setChapterIndex(clamped);
        currentChapterIndexRef.current = clamped;
        currentRatioRef.current = targetRatio;
        setEnterAtEnd(targetEnterAtEnd);
        setRestoreScrollRatio(targetRatio);
        liveAnchor.current = options?.anchor;
        setRestoreAnchor(options?.anchor);
        chapterCache.prefetchNeighbors(bookId, clamped, total || detail.totalChapters);
        if (!options?.skipRecord) {
          void recordReadingProgress(
            bookId,
            { chapterIndex: clamped, scrollRatio: targetRatio },
            { immediate: true },
          );
          noteCeiling(clamped, options?.anchor?.paragraphIndex);
        }
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        setError(humanError(err, '加载章节失败'));
      } finally {
        if (loadSeqRef.current === seq) {
          setLoading(false);
          setChapterLoading(false);
        }
      }
    },
    [bookId, noteCeiling],
  );

  // Initial book & TOC load (supports full offline mode when cached)
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setChapter(null);

    void (async () => {
      try {
        const [detail, offlineMeta, offlineToc, localProgress] = await Promise.all([
          client.getBook(bookId).catch(() => null),
          getOfflineBookMeta(bookId),
          readOfflineChapters(bookId),
          loadLocalProgress(bookId),
        ]);

        const toc = offlineToc ?? (await client.listChapters(bookId));
        if (!active) return;

        setBookTitle(detail?.title || offlineMeta?.title || '阅读');
        setChapters(toc.chapters);
        chaptersLengthRef.current = toc.chapters.length;

        const maxIdx = Math.max(0, toc.chapters.length - 1);
        let startIdx = 0;
        let startRatio = 0;
        let anchor: ReadingAnchor | undefined;

        if (initialChapterIndex !== undefined) {
          startIdx = Math.max(0, Math.min(maxIdx, initialChapterIndex));
          startRatio = 0;
        } else {
          const resolved = resolveInitialProgress(detail?.readingProgress, localProgress);
          startIdx = Math.max(0, Math.min(maxIdx, resolved.chapterIndex));
          startRatio = resolved.scrollRatio;
          if (resolved.paragraphIndex !== undefined) {
            anchor = { paragraphIndex: resolved.paragraphIndex, paragraphOffset: resolved.paragraphOffset ?? 0 };
          }
          if (resolved.shouldSyncToRemote) {
            void flushPendingProgress(bookId);
          }
        }

        await loadChapter(startIdx, {
          scrollRatio: startRatio,
          anchor,
          totalCount: toc.chapters.length,
          skipRecord: initialChapterIndex === undefined,
        });
      } catch (err) {
        if (!active) return;
        setError(humanError(err, '打开书籍失败'));
        setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [bookId, initialChapterIndex, loadChapter]);

  const handleProgressChange = useCallback(
    (ratio: number, anchor?: ReadingAnchor) => {
      currentRatioRef.current = ratio;
      void recordReadingProgress(bookId, {
        chapterIndex: currentChapterIndexRef.current,
        scrollRatio: ratio,
        paragraphIndex: anchor?.paragraphIndex,
        paragraphOffset: anchor?.paragraphOffset,
      });
      noteCeiling(currentChapterIndexRef.current, anchor?.paragraphIndex);
    },
    [bookId, noteCeiling],
  );

  const handleToggleChrome = useCallback(() => {
    setChromeVisible((v) => !v);
  }, []);

  const handlePrevChapter = useCallback(
    (landAtEnd = false) => {
      const prevIdx = chapter?.prevIndex;
      if (prevIdx === null || prevIdx === undefined) {
        toast('已经是第一章');
        return;
      }
      void loadChapter(prevIdx, { enterAtEnd: landAtEnd, scrollRatio: landAtEnd ? 1 : 0 });
    },
    [chapter?.prevIndex, loadChapter],
  );

  const handleNextChapter = useCallback(() => {
    const nextIdx = chapter?.nextIndex;
    if (nextIdx === null || nextIdx === undefined) {
      toast('已经是最后一章');
      return;
    }
    void loadChapter(nextIdx, { enterAtEnd: false, scrollRatio: 0 });
  }, [chapter?.nextIndex, loadChapter]);

  const handleBack = useCallback(() => {
    void flushPendingProgress(bookId);
    router.back();
  }, [bookId]);

  useEffect(() => {
    if (!chapter || loading) return;
    noteReading(bookId, chapter.index, visibleCursor.current?.chapterIndex === chapter.index
      ? visibleCursor.current.paragraphIndex
      : 0);
  }, [bookId, chapter, loading, noteReading]);

  const openCharacters = useCallback(() => {
    const seen = visibleCursor.current;
    const paragraph = seen && seen.chapterIndex === currentChapterIndexRef.current ? seen.paragraphIndex : 0;
    setChromeVisible(false);
    router.push(`/characters/${bookId}?chapter=${String(currentChapterIndexRef.current)}&paragraph=${String(paragraph)}&title=${encodeURIComponent(bookTitle)}`);
  }, [bookId, bookTitle]);

  const offlineMeta = offline.getMeta(bookId);
  const downloadStage = offline.downloading[bookId];

  const handleOfflineAction = useCallback(() => {
    if (downloadStage) return;
    if (offlineMeta) {
      toast('本书已离线缓存，支持无网阅读与检索');
      return;
    }
    void offline.download(bookId, bookTitle);
  }, [bookId, bookTitle, downloadStage, offline, offlineMeta]);

  const showTopChrome = chromeVisible || loading || Boolean(error && !chapter);
  const statusBarHidden = !showTopChrome && !tocOpen && !searchOpen && !settingsOpen && !translationOpen;

  const previewChapter = useMemo(() => {
    if (scrubPreviewIndex === null) return null;
    return chapters[scrubPreviewIndex] ?? null;
  }, [chapters, scrubPreviewIndex]);

  const previewPercent =
    scrubPreviewIndex !== null
      ? computeReadingPercent(scrubPreviewIndex, 0, chapters.length)
      : 0;

  return (
    <View
      style={[
        styles.root,
        {
          backgroundColor: rt.sheetBg,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <StatusBar hidden={statusBarHidden} style={rt.isDark ? 'light' : 'dark'} />

      {loading && !chapter ? (
        <View style={[styles.center, { backgroundColor: rt.sheetBg }]}>
          <Spinner color={rt.accent} />
          <Text style={[styles.metaText, { color: rt.muted }]}>正在加载章节...</Text>
        </View>
      ) : error && !chapter ? (
        <View style={[styles.center, { backgroundColor: rt.sheetBg }]}>
          <Text style={[styles.metaText, { color: rt.muted }]}>{error}</Text>
          <Button onPress={() => void loadChapter(chapterIndex)}>重试</Button>
        </View>
      ) : chapter ? (
        prefs.mode === 'page' ? (
          <PagedReaderView
            key={chapter.index}
            chapter={chapter}
            initialAnchor={restoreAnchor}
            onVisible={visible}
            sourceLengths={translation.sourceLengths}
            paragraphs={translation.paragraphs}
            onWord={setWord}
            lookupTranslation={translation.direction?.targetLanguage === 'en'}
            translatedOnly={translation.mode === 'translated'}
            chaptersCount={chapters.length}
            chapterIndex={chapterIndex}
            prefs={prefs}
            initialScrollRatio={restoreScrollRatio}
            enterAtEnd={enterAtEnd}
            highlightQuery={highlightQuery}
            onPageRatioChange={handleProgressChange}
            onToggleChrome={handleToggleChrome}
            onRequestPrevChapter={() => handlePrevChapter(true)}
            onRequestNextChapter={handleNextChapter}
            onMarkParagraph={setMarkIndex}
          />
        ) : (
          <ScrollReaderView
            key={chapter.index}
            chapter={chapter}
            initialAnchor={restoreAnchor}
            onVisible={visible}
            sourceLengths={translation.sourceLengths}
            paragraphs={translation.paragraphs}
            onWord={setWord}
            lookupTranslation={translation.direction?.targetLanguage === 'en'}
            translatedOnly={translation.mode === 'translated'}
            chaptersCount={chapters.length}
            chapterIndex={chapterIndex}
            prefs={prefs}
            initialScrollRatio={restoreScrollRatio}
            highlightQuery={highlightQuery}
            onScrollRatioChange={handleProgressChange}
            onToggleChrome={handleToggleChrome}
            onRequestPrevChapter={() => handlePrevChapter(false)}
            onRequestNextChapter={handleNextChapter}
            onMarkParagraph={setMarkIndex}
          />
        )
      ) : null}

      {(translation.pending || translation.error) && !showTopChrome && !highlightQuery && (
        <View style={[styles.translationBar, {
          borderColor: rt.border, backgroundColor: rt.surface,
          bottom: insets.bottom + 3,
        }]}>
          <Pressable style={styles.translationLabel} onPress={() => setTranslationOpen(true)}
            accessibilityRole="button" accessibilityLabel="查看翻译选项">
            <Languages size={13} color={rt.accent} />
            <Text style={[styles.loadingToastText, { color: rt.muted, flexShrink: 1 }]} numberOfLines={1}>
              {translation.error || `翻译中 · ${translation.completed}/${translation.total} 段`}
            </Text>
          </Pressable>
          {translation.error && (
            <Pressable accessibilityRole="button" hitSlop={8} onPress={translation.retry}>
              <Text style={{ color: rt.accent, fontWeight: '600' }}>重试</Text>
            </Pressable>
          )}
        </View>
      )}

      {chapterLoading && chapter ? (
        <View
          pointerEvents="none"
          style={[
            styles.loadingToast,
            {
              top: insets.top + 60,
              backgroundColor: rt.barBg,
              borderColor: rt.border,
            },
          ]}
        >
          <Spinner color={rt.accent} />
          <Text style={[styles.loadingToastText, { color: rt.muted }]}>切换章节...</Text>
        </View>
      ) : null}

      {highlightQuery ? (
        <View
          style={[
            styles.highlightBanner,
            {
              top: showTopChrome ? insets.top + 62 : insets.top + 8,
              backgroundColor: rt.barBg,
              borderColor: rt.border,
            },
          ]}
        >
          <Text style={[styles.highlightLabel, { color: rt.text }]} numberOfLines={1}>
            高亮：「{highlightQuery}」
          </Text>
          <Pressable
            onPress={() => setHighlightQuery('')}
            hitSlop={8}
            style={styles.highlightClearBtn}
          >
            <X size={14} color={rt.muted} />
          </Pressable>
        </View>
      ) : null}

      {showTopChrome ? (
        <View
          style={[
            styles.topBar,
            {
              paddingTop: insets.top,
              height: insets.top + 54,
              backgroundColor: rt.barBg,
              borderBottomColor: rt.border,
            },
          ]}
        >
          <Pressable onPress={handleBack} hitSlop={8} style={styles.iconBtn}>
            <ArrowLeft size={20} color={rt.text} />
          </Pressable>

          <View style={styles.topTitleWrap}>
            <Text style={[styles.topTitle, { color: rt.text }]} numberOfLines={1}>
              {bookTitle}
            </Text>
            <Text style={[styles.topSub, { color: rt.muted }]} numberOfLines={1}>
              {chapters.length > 0
                ? `第 ${chapterIndex + 1}/${chapters.length} 章${chapter ? ` · ${chapter.title}` : ''}`
                : chapter?.title ?? ''}
            </Text>
          </View>

          <Pressable
            onPress={() => {
              setChromeVisible(false);
              setTranslationOpen(true);
            }}
            accessibilityRole="button"
            accessibilityLabel="段落翻译"
            hitSlop={6}
            style={styles.iconBtn}
          >
            <Languages size={19} color={translation.mode === 'original' ? rt.text : rt.accent} />
          </Pressable>

          <Pressable
            onPress={handleOfflineAction}
            hitSlop={8}
            style={styles.iconBtn}
            accessibilityLabel="离线缓存"
          >
            {downloadStage ? (
              <Spinner color={rt.accent} />
            ) : offlineMeta ? (
              <CheckCircle2 size={19} color={rt.success} />
            ) : (
              <Download size={19} color={rt.text} />
            )}
          </Pressable>

          <Pressable
            onPress={() => {
              setChromeVisible(false);
              setSearchOpen(true);
            }}
            hitSlop={8}
            style={styles.iconBtn}
            accessibilityLabel="书内搜索"
          >
            <Search size={19} color={rt.text} />
          </Pressable>

          <Pressable
            onPress={() => {
              setChromeVisible(false);
              setTocOpen(true);
            }}
            hitSlop={8}
            style={styles.iconBtn}
            accessibilityLabel="目录"
          >
            <List size={20} color={rt.text} />
          </Pressable>
        </View>
      ) : null}

      {chromeVisible ? (
        <View
          style={[
            styles.bottomChromeWrap,
            {
              paddingBottom: Math.max(insets.bottom, 10),
              backgroundColor: rt.sheetBg,
              borderTopColor: rt.border,
            },
          ]}
        >
          {previewChapter ? (
            <View
              pointerEvents="none"
              style={[
                styles.scrubTooltip,
                {
                  backgroundColor: rt.surface,
                  borderColor: rt.border,
                },
              ]}
            >
              <Text style={[styles.scrubTooltipTitle, { color: rt.text }]} numberOfLines={1}>
                {previewChapter.title}
              </Text>
              <Text style={[styles.scrubTooltipMeta, { color: rt.muted }]}>
                第 {(scrubPreviewIndex ?? 0) + 1} / {chapters.length} 章 · {previewPercent}%
              </Text>
            </View>
          ) : null}

          <View style={styles.scrubberRow}>
            <Pressable
              disabled={chapter?.prevIndex === null || chapter?.prevIndex === undefined}
              onPress={() => handlePrevChapter(false)}
              style={[
                styles.chapterStepBtn,
                chapter?.prevIndex === null || chapter?.prevIndex === undefined
                  ? styles.disabled
                  : null,
              ]}
            >
              <ChevronLeft size={16} color={rt.text} />
              <Text style={[styles.chapterStepText, { color: rt.text }]}>上一章</Text>
            </Pressable>

            <ChapterScrubber
              currentIndex={chapterIndex}
              totalChapters={chapters.length}
              readerTheme={rt}
              onPreviewChange={setScrubPreviewIndex}
              onCommit={(targetIndex) => {
                void loadChapter(targetIndex, { scrollRatio: 0, enterAtEnd: false });
              }}
            />

            <Pressable
              disabled={chapter?.nextIndex === null || chapter?.nextIndex === undefined}
              onPress={handleNextChapter}
              style={[
                styles.chapterStepBtn,
                chapter?.nextIndex === null || chapter?.nextIndex === undefined
                  ? styles.disabled
                  : null,
              ]}
            >
              <Text style={[styles.chapterStepText, { color: rt.text }]}>下一章</Text>
              <ChevronRight size={16} color={rt.text} />
            </Pressable>
          </View>

          <View style={styles.controlsRow}>
            <PaperChoices compact value={prefs.theme} onSelect={(theme) => updatePrefs({ theme })} />
            <View style={styles.actionGroup}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={prefs.mode === 'page' ? '改用上下滚动' : '改用左右翻页'}
                onPress={() =>
                  updatePrefs({ mode: prefs.mode === 'page' ? 'scroll' : 'page' })
                }
                style={[
                  styles.modeBtn,
                  {
                    backgroundColor: rt.surface,
                    borderColor: rt.border,
                  },
                ]}
              >
                {prefs.mode === 'page' ? (
                  <BookOpen size={15} color={rt.accent} />
                ) : (
                  <ScrollText size={15} color={rt.accent} />
                )}
                <Text style={[styles.modeBtnText, { color: rt.text }]}>
                  {prefs.mode === 'page' ? '翻页' : '滚动'}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="人物关系"
                onPress={openCharacters}
                style={[
                  styles.modeBtn,
                  {
                    backgroundColor: rt.surface,
                    borderColor: rt.border,
                  },
                ]}
              >
                <Users size={15} color={rt.text} />
                <Text style={[styles.modeBtnText, { color: rt.text }]}>人物</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setChromeVisible(false);
                  setSettingsOpen(true);
                }}
                style={[
                  styles.modeBtn,
                  {
                    backgroundColor: rt.surface,
                    borderColor: rt.border,
                  },
                ]}
              >
                <SlidersHorizontal size={15} color={rt.text} />
                <Text style={[styles.modeBtnText, { color: rt.text }]}>排版</Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}

      <ReadingSurface.Provider value={prefs.theme}>
        {word && <WordSheet key={word} word={word} onClose={() => setWord(null)} />}
        {markIndex !== null && chapter && sourceParagraphs[markIndex] ? (
          <CharacterMarkSheet
            bookId={bookId}
            chapterIndex={chapter.index}
            paragraphIndex={markIndex}
            paragraph={sourceParagraphs[markIndex]}
            onPrepare={async () => {
              const local = await loadLocalProgress(bookId);
              const laterChapter = local !== null && local.chapterIndex > chapter.index;
              const laterParagraph = local !== null
                && local.chapterIndex === chapter.index
                && (local.paragraphIndex ?? 0) > markIndex;
              if (laterChapter || laterParagraph) return;
              await recordReadingProgress(bookId, {
                chapterIndex: chapter.index,
                paragraphIndex: markIndex,
                scrollRatio: currentRatioRef.current,
              });
              await flushPendingProgress(bookId);
            }}
            onClose={() => setMarkIndex(null)}
            onSaved={(name) => {
              toast(`已记下「${name}」`);
              setMarkIndex(null);
            }}
          />
        ) : null}
        {translationOpen && (
          <TranslationSheet reader={translation} onClose={() => setTranslationOpen(false)} />
        )}
        <TocSheet
          visible={tocOpen}
          chapters={chapters}
          currentChapterIndex={chapterIndex}
          onSelectChapter={(idx) => {
            void loadChapter(idx, { scrollRatio: 0, enterAtEnd: false });
          }}
          onClose={() => setTocOpen(false)}
        />

        <InBookSearchSheet
          visible={searchOpen}
          bookId={bookId}
          readerThemeId={prefs.theme}
          initialQuery={highlightQuery}
          onSelectMatch={(targetChapterIndex, query) => {
            if (translation.mode === 'translated') void translation.apply('bilingual');
            setHighlightQuery(query);
            void loadChapter(targetChapterIndex, { scrollRatio: 0, enterAtEnd: false });
          }}
          onClose={() => setSearchOpen(false)}
        />

        <ReaderSettingsSheet
          visible={settingsOpen}
          prefs={prefs}
          onUpdatePrefs={updatePrefs}
          onResetPrefs={resetPrefs}
          onClose={() => setSettingsOpen(false)}
        />
      </ReadingSurface.Provider>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 24,
  },
  metaText: {
    fontSize: 14,
    textAlign: 'center',
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    gap: 6,
  },
  iconBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
  },
  topTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  topTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  topSub: {
    fontSize: 12,
  },
  translationBar: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '85%',
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 8,
    minHeight: 25,
    borderWidth: StyleSheet.hairlineWidth,
  },
  translationLabel: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  loadingToast: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  loadingToastText: {
    fontSize: 12,
  },
  highlightBanner: {
    position: 'absolute',
    right: 12,
    maxWidth: '72%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  highlightLabel: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  highlightClearBtn: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomChromeWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: 10,
  },
  scrubTooltip: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: '100%',
    marginBottom: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    gap: 2,
  },
  scrubTooltipTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  scrubTooltipMeta: {
    fontSize: 12,
  },
  scrubberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  chapterStepBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  chapterStepText: {
    fontSize: 13,
    fontWeight: '600',
  },
  disabled: {
    opacity: 0.35,
  },
  controlsRow: {
    flexWrap: 'wrap',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  actionGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
    flexShrink: 1,
  },
  modeBtn: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  modeBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
});
