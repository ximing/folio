// These positions belong to the track, independent of page numbers after reflow.
export function pageWindow<T>(pages: readonly T[], pageIndex: number, slot: number) {
  const panels: { item: T; slot: number; current: boolean }[] = [];
  for (let delta = -1; delta <= 1; delta++) {
    const item = pages[pageIndex + delta];
    if (item !== undefined) panels.push({ item, slot: slot + delta, current: delta === 0 });
  }
  return panels;
}

export function dragPosition(slot: number, width: number, dx: number, index: number, count: number) {
  if (width <= 0) return slot;
  const boundary = (dx > 0 && index === 0) || (dx < 0 && index === count - 1);
  const distance = Math.max(-1, Math.min(1, dx / width));
  return slot - distance * (boundary ? 0.15 : 1);
}
