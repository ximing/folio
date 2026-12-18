import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import type { ChapterDetail } from '@folio/dto';
import { computeReadingPercent } from '../../lib/format.js';
import type { ReaderPrefs } from '../../lib/reader-prefs.js';
import { useReaderTheme } from '../../theme/use-theme.js';
import { HighlightedText } from './HighlightedText.js';
import type { ReadingParagraph } from './reading-paragraphs.js';
import { visibleWindow, restoreOffset, type VisibleWindow, type ParagraphFrame } from './visible-window.js';
import { useStableParagraphs } from './use-stable-paragraphs.js';
import { getChapterTitleMetrics, type ReadingAnchor } from './paginator.js';

export interface ScrollReaderViewProps {
  chapter: ChapterDetail;
  paragraphs: readonly ReadingParagraph[];
  chaptersCount: number;
  chapterIndex: number;
  prefs: ReaderPrefs;
  initialScrollRatio: number;
  highlightQuery: string;
  onWord: (word: string) => void;
  lookupTranslation: boolean;
  translatedOnly: boolean;
  initialAnchor?: ReadingAnchor;
  sourceLengths: readonly number[];
  onVisible: (window: VisibleWindow) => void;
  onScrollRatioChange: (ratio: number, anchor?: ReadingAnchor) => void;
  onToggleChrome: () => void;
  onRequestPrevChapter: () => void;
  onRequestNextChapter: () => void;
  onMarkParagraph?: (paragraphIndex: number) => void;
}

