import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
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
  anchorPageIndex,
  getPageAnchor,
  type PageAnchor,
  type ReadingAnchor,
  scrollRatioToPageIndex,
  type ReaderPageData,
} from './paginator.js';

import { useStableParagraphs } from './use-stable-paragraphs.js';
import type { VisibleWindow } from './visible-window.js';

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
  initialAnchor?: ReadingAnchor;
  sourceLengths: readonly number[];
  onVisible: (window: VisibleWindow) => void;
  onPageRatioChange: (ratio: number, anchor?: ReadingAnchor) => void;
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
  initialAnchor,
  sourceLengths,
  onVisible,
  onToggleChrome,
  onRequestPrevChapter,
  onRequestNextChapter,
}: PagedReaderViewProps) {
  const rt = useReaderTheme(prefs.theme);
  const { displayed, freeze, resume } = useStableParagraphs(paragraphs);
  const [position, setPosition] = useState<PageAnchor | undefined>(initialAnchor);
  const pivot = useRef<PageAnchor | undefined>(initialAnchor);
  const slide = useRef(new Animated.Value(0)).current;
  const animating = useRef(false);

  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [clock, setClock] = useState(() => formatClock());

  const pressStartRef = useRef({ x: 0, y: 0 });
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
      paragraphs: displayed,
      sourceLengths,
      anchor: pivot.current,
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
    displayed,
    sourceLengths,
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

  const pageIndex = position ? anchorPageIndex(pages, position)
    : scrollRatioToPageIndex(enterAtEnd ? 1 : initialScrollRatio, pages.length);
  const page = pages[pageIndex];

  // The center panel is always the same native view. New batches can change
  // page numbers on either side, but only a tap or a swipe moves the track.
  useLayoutEffect(() => {
    if (!page) return;
    const start = getPageAnchor(page);
    if (!start) return;
    if (!position) {
      pivot.current = start;
      setPosition(start);
    }
    onVisible({ ...start, last: page.paragraphs.at(-1)?.paragraphIndex ?? 0 });
  }, [page, position, onVisible]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    const w = Math.floor(width);
    const h = Math.floor(height);
    setViewport((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
  }, []);

  const turn = useCallback((delta: number) => {
    if (animating.current) return;
    const target = pageIndex + delta;
    const next = pages[target];
    if (!next || delta === 0) {
      slide.setValue(0);
      resume();
      if (delta < 0) onRequestPrevChapter();
      if (delta > 0) onRequestNextChapter();
      return;
    }
    animating.current = true;
    freeze();
    Animated.timing(slide, {
      toValue: -delta * viewport.width, duration: 140, useNativeDriver: true,
    }).start(({ finished }) => {
      animating.current = false;
      if (finished) {
        const start = getPageAnchor(next) ?? { paragraphIndex: 0, paragraphOffset: 0 };
        pivot.current = start;
        setPosition(start);
        onPageRatioChange(pageIndexToScrollRatio(target, pages.length), start);
      }
      slide.setValue(0);
      resume();
    });
  }, [freeze, onPageRatioChange, onRequestNextChapter, onRequestPrevChapter,
    pageIndex, pages, resume, slide, viewport.width]);

  // Keep the native responder across renders while a translation finishes under a finger.
  const gesture = useRef({ freeze, turn, pageIndex, count: pages.length, width: viewport.width });
  gesture.current = { freeze, turn, pageIndex, count: pages.length, width: viewport.width };
  const swipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dx, dy }) =>
      !animating.current && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy),
    onPanResponderGrant: () => gesture.current.freeze(),
    onPanResponderMove: (_, { dx }) => {
      const { pageIndex, count, width } = gesture.current;
      const boundary = (dx > 0 && pageIndex === 0) || (dx < 0 && pageIndex === count - 1);
      slide.setValue(boundary ? dx * 0.15 : Math.max(-width, Math.min(width, dx)));
    },
    onPanResponderRelease: (_, { dx, vx }) => {
      const move = Math.abs(dx) > 52 || (Math.abs(dx) > 20 && Math.abs(vx) > 0.45);
      gesture.current.turn(move ? (dx > 0 ? -1 : 1) : 0);
    },
    onPanResponderTerminate: () => gesture.current.turn(0),
  }), [slide]);
  useEffect(() => () => slide.stopAnimation(), [slide]);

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
        turn(-1);
      } else if (xRatio > 0.7) {
        turn(1);
      } else {
        onToggleChrome();
      }
    },
    [onToggleChrome, turn, viewport.width],
  );

  const renderPage = useCallback(
    (item: ReaderPageData) => {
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
      {page && (
        <Animated.View
          {...swipe.panHandlers}
          style={{ flexDirection: 'row', width: viewport.width * 3, marginLeft: -viewport.width,
            transform: [{ translateX: slide }] }}
        >
          {[-1, 0, 1].map(delta => {
            const item = pages[pageIndex + delta];
            return (
              <View key={delta} style={{ width: viewport.width }}
                accessibilityElementsHidden={delta !== 0}
                importantForAccessibility={delta === 0 ? 'auto' : 'no-hide-descendants'}>
                {item ? renderPage(item) : null}
              </View>
            );
          })}
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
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
