import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import type { ChapterDetail } from '@folio/dto';
import { computeReadingPercent } from '../../lib/format.js';
import type { ReaderPrefs } from '../../lib/reader-prefs.js';
import { useReaderTheme } from '../../theme/use-theme.js';
import type { ReadingParagraph } from './reading-paragraphs.js';
import { HighlightedText } from './HighlightedText.js';
import {
  getChapterTitleMetrics,
  PAGE_FOOTER_HEIGHT,
  PAGE_HEADER_HEIGHT,
  PAGE_VERTICAL_PADDING,
  pageIndexToScrollRatio,
  paginateChapter,
  reflowPageIndex,
  scrollRatioToPageIndex,
  type ReaderPageData,
} from './paginator.js';

function formatClock(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export interface PagedReaderViewProps {
  chapter: ChapterDetail;
  paragraphs: readonly ReadingParagraph[];
  chaptersCount: number;
  chapterIndex: number;
  prefs: ReaderPrefs;
  initialScrollRatio: number;
  enterAtEnd: boolean;
  highlightQuery: string;
  onWord: (word: string) => void;
  lookupTranslation: boolean;
  translatedOnly: boolean;
  onPageRatioChange: (ratio: number, pageIndex: number, totalPages: number) => void;
  onToggleChrome: () => void;
  onRequestPrevChapter: () => void;
  onRequestNextChapter: () => void;
}

export function PagedReaderView({
  chapter,
  paragraphs,
  chaptersCount,
  chapterIndex,
  prefs,
  initialScrollRatio,
  enterAtEnd,
  highlightQuery,
  onWord,
  lookupTranslation,
  translatedOnly,
  onPageRatioChange,
  onToggleChrome,
  onRequestPrevChapter,
  onRequestNextChapter,
}: PagedReaderViewProps) {
  const rt = useReaderTheme(prefs.theme);
  const flatListRef = useRef<FlatList<ReaderPageData>>(null);

  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [pageIndex, setPageIndex] = useState(0);
  const [clock, setClock] = useState(() => formatClock());

  const pageIndexRef = useRef(0);
  const previousPages = useRef<ReaderPageData[]>([]);
  const lastChapterIndexRef = useRef<number | null>(null);
  const pressStartRef = useRef({ x: 0, y: 0 });
  const touchStartXRef = useRef(0);
  const touchStartPageRef = useRef(0);
  const lastBoundaryJumpAtRef = useRef(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setClock(formatClock());
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  const pages = useMemo<ReaderPageData[]>(() => {
    if (viewport.width <= 0 || viewport.height <= 0) return [];
    return paginateChapter({
      chapterTitle: chapter.title,
      content: chapter.content,
      paragraphs,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      fontSize: prefs.fontSize,
      lineHeight: prefs.lineHeight,
      paragraphSpacing: prefs.paragraphSpacing,
      horizontalPadding: prefs.horizontalPadding,
      indentFirstLine: true,
    });
  }, [
    chapter.title,
    chapter.content,
    paragraphs,
    viewport.width,
    viewport.height,
    prefs.fontSize,
    prefs.lineHeight,
    prefs.paragraphSpacing,
    prefs.horizontalPadding,
  ]);

  const titleMetrics = useMemo(
    () => getChapterTitleMetrics(prefs.fontSize, prefs.paragraphSpacing),
    [prefs.fontSize, prefs.paragraphSpacing],
  );
  const lineHeightPx = Math.round(prefs.fontSize * prefs.lineHeight);

  // Sync page position whenever chapter changes OR pagination recalculates (fontSize, layout, etc.)
  useEffect(() => {
    if (pages.length === 0 || viewport.width <= 0) return;

    const chapterChanged = lastChapterIndexRef.current !== chapter.index;
    lastChapterIndexRef.current = chapter.index;

    const targetIndex = chapterChanged
      ? scrollRatioToPageIndex(enterAtEnd ? 1 : initialScrollRatio, pages.length)
      : reflowPageIndex(previousPages.current, pageIndexRef.current, pages);

    previousPages.current = pages;
    pageIndexRef.current = targetIndex;
    setPageIndex(targetIndex);

    const frame = requestAnimationFrame(() => {
      flatListRef.current?.scrollToOffset({
        offset: targetIndex * viewport.width,
        animated: false,
      });
    });

    if (chapterChanged && enterAtEnd) {
      onPageRatioChange(pageIndexToScrollRatio(targetIndex, pages.length), targetIndex, pages.length);
    }

    return () => cancelAnimationFrame(frame);
  }, [
    chapter.index,
    enterAtEnd,
    initialScrollRatio,
    onPageRatioChange,
    pages,
    viewport.width,
  ]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    const w = Math.floor(width);
    const h = Math.floor(height);
    setViewport((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
  }, []);

  const commitPageIndex = useCallback(
    (nextIndex: number) => {
      if (pages.length === 0) return;
      const clamped = Math.max(0, Math.min(pages.length - 1, nextIndex));
      if (clamped !== pageIndexRef.current) {
        pageIndexRef.current = clamped;
        setPageIndex(clamped);
        const ratio = pageIndexToScrollRatio(clamped, pages.length);
        onPageRatioChange(ratio, clamped, pages.length);
      }
    },
    [onPageRatioChange, pages.length],
  );

  const triggerBoundaryJump = useCallback(
    (direction: 'prev' | 'next') => {
      const now = Date.now();
      if (now - lastBoundaryJumpAtRef.current < 400) return;
      lastBoundaryJumpAtRef.current = now;
      if (direction === 'prev') {
        onRequestPrevChapter();
      } else {
        onRequestNextChapter();
      }
    },
    [onRequestNextChapter, onRequestPrevChapter],
  );

  const goToPage = useCallback(
    (target: number) => {
      if (pages.length === 0 || viewport.width <= 0) return;
      if (target < 0) {
        triggerBoundaryJump('prev');
        return;
      }
      if (target >= pages.length) {
        triggerBoundaryJump('next');
        return;
      }
      flatListRef.current?.scrollToOffset({
        offset: target * viewport.width,
        animated: true,
      });
      commitPageIndex(target);
    },
    [commitPageIndex, pages.length, triggerBoundaryJump, viewport.width],
  );

  const handleMomentumScrollEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (viewport.width <= 0) return;
      const offsetX = event.nativeEvent.contentOffset.x;
      const next = Math.round(offsetX / viewport.width);
      commitPageIndex(next);
    },
    [commitPageIndex, viewport.width],
  );

  const handleTouchStart = useCallback((event: GestureResponderEvent) => {
    touchStartXRef.current = event.nativeEvent.pageX;
    touchStartPageRef.current = pageIndexRef.current;
  }, []);

  const handleTouchEnd = useCallback(
    (event: GestureResponderEvent) => {
      if (pages.length === 0) return;
      const dx = event.nativeEvent.pageX - touchStartXRef.current;
      const startedPage = touchStartPageRef.current;
      const currentPage = pageIndexRef.current;
      if (startedPage === 0 && currentPage === 0 && dx > 52) {
        triggerBoundaryJump('prev');
      } else if (
        startedPage === pages.length - 1 &&
        currentPage === pages.length - 1 &&
        dx < -52
      ) {
        triggerBoundaryJump('next');
      }
    },
    [pages.length, triggerBoundaryJump],
  );

  const handlePagePressIn = useCallback((event: GestureResponderEvent) => {
    pressStartRef.current = {
      x: event.nativeEvent.pageX,
      y: event.nativeEvent.pageY,
    };
  }, []);

  const handlePagePress = useCallback(
    (event: GestureResponderEvent) => {
      if (viewport.width <= 0) return;
      const endX = event.nativeEvent.pageX;
      const endY = event.nativeEvent.pageY;
      const movedX = Math.abs(endX - pressStartRef.current.x);
      const movedY = Math.abs(endY - pressStartRef.current.y);
      if (movedX > 14 || movedY > 14) return;

      const xRatio = endX / viewport.width;
      if (xRatio < 0.3) {
        goToPage(pageIndexRef.current - 1);
      } else if (xRatio > 0.7) {
        goToPage(pageIndexRef.current + 1);
      } else {
        onToggleChrome();
      }
    },
    [goToPage, onToggleChrome, viewport.width],
  );

  const getItemLayout = useCallback(
    (_data: ArrayLike<ReaderPageData> | null | undefined, index: number) => ({
      length: viewport.width,
      offset: viewport.width * index,
      index,
    }),
    [viewport.width],
  );

  const renderPage = useCallback(
    ({ item }: { item: ReaderPageData }) => {
      const pageRatio = pageIndexToScrollRatio(item.pageIndex, item.totalPages);
      const overallPercent = computeReadingPercent(chapterIndex, pageRatio, chaptersCount);
      return (
        <Pressable
          onPressIn={handlePagePressIn}
          onPress={handlePagePress}
          style={[
            styles.page,
            {
              width: viewport.width,
              height: viewport.height,
              backgroundColor: rt.sheetBg,
              paddingHorizontal: prefs.horizontalPadding,
            },
          ]}
        >
          <View style={[styles.header, { height: PAGE_HEADER_HEIGHT }]}>
            <Text style={[styles.headerText, { color: rt.muted }]} numberOfLines={1}>
              {chapter.title}
            </Text>
          </View>

          <View
            style={[
              styles.body,
              {
                paddingVertical: PAGE_VERTICAL_PADDING,
              },
            ]}
          >
            {item.isFirstPage && item.title ? (
              <Text
                style={[
                  styles.chapterTitle,
                  {
                    color: rt.text,
                    fontSize: titleMetrics.fontSize,
                    lineHeight: titleMetrics.lineHeight,
                    marginBottom: titleMetrics.marginBottom,
                  },
                ]}
              >
                {item.title}
              </Text>
            ) : null}

            {item.paragraphs.map((block, idx) => (
              <HighlightedText
                key={`${chapter.index}-${item.pageIndex}-${block.paragraphIndex}-${idx}`}
                text={block.text}
                onWord={(!block.parallel && !translatedOnly) || lookupTranslation ? onWord : undefined}
                query={block.parallel ? '' : highlightQuery}
                readerTheme={rt}
                style={{
                  color: block.parallel ? rt.accent : rt.text,
                  fontSize: prefs.fontSize,
                  lineHeight: lineHeightPx,
                  marginBottom: idx < item.paragraphs.length - 1 ? prefs.paragraphSpacing : 0,
                }}
              />
            ))}
          </View>

          <View style={[styles.footer, { height: PAGE_FOOTER_HEIGHT }]}>
            <Text style={[styles.footerText, { color: rt.muted }]}>
              第 {item.pageIndex + 1}/{item.totalPages} 页
            </Text>
            <Text style={[styles.footerText, { color: rt.muted }]}>
              {chaptersCount > 0 ? `${overallPercent}%` : '—'}
            </Text>
            <Text style={[styles.footerText, { color: rt.muted }]}>{clock}</Text>
          </View>
        </Pressable>
      );
    },
    [
      chapter.index,
      chapter.title,
      chapterIndex,
      chaptersCount,
      clock,
      handlePagePress,
      handlePagePressIn,
      highlightQuery,
      onWord,
      lookupTranslation,
      translatedOnly,
      lineHeightPx,
      prefs.fontSize,
      prefs.horizontalPadding,
      prefs.paragraphSpacing,
      rt,
      titleMetrics.fontSize,
      titleMetrics.lineHeight,
      titleMetrics.marginBottom,
      viewport.height,
      viewport.width,
    ],
  );

  return (
    <View
      style={[styles.container, { backgroundColor: rt.sheetBg }]}
      onLayout={handleLayout}
    >
      {viewport.width > 0 && pages.length > 0 ? (
        <FlatList
          ref={flatListRef}
          data={pages}
          extraData={`${prefs.theme}-${highlightQuery}-${clock}-${pageIndex}`}
          keyExtractor={(item) => `${chapter.index}-${item.pageIndex}`}
          horizontal
          pagingEnabled
          bounces={false}
          showsHorizontalScrollIndicator={false}
          getItemLayout={getItemLayout}
          windowSize={3}
          initialNumToRender={2}
          maxToRenderPerBatch={2}
          removeClippedSubviews
          onMomentumScrollEnd={handleMomentumScrollEnd}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          renderItem={renderPage}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  page: {
    flexDirection: 'column',
  },
  header: {
    justifyContent: 'center',
  },
  headerText: {
    fontSize: 12,
  },
  body: {
    flex: 1,
    overflow: 'hidden',
  },
  chapterTitle: {
    fontFamily: 'serif',
    textAlign: 'center',
    fontWeight: '700',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  footerText: {
    fontVariant: ['tabular-nums'],
    fontSize: 12,
  },
});
