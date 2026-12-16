import { useCallback, useMemo, useRef, useState } from 'react';
import {
  PanResponder,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import type { ReaderThemeTokens } from '../../theme/palette.js';

export interface ChapterScrubberProps {
  currentIndex: number;
  totalChapters: number;
  readerTheme: ReaderThemeTokens;
  onPreviewChange: (index: number | null) => void;
  onCommit: (index: number) => void;
}

export function ChapterScrubber({
  currentIndex,
  totalChapters,
  readerTheme,
  onPreviewChange,
  onCommit,
}: ChapterScrubberProps) {
  const trackWidthRef = useRef(0);
  const trackPageXRef = useRef(0);
  const trackViewRef = useRef<View>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const draggingIndexRef = useRef<number | null>(null);

  const maxIndex = Math.max(0, totalChapters - 1);

  const indexFromPageX = useCallback(
    (pageX: number): number => {
      if (maxIndex <= 0 || trackWidthRef.current <= 0) return 0;
      const localX = pageX - trackPageXRef.current;
      const ratio = Math.max(0, Math.min(1, localX / trackWidthRef.current));
      return Math.round(ratio * maxIndex);
    },
    [maxIndex],
  );

  const refreshMeasure = useCallback(() => {
    trackViewRef.current?.measureInWindow((x, _y, width) => {
      if (width > 0) {
        trackPageXRef.current = x;
        trackWidthRef.current = width;
      }
    });
  }, []);

  const handleMove = useCallback(
    (event: GestureResponderEvent) => {
      const idx = indexFromPageX(event.nativeEvent.pageX);
      draggingIndexRef.current = idx;
      setDraggingIndex(idx);
      onPreviewChange(idx);
    },
    [indexFromPageX, onPreviewChange],
  );

  const finishDrag = useCallback(
    (commit: boolean) => {
      const target = draggingIndexRef.current;
      draggingIndexRef.current = null;
      setDraggingIndex(null);
      onPreviewChange(null);
      if (commit && target !== null && target !== currentIndex) {
        onCommit(target);
      }
    },
    [currentIndex, onCommit, onPreviewChange],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => totalChapters > 1,
        onMoveShouldSetPanResponder: () => totalChapters > 1,
        onPanResponderGrant: (event) => {
          refreshMeasure();
          handleMove(event);
        },
        onPanResponderMove: (event) => {
          handleMove(event);
        },
        onPanResponderRelease: () => {
          finishDrag(true);
        },
        onPanResponderTerminate: () => {
          finishDrag(false);
        },
      }),
    [finishDrag, handleMove, refreshMeasure, totalChapters],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      trackWidthRef.current = event.nativeEvent.layout.width;
      refreshMeasure();
    },
    [refreshMeasure],
  );

  const displayIndex = draggingIndex ?? currentIndex;
  const fillPercent = maxIndex > 0 ? Math.max(0, Math.min(100, (displayIndex / maxIndex) * 100)) : 0;

  return (
    <View
      ref={trackViewRef}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="章节进度"
      accessibilityValue={{ min: 1, max: maxIndex + 1, now: displayIndex + 1 }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (actionName === 'increment' && currentIndex < maxIndex) onCommit(currentIndex + 1);
        if (actionName === 'decrement' && currentIndex > 0) onCommit(currentIndex - 1);
      }}
      style={styles.touchArea}
      onLayout={handleLayout}
      {...panResponder.panHandlers}
    >
      <View style={[styles.track, { backgroundColor: readerTheme.border }]}>
        <View
          style={[
            styles.fill,
            {
              width: `${fillPercent}%`,
              backgroundColor: readerTheme.accent,
            },
          ]}
        />
      </View>
      <View
        pointerEvents="none"
        style={[
          styles.thumbWrap,
          {
            left: `${fillPercent}%`,
          },
        ]}
      >
        <View
          style={[
            styles.thumb,
            {
              backgroundColor: readerTheme.accent,
              borderColor: readerTheme.sheetBg,
            },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  touchArea: {
    flex: 1,
    height: 44,
    justifyContent: 'center',
  },
  track: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 2,
  },
  thumbWrap: {
    position: 'absolute',
    marginLeft: -9,
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumb: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
  },
});
