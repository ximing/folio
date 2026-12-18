export interface GraphPoint {
  x: number;
  y: number;
}

/** Stable circle layout. One node sits in the middle so a single person stays readable. */
export function layoutGraph(count: number, width: number, height: number): GraphPoint[] {
  if (count <= 0 || width <= 0 || height <= 0) return [];
  const cx = width / 2;
  const cy = height / 2;
  if (count === 1) return [{ x: cx, y: cy }];
  const rx = Math.max(28, width / 2 - 42);
  const ry = Math.max(24, height / 2 - 32);
  return Array.from({ length: count }, (_, index) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
    return {
      x: cx + rx * Math.cos(angle),
      y: cy + ry * Math.sin(angle),
    };
  });
}

export function shortLabel(name: string, max = 4): string {
  const chars = [...name];
  return chars.length > max ? chars.slice(0, max).join('') : name;
}
