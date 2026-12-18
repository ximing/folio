import type { ReadingSessionInput } from '@folio/dto';
import { ReadingTracker } from '@folio/api-client';

export interface ReadingSample {
  bookId: string;
  chapterIndex: number;
  paragraphIndex?: number;
}

/**
 * Foreground gate around the shared tracker.
 * Time accrues only while the reader is focused and the app is active.
 * The same tracker instance keeps clientEventId stable across an offline retry.
 */
export function createReadingCapture(
  tracker: ReadingTracker,
  sink: (sessions: ReadingSessionInput[]) => void,
) {
  let focused = false;
  let appActive = false;
  let sample: ReadingSample | null = null;

  const publish = () => {
    const finished = tracker.take(false);
    if (finished.length > 0) sink(finished);
  };

  const sync = () => {
    const on = focused && appActive;
    tracker.setForeground(on);
    if (on && sample) tracker.note(sample.bookId, sample.chapterIndex, sample.paragraphIndex);
    publish();
  };

  return {
    setFocused(next: boolean) {
      focused = next;
      sync();
    },
    setAppActive(next: boolean) {
      appActive = next;
      sync();
    },
    note(bookId: string, chapterIndex: number, paragraphIndex?: number) {
      sample = { bookId, chapterIndex };
      if (paragraphIndex !== undefined) sample.paragraphIndex = paragraphIndex;
      tracker.note(bookId, chapterIndex, paragraphIndex);
      publish();
    },
    tick() {
      tracker.tick();
      publish();
    },
  };
}
