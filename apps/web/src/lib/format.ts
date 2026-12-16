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
  ornament?: string;
  bg: string;
  spine: string;
  fg: string;
  muted: string;
  border: string;
}

const ORNAMENTS = [
  'M0 33 Q20 41 40 29 T75 24 T105 12 M0 35 Q20 43 40 31 T75 26 T105 14 M0 37 Q20 45 40 33 T75 28 T105 16 M0 39 Q20 47 40 35 T75 30 T105 18 M0 41 Q20 49 40 37 T75 32 T105 20 M0 43 Q20 51 40 39 T75 34 T105 22 M0 45 Q20 53 40 41 T75 36 T105 24 M0 47 Q20 55 40 43 T75 38 T105 26 M62 16a7 7 0 1 1 .1 0',
  'M14 23L28 14L39 30L61 27L75 11L91 15 M6 37Q35 16 73 38 M33 45A25 25 0 1 1 81 46 M36 45A22 22 0 1 1 78 46 M54 9L55 16L61 17L55 18L54 25L53 18L47 17L53 16Z M71 11h8M75 7v8 M12 23h5M14 21v5',
  'M4 39 Q25 11 34 30 T66 28 T105 19 M4 41 Q25 13 34 32 T66 30 T105 21 M4 43 Q25 15 34 34 T66 32 T105 23 M4 45 Q25 17 34 36 T66 34 T105 25 M4 47 Q25 19 34 38 T66 36 T105 27 M4 49 Q25 21 34 40 T66 38 T105 29 M4 51 Q25 23 34 42 T66 40 T105 31 M4 53 Q25 25 34 44 T66 42 T105 33 M34 27L51 7L64 25 M48 10L53 19L56 16',
  'M16 49Q48 32 93 4 M25 44Q27 19 43 10Q42 31 25 44 M38 36Q62 32 74 38Q57 46 38 36M49 30Q46 12 64 1Q60 20 49 30 M63 23Q78 12 94 19Q76 28 63 23 M42 35Q62 21 70 2',
  'M44 28a6 6 0 1 0 12 0a6 6 0 1 0 -12 0 M42 28a8 8 0 1 0 16 0a8 8 0 1 0 -16 0 M33 28a17 17 0 1 0 34 0a17 17 0 1 0 -34 0 M31 28a19 19 0 1 0 38 0a19 19 0 1 0 -38 0 M26 28a24 24 0 1 0 48 0a24 24 0 1 0 -48 0 M18 28H82 M50 1V51M34 12L66 44M34 44L66 12',
];

const COVER_PALETTES: CoverPalette[] = [
  { bg: '#235748', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#914c38', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#253c56', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#795528', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#554365', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#42553e', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#863f4e', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#31606b', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#77594d', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#415169', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#495847', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#6c3949', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
  { bg: '#4e505f', spine: '#192e2d', fg: '#fff9e8', muted: '#ede1cb', border: '#e7c994' },
];

export function bookCoverPalette(title: string): CoverPalette {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % COVER_PALETTES.length;
  return { ...COVER_PALETTES[index]!, ornament: ORNAMENTS[Math.abs(hash) % ORNAMENTS.length] };
}
