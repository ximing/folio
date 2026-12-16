import type { ReadingProgress } from '@folio/dto';

// Paragraph wrappers are in document order. Avoid measuring every paragraph on scroll.
export function visibleRange(nodes: ArrayLike<Element>, top: number, bottom: number) {
  if (!nodes.length) return null;
  function firstMatching(matches: (rect: DOMRect) => boolean) {
    let start = 0;
    let end = nodes.length;
    while (start < end) {
      const mid = (start + end) >>> 1;
      if (matches(nodes[mid].getBoundingClientRect())) end = mid;
      else start = mid + 1;
    }
    return start;
  }
  const first = Math.min(nodes.length - 1, firstMatching(rect => rect.bottom > top));
  const last = Math.max(first, firstMatching(rect => rect.top >= bottom) - 1);
  return { first, last };
}

export function visibleParagraphs(body: Element) {
  const top = body.closest('.reader-shell[data-focus="true"]') ? 0 : 62;
  const range = visibleRange(body.children, top, window.innerHeight);
  if (!range) return null;
  const node = body.children[range.first];
  const rect = node.getBoundingClientRect();
  return { ...range, node, rect, top };
}

type Position = Pick<ReadingProgress, 'scrollRatio' | 'paragraphIndex' | 'paragraphOffset'>;

export function readingPosition(body: Element, paragraphs: string[]): Position {
  const height = document.documentElement.scrollHeight - window.innerHeight;
  const scrollRatio = height > 0 ? Math.min(1, Math.max(0, window.scrollY / height)) : 0;
  const visible = visibleParagraphs(body);
  if (!visible || scrollRatio === 0) return { scrollRatio };
  const { first, top, rect, node } = visible;
  // When reading a parallel translation, stay at the same source paragraph.
  // Estimate a UTF-16 source offset for long paragraphs spanning multiple screens.
  const translation = node.querySelector('.translated-text');
  const sourceHeight = body.getAttribute('data-mode') === 'bilingual' && translation
    ? translation.getBoundingClientRect().top - rect.top : rect.height;
  const fraction = Math.min(1, Math.max(0, (top - rect.top) / Math.max(1, sourceHeight)));
  return {
    scrollRatio, paragraphIndex: first,
    paragraphOffset: Math.min(Math.max(0, paragraphs[first].length - 1), Math.round(fraction * paragraphs[first].length)),
  };
}

export function restoreReadingPosition(body: Element, paragraphs: string[], saved: Position) {
  const { scrollRatio, paragraphIndex, paragraphOffset } = saved;
  const height = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  let y = height * scrollRatio;
  if (paragraphIndex !== undefined && body.children[paragraphIndex] && scrollRatio !== 1) {
    const rect = body.children[paragraphIndex].getBoundingClientRect();
    const fraction = Math.min(1, (paragraphOffset ?? 0) / Math.max(1, paragraphs[paragraphIndex]?.length ?? 0));
    const top = body.closest('.reader-shell[data-focus="true"]') ? 0 : 62;
    y = window.scrollY + rect.top - top + fraction * rect.height;
  }
  window.scrollTo({ top: Math.round(y), behavior: 'instant' });
}
