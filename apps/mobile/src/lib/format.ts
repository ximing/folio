import type { BookSerialStatus, SyncJobStatus } from '@folio/dto';
export { bookCoverPalette, type CoverPalette } from '../theme/palette';

export function formatWordCount(words: number): string {
  if (!Number.isFinite(words) || words <= 0) return '0 字';
  if (words >= 10_000) {
    const wan = words / 10_000;
    if (wan >= 100) {
      return `${Math.round(wan)} 万字`;
    }
    const rounded = Math.round(words / 1_000) / 10;
    return `${rounded.toFixed(1).replace(/\.0$/, '')} 万字`;
  }
  return `${Math.round(words)} 字`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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

export function formatSerialStatus(status: BookSerialStatus): string {
  if (status === 'ongoing') return '连载中';
  if (status === 'completed') return '已完结';
  return '未知';
}

export function formatSyncJobStatus(status: SyncJobStatus): string {
  switch (status) {
    case 'pending':
      return '排队中';
    case 'running':
      return '抓取中';
    case 'completed':
      return '已完成';
    case 'partial_completed':
      return '部分完成';
    case 'failed':
      return '失败';
    case 'cancelled':
      return '已取消';
    case 'skipped':
      return '已跳过';
  }
}

export function computeReadingPercent(
  chapterIndex: number | undefined,
  scrollRatio: number | undefined,
  chapterCount: number,
): number {
  if (chapterIndex === undefined || chapterCount <= 0) return 0;
  const clampedChapter = Math.max(0, Math.min(chapterCount - 1, chapterIndex));
  const clampedScroll = Math.max(0, Math.min(1, scrollRatio ?? 0));
  const progress = (clampedChapter + clampedScroll) / chapterCount;
  return Math.max(0, Math.min(100, Math.round(progress * 100)));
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
