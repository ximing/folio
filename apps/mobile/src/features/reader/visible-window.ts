import type { ReadingAnchor } from './paginator.js';

export interface VisibleWindow extends ReadingAnchor {
  last: number;
}

export interface ParagraphFrame {
  y: number;
  height: number;
  textHeight?: number;
}

// Y positions come from actual native layout, including paragraph spacing.
// Map a continuation of a translated paragraph back to its source character range.
export function visibleWindow(
  frames: readonly ParagraphFrame[], lengths: readonly number[], top: number, height: number,
): VisibleWindow | undefined {
  if (!frames.length || height <= 0) return;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const frame = frames[mid];
    if (!frame) return;
    if (frame.y + frame.height <= top) lo = mid + 1;
    else hi = mid;
  }
  const frame = frames[lo];
  if (!frame) return;
  let last = lo;
  while (frames[last + 1] && frames[last + 1]!.y < top + height) last++;
  const length = lengths[lo] ?? 0;
  const body = frame.textHeight ?? frame.height;
  const inside = top - frame.y;
  const continuation = inside > body && frame.height > body;
  const ratio = continuation
    ? (inside - body) / Math.max(1, frame.height - body)
    : inside / Math.max(1, body);
  return {
    paragraphIndex: lo,
    paragraphOffset: Math.max(0, Math.min(length - 1, Math.floor(ratio * length))),
    last,
  };
}

export function restoreOffset(
  anchor: ReadingAnchor | undefined, frames: readonly ParagraphFrame[], lengths: readonly number[],
  maxScroll: number, fallbackRatio: number,
) {
  const frame = anchor && frames[anchor.paragraphIndex];
  const length = anchor && lengths[anchor.paragraphIndex];
  if (!anchor || !frame || !length || (!anchor.paragraphIndex && !anchor.paragraphOffset && fallbackRatio === 0)) {
    return fallbackRatio * maxScroll;
  }
  const offset = Math.min(1, anchor.paragraphOffset / length) * (frame.textHeight ?? frame.height);
  return Math.max(0, Math.min(maxScroll, frame.y + offset));
}
