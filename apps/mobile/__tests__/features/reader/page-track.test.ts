import { describe, expect, it } from 'vitest';
import { pageWindow, dragPosition } from '../../../src/features/reader/page-track.js';
import { anchorPageIndex, getPageAnchor, paginateChapter } from '../../../src/features/reader/paginator.js';

describe('paged reader track', () => {
  it('retains the incoming panel through consecutive turns, reversals and chapter edges', () => {
    const pages = Array.from({ length: 33 }, (_, i) => ({ id: i }));
    let index = 12;
    let slot = 0;
    for (const to of [32, 0, 12, 11, 12]) {
      while (index !== to) {
        const direction = Math.sign(to - index);
        const before = pageWindow(pages, index, slot);
        const incoming = before.find(panel => panel.item === pages[index + direction])!;
        const destination = slot + direction;
        expect(incoming.slot - destination).toBe(0);
        index += direction;
        slot = destination;
        const after = pageWindow(pages, index, slot);
        expect(after.length).toBe(index === 0 || index === pages.length - 1 ? 2 : 3);
        expect(after.filter(p => p.current)).toEqual([{ ...incoming, current: true }]);
        expect(after.find(p => p.slot === slot - direction)?.item).toBe(pages[index - direction]);
      }
    }
  });

  it('drags relative to the settled slot and allows easing back without crossing an edge', () => {
    expect(dragPosition(5, 400, 0, 8, 16)).toBe(5);
    expect(dragPosition(5, 400, -100, 8, 16)).toBe(5.25);
    expect(dragPosition(-4, 400, 200, 2, 16)).toBe(-4.5);
    expect(dragPosition(-4, 400, -800, 2, 16)).toBe(-3);
    expect(dragPosition(-4, 400, 400, 0, 16)).toBeCloseTo(-4.15);
    expect(dragPosition(7, 400, -400, 15, 16)).toBeCloseTo(7.15);
    expect(dragPosition(7, 0, -40, 15, 16)).toBe(7);
  });

  it('keeps a translated passage in the same native panel even if its page number changes', () => {
    const paragraphs = Array.from({ length: 80 }, (_, n) => ({ text: '山中来信 ' + n }));
    const layout = {
      chapterTitle: '山中', content: '', viewportWidth: 360, viewportHeight: 630,
      fontSize: 18, lineHeight: 1.8, paragraphSpacing: 12, horizontalPadding: 20,
      sourceLengths: paragraphs.map(p => p.text.length),
    };
    const before = paginateChapter({ ...layout, paragraphs });
    const incoming = pageWindow(before, 2, 0).find(p => p.slot === 1)!;
    const anchor = getPageAnchor(incoming.item)!;
    const after = paginateChapter({
      ...layout, anchor,
      paragraphs: paragraphs.map(p => ({ ...p, parallel: 'Letters from the mountains.' })),
    });
    const index = anchorPageIndex(after, anchor);
    expect(index).toBeGreaterThan(incoming.item.pageIndex);
    const center = pageWindow(after, index, 1).find(p => p.current)!;
    expect(center.slot).toBe(incoming.slot);
    expect(getPageAnchor(center.item)).toMatchObject(anchor);
  });
});