export function ScrollReaderView({
  chapter,
  paragraphs,
  chaptersCount,
  chapterIndex,
  prefs,
  initialScrollRatio,
  highlightQuery,
  onWord,
  lookupTranslation,
  translatedOnly,
  onScrollRatioChange,
  initialAnchor,
  sourceLengths,
  onVisible,
  onToggleChrome,
  onRequestPrevChapter,
  onRequestNextChapter,
  onMarkParagraph,
}: ScrollReaderViewProps) {
  const rt = useReaderTheme(prefs.theme);
  const scrollRef = useRef<ScrollView>(null);

  const layoutHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const { displayed, freeze, resume } = useStableParagraphs(paragraphs);
  const frames = useRef<ParagraphFrame[]>([]);
  const restored = useRef(false);
  const dragging = useRef(false);
  const offsetY = useRef(0);
  const scheduled = useRef<number | null>(null);
  const pressStartRef = useRef({ x: 0, y: 0 });

  const titleMetrics = useMemo(
    () => getChapterTitleMetrics(prefs.fontSize, prefs.paragraphSpacing),
    [prefs.fontSize, prefs.paragraphSpacing],
  );
  const lineHeightPx = Math.round(prefs.fontSize * prefs.lineHeight);

  const report = useCallback((manual: boolean) => {
    const window = visibleWindow(frames.current, sourceLengths, offsetY.current, layoutHeightRef.current);
    if (!window) return;
    onVisible(window);
    if (!manual) return;
    const maxScroll = Math.max(0, contentHeightRef.current - layoutHeightRef.current);
    const ratio = maxScroll ? Math.max(0, Math.min(1, offsetY.current / maxScroll)) : 0;
    onScrollRatioChange(ratio, window);
  }, [onScrollRatioChange, onVisible, sourceLengths]);

  // Wait for the whole initial native layout. Reflow and translation updates
  // must never repeat the one-time restore or write synthetic reading progress.
  const scheduleReport = useCallback(() => {
    if (scheduled.current !== null) return;
    scheduled.current = requestAnimationFrame(() => {
      scheduled.current = null;
      if (!layoutHeightRef.current || !contentHeightRef.current ||
          frames.current.length !== sourceLengths.length) return;
      if (!restored.current) {
        if (sourceLengths.some((_, i) => !frames.current[i]?.height)) return;
        restored.current = true;
        const max = Math.max(0, contentHeightRef.current - layoutHeightRef.current);
        const y = restoreOffset(initialAnchor, frames.current, sourceLengths, max, initialScrollRatio);
        offsetY.current = y;
        if (y > 0) scrollRef.current?.scrollTo({ y, animated: false });
      }
      report(false);
    });
  }, [initialAnchor, initialScrollRatio, report, sourceLengths]);
  useEffect(() => () => {
    if (scheduled.current !== null) cancelAnimationFrame(scheduled.current);
    scheduled.current = null;
  }, []);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    layoutHeightRef.current = event.nativeEvent.layout.height;
    scheduleReport();
  }, [scheduleReport]);

  const handleContentSizeChange = useCallback((_width: number, height: number) => {
    contentHeightRef.current = height;
    scheduleReport();
  }, [scheduleReport]);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!restored.current) return;
    offsetY.current = event.nativeEvent.contentOffset.y;
    report(dragging.current);
  }, [report]);

  const handlePressIn = useCallback((event: GestureResponderEvent) => {
    pressStartRef.current = {
      x: event.nativeEvent.pageX,
      y: event.nativeEvent.pageY,
    };
  }, []);

  const handleBodyPress = useCallback(
    (event: GestureResponderEvent) => {
      if (dragging.current) return;
      const dx = Math.abs(event.nativeEvent.pageX - pressStartRef.current.x);
      const dy = Math.abs(event.nativeEvent.pageY - pressStartRef.current.y);
      if (dx > 12 || dy > 12) return;
      onToggleChrome();
    },
    [onToggleChrome],
  );

  const hasPrev = chapter.prevIndex !== null && chapter.prevIndex !== undefined;
  const hasNext = chapter.nextIndex !== null && chapter.nextIndex !== undefined;
  const endPercent = computeReadingPercent(chapterIndex, 1, chaptersCount);

  return (
    <ScrollView
      ref={scrollRef}
      maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
      style={[styles.sheet, { backgroundColor: rt.sheetBg }]}
      contentContainerStyle={[
        styles.content,
        { paddingHorizontal: prefs.horizontalPadding },
      ]}
      onLayout={handleLayout}
      onContentSizeChange={handleContentSizeChange}
      onScroll={handleScroll}
      onScrollBeginDrag={() => {
        restored.current = dragging.current = true;
        freeze();
      }}
      onScrollEndDrag={event => {
        handleScroll(event);
        dragging.current = false;
        resume(120);
      }}
      onMomentumScrollBegin={() => {
        dragging.current = true;
        freeze();
      }}
      onMomentumScrollEnd={event => {
        handleScroll(event);
        dragging.current = false;
        resume();
      }}
      scrollEventThrottle={120}
      showsVerticalScrollIndicator={false}
    >
      <Pressable
        onPressIn={handlePressIn}
        onPress={handleBodyPress}
      >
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
          {chapter.title}
        </Text>
      </Pressable>

      {displayed.map(({ text, parallel }, idx) => (
        <Pressable
          key={chapter.index + '-' + idx}
          onLayout={event => {
            const { y, height } = event.nativeEvent.layout;
            frames.current[idx] = { ...frames.current[idx], y, height };
            scheduleReport();
          }}
          onPressIn={handlePressIn}
          onPress={handleBodyPress}
          onLongPress={() => onMarkParagraph?.(idx)}
          delayLongPress={350}
          style={{ paddingBottom: prefs.paragraphSpacing }}
        >
          <HighlightedText
            text={'\u3000\u3000' + text}
            onLayout={event => {
              const frame = frames.current[idx] ?? { y: 0, height: 0 };
              frames.current[idx] = { ...frame, textHeight: event.nativeEvent.layout.height };
            }}
            query={highlightQuery}
            onWord={!translatedOnly || lookupTranslation ? onWord : undefined}
            readerTheme={rt}
            style={{ color: rt.text, fontSize: prefs.fontSize, lineHeight: lineHeightPx }}
          />
          {parallel ? (
            <HighlightedText
              text={'\u3000\u3000' + parallel}
              query=""
              readerTheme={rt}
              onWord={lookupTranslation ? onWord : undefined}
              style={{ color: rt.accent, fontSize: prefs.fontSize, lineHeight: lineHeightPx, marginTop: 4 }}
            />
          ) : null}
        </Pressable>
      ))}

      <Pressable
        style={styles.pressableFill}
        onPressIn={handlePressIn}
        onPress={handleBodyPress}
      >
        <View
          style={[
            styles.endCard,
            {
              backgroundColor: rt.surface,
              borderColor: rt.border,
            },
          ]}
        >
          <Text style={[styles.endHint, { color: rt.muted }]}>
            {chaptersCount > 0
              ? `本章已读完 · 全书第 ${chapterIndex + 1}/${chaptersCount} 章（${endPercent}%）`
              : '本章已读完'}
          </Text>
          <View style={styles.endActions}>
            <Pressable
              disabled={!hasPrev}
              onPress={onRequestPrevChapter}
              style={({ pressed }) => [
                styles.endBtn,
                {
                  borderColor: rt.border,
                  backgroundColor: rt.sheetBg,
                },
                !hasPrev ? styles.btnDisabled : null,
                pressed && hasPrev ? styles.btnPressed : null,
              ]}
            >
              <ChevronLeft size={16} color={rt.text} />
              <Text style={[styles.endBtnText, { color: rt.text }]}>上一章</Text>
            </Pressable>

            <Pressable
              disabled={!hasNext}
              onPress={onRequestNextChapter}
              style={({ pressed }) => [
                styles.endBtn,
                {
                  borderColor: hasNext ? rt.accent : rt.border,
                  backgroundColor: hasNext ? rt.accent : rt.sheetBg,
                },
                !hasNext ? styles.btnDisabled : null,
                pressed && hasNext ? styles.btnPressed : null,
              ]}
            >
              <Text
                style={[
                  styles.endBtnText,
                  { color: hasNext ? rt.onAccent : rt.muted },
                ]}
              >
                {hasNext ? '下一章' : '已是最后一章'}
              </Text>
              {hasNext ? <ChevronRight size={16} color={rt.onAccent} /> : null}
            </Pressable>
          </View>
        </View>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  sheet: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingTop: 36,
    paddingBottom: 48,
  },
  pressableFill: {
    flexGrow: 1,
  },
  chapterTitle: {
    fontFamily: 'serif',
    textAlign: 'center',
    fontWeight: '700',
  },
  endCard: {
    marginTop: 24,
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    gap: 12,
  },
  endHint: {
    fontSize: 12,
    textAlign: 'center',
  },
  endActions: {
    flexDirection: 'row',
    gap: 10,
  },
  endBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 12,
  },
  endBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
  btnDisabled: {
    opacity: 0.4,
  },
  btnPressed: {
    opacity: 0.82,
  },
});
