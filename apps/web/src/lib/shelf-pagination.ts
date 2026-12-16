export function shelfColumns(width: number) {
  if (width <= 1040) return 4;
  if (width <= 1260) return 5;
  return width < 1610 ? 6 : 7;
}

// Keep the same book in view when a resize or layout switch changes page boundaries.
export function shelfPage(layout: 'grid' | 'list', columns: number, anchor: number) {
  const pageSize = layout === 'grid' ? columns * 4 : 24;
  const index = Math.floor(anchor / pageSize);
  return { pageSize, offset: index * pageSize, currentPage: index + 1 };
}

export function parseShelfPage(input: string, totalPages: number) {
  const value = input.trim();
  if (!/^\d+$/.test(value)) return null;
  const page = Number(value);
  return page >= 1 && page <= totalPages ? page : null;
}
