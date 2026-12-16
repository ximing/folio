import { describe, expect, it } from 'vitest';
import { parseShelfPage, shelfColumns, shelfPage } from '../shelf-pagination.js';

describe('shelf pagination', () => {
  it.each([[1040, 4], [1041, 5], [1260, 5], [1261, 6], [1609, 6], [1610, 7], [1920, 7]])(
    'fills four rows at width %i',
    (width, columns) => {
      expect(shelfColumns(width)).toBe(columns);
      const { pageSize } = shelfPage('grid', columns, 0);
      expect(pageSize).toBe(columns * 4);
      expect(shelfPage('grid', columns, pageSize)).toEqual({
        currentPage: 2, offset: pageSize, pageSize,
      });
    },
  );

  it('keeps the selected book on the page when switching views or resizing', () => {
    const anchor = 28 * 3;
    expect(shelfPage('grid', 7, anchor)).toEqual({ currentPage: 4, offset: 84, pageSize: 28 });
    expect(shelfPage('grid', 5, anchor)).toEqual({ currentPage: 5, offset: 80, pageSize: 20 });
    expect(shelfPage('list', 7, anchor)).toEqual({ currentPage: 4, offset: 72, pageSize: 24 });
  });

  it('accepts the first and last page and rejects invalid or out-of-range jumps', () => {
    expect(parseShelfPage('1', 70)).toBe(1);
    expect(parseShelfPage(' 070 ', 70)).toBe(70);
    for (const input of ['', ' ', '0', '-1', '1.5', '1e1', 'abc', '71']) {
      expect(parseShelfPage(input, 70)).toBeNull();
    }
  });
});
