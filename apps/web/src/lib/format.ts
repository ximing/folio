export function formatWordCount(words: number): string {
  if (!Number.isFinite(words) || words <= 0) return '0 字';
  if (words >= 10000) {
    const wan = words / 10000;
    if (wan >= 100) {
      return `${Math.round(wan)} 万字`;
    }
    const rounded = Math.round(words / 1000) / 10;
    return `${rounded.toFixed(1).replace(/\.0$/, '')} 万字`;
  }
  return `${words.toLocaleString('zh-CN')} 字`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const diffSec = Math.floor((nowMs - d.getTime()) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return formatDateTime(iso).slice(0, 10);
}

export function parseTagInput(raw: string, existing: string[] = []): string[] {
  const seen = new Set(existing.map((t) => t.trim().toLowerCase()));
  const next = [...existing];
  const parts = raw.split(/[,，、;\n]+/);
  for (const part of parts) {
    const cleaned = part.trim();
    if (!cleaned || cleaned.length > 32) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    if (next.length >= 20) break;
    seen.add(lower);
    next.push(cleaned);
  }
  return next;
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const trimmed = query.trim();
  if (!trimmed || !text) {
    return [{ text, matched: false }];
  }
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerQuery, cursor);
    if (idx === -1) {
      segments.push({ text: text.slice(cursor), matched: false });
      break;
    }
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), matched: false });
    }
    segments.push({ text: text.slice(idx, idx + trimmed.length), matched: true });
    cursor = idx + trimmed.length;
  }

  return segments.length > 0 ? segments : [{ text, matched: false }];
}

export interface CoverPalette {
  bg: string;
  spine: string;
  fg: string;
  muted: string;
  border: string;
}

const COVER_PALETTES: CoverPalette[] = [
  { bg: '#2f3e3b', spine: '#222e2b', fg: '#f4efe6', muted: '#b9c6c1', border: '#465853' }, // 黛青
  { bg: '#4a3029', spine: '#37211c', fg: '#f8f1e7', muted: '#d7bcb3', border: '#65443b' }, // 赭石
  { bg: '#2e3848', spine: '#202835', fg: '#f2f4f8', muted: '#b5c0d1', border: '#445066' }, // 藏蓝
  { bg: '#4f4331', spine: '#3b3123', fg: '#f8f3e8', muted: '#d4c6b0', border: '#6a5b44' }, // 栗棕
  { bg: '#3e3345', spine: '#2d2433', fg: '#f4eff7', muted: '#c6b9cf', border: '#55475e' }, // 暮紫
  { bg: '#394737', spine: '#293427', fg: '#f3f5ef', muted: '#bdcab8', border: '#4f614c' }, // 松烟绿
  { bg: '#5d3a2c', spine: '#45291e', fg: '#faf3ea', muted: '#dfc3b6', border: '#7a4e3d' }, // 陶红
];

export function bookCoverPalette(title: string): CoverPalette {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % COVER_PALETTES.length;
  return COVER_PALETTES[index]!;
}
