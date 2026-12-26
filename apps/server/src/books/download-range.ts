export type DownloadRange =
  | { status: 200 }
  | { status: 206; start: number; end: number }
  | { status: 416 };

// Serve one byte interval. Unsupported units and multi-range requests get the
// ordinary full response. Only a matching strong validator permits If-Range.
export function downloadRange(
  size: number,
  etag: string,
  range?: string,
  ifRange?: string,
): DownloadRange {
  if (!range || (ifRange !== undefined && ifRange !== etag)) return { status: 200 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return { status: 200 };
  const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start > end) return { status: 416 };
  return { status: 206, start, end };
}
