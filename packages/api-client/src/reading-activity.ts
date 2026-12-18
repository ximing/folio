import {
  isValidTimeZone,
  nextLocalMidnight,
  READING_IDLE_MS,
  READING_SLICE_MS,
  type ReadingSessionInput,
} from '@folio/dto';

export interface ReadingClock {
  now(): number;
  timeZone(): string;
  newId(): string;
}

export function browserTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && isValidTimeZone(zone) ? zone : 'UTC';
  } catch {
    return 'UTC';
  }
}

interface Segment {
  clientEventId: string;
  bookId: string;
  chapterIndex: number;
  paragraphIndex?: number;
  timeZone: string;
  startedAt: number;
  cursorAt: number;
  activeMs: number;
  lastActivityAt: number;
}

/**
 * Counts foreground reading. Idle gaps, background time and local midnights close a slice
 * so the reported wall clock stays close to the active time. Callers persist `take()` output
 * and retry the same `clientEventId` after a network failure.
 */
export class ReadingTracker {
  private foreground = false;
  private segment: Segment | null = null;
  private pending: ReadingSessionInput[] = [];
  private bookId: string | null = null;
  private chapterIndex = 0;
  private paragraphIndex: number | undefined;

  constructor(
    private readonly clock: ReadingClock,
    private readonly idleMs = READING_IDLE_MS,
    private readonly sliceMs = READING_SLICE_MS,
  ) {}

  setForeground(on: boolean): void {
    if (this.foreground && !on) {
      this.credit(this.clock.now());
      this.closeOpen();
    }
    this.foreground = on;
  }

  /** A visible passage counts as activity. Paragraph moves do not split the slice; chapter moves do. */
  note(bookId: string, chapterIndex: number, paragraphIndex?: number): void {
    const now = this.clock.now();
    const zone = this.zone();
    const moved = this.segment !== null && (
      this.segment.bookId !== bookId
      || this.segment.chapterIndex !== chapterIndex
      || this.segment.timeZone !== zone
    );
    if (moved) {
      this.credit(now);
      this.closeOpen();
    } else {
      this.credit(now);
    }
    this.bookId = bookId;
    this.chapterIndex = chapterIndex;
    this.paragraphIndex = paragraphIndex;
    if (!this.foreground) return;
    if (!this.segment) this.openAt(now, now);
    else {
      this.segment.lastActivityAt = now;
      this.segment.paragraphIndex = paragraphIndex;
    }
  }

  tick(): void {
    this.credit(this.clock.now());
  }

  /** Return finished slices. `closeOpen` also ends the slice still in progress. */
  take(closeOpen = false): ReadingSessionInput[] {
    this.credit(this.clock.now());
    if (closeOpen) this.closeOpen();
    const finished = this.pending;
    this.pending = [];
    return finished;
  }

  private zone(): string {
    const zone = this.clock.timeZone();
    return isValidTimeZone(zone) ? zone : 'UTC';
  }

  private closeOpen(): void {
    if (!this.segment) return;
    this.finish(this.segment, this.segment.cursorAt);
    this.segment = null;
  }

  private openAt(at: number, lastActivityAt: number): void {
    if (!this.bookId) return;
    const segment: Segment = {
      clientEventId: this.clock.newId(),
      bookId: this.bookId,
      chapterIndex: this.chapterIndex,
      timeZone: this.zone(),
      startedAt: at,
      cursorAt: at,
      activeMs: 0,
      lastActivityAt,
    };
    if (this.paragraphIndex !== undefined) segment.paragraphIndex = this.paragraphIndex;
    this.segment = segment;
  }

  private finish(segment: Segment, endedAt: number): void {
    const end = Math.max(segment.startedAt, endedAt);
    const activeSeconds = Math.floor(segment.activeMs / 1000);
    if (activeSeconds < 1 || end <= segment.startedAt) return;
    const draft: ReadingSessionInput = {
      clientEventId: segment.clientEventId,
      bookId: segment.bookId,
      startedAt: new Date(segment.startedAt).toISOString(),
      endedAt: new Date(end).toISOString(),
      timeZone: segment.timeZone,
      activeSeconds,
      chapterIndex: segment.chapterIndex,
    };
    if (segment.paragraphIndex !== undefined) draft.paragraphIndex = segment.paragraphIndex;
    this.pending.push(draft);
  }

  private credit(now: number): void {
    if (!this.foreground) return;
    for (let guard = 0; this.segment && guard < 48; guard += 1) {
      const current = this.segment;
      if (current.activeMs >= this.sliceMs) {
        const at = current.cursorAt;
        this.finish(current, at);
        this.openAt(at, current.lastActivityAt);
        continue;
      }
      const idleEnd = current.lastActivityAt + this.idleMs;
      const limit = Math.min(now, idleEnd);
      if (current.cursorAt < limit) {
        const midnight = nextLocalMidnight(current.cursorAt, current.timeZone);
        const sliceAt = current.cursorAt + (this.sliceMs - current.activeMs);
        const boundary = Math.min(limit, midnight, sliceAt);
        if (boundary <= current.cursorAt) break;
        current.activeMs += boundary - current.cursorAt;
        current.cursorAt = boundary;
        if (boundary < limit && (boundary === midnight || boundary === sliceAt)) {
          this.finish(current, boundary);
          this.openAt(boundary, current.lastActivityAt);
          continue;
        }
      }
      if (now >= idleEnd) {
        this.finish(current, idleEnd);
        this.segment = null;
      }
      return;
    }
  }
}
