import { useEffect, useRef } from 'react';
import { api } from './api.js';
import {
  enqueueReadingSessions,
  rememberBookTitle,
  syncReadingQueueOnce,
} from './reading-log.js';
import { browserTimeZone, ReadingTracker } from './reading-tracker.js';

function publish(userId: string, tracker: ReadingTracker, closeOpen: boolean): void {
  const slices = tracker.take(closeOpen);
  if (slices.length === 0) return;
  enqueueReadingSessions(userId, slices);
  void syncReadingQueueOnce(userId, (sessions) => api.submitReadingSessions({ sessions }));
}

/**
 * Foreground reading time for the signed-in reader.
 * Idle, a hidden tab and a clock jump are closed by the shared tracker.
 * Finished slices keep their clientEventId until the server accepts or rejects them.
 */
export function useReadingActivity(userId: string | null) {
  const trackerRef = useRef<ReadingTracker | null>(null);
  const noteRef = useRef<(bookId: string, chapterIndex: number, paragraphIndex?: number, title?: string) => void>(() => {});

  useEffect(() => {
    if (!userId) {
      trackerRef.current = null;
      noteRef.current = () => {};
      return;
    }
    const uid = userId;
    const tracker = new ReadingTracker({
      now: () => Date.now(),
      timeZone: browserTimeZone,
      newId: () => crypto.randomUUID(),
    });
    trackerRef.current = tracker;
    tracker.setForeground(document.visibilityState !== 'hidden');
    noteRef.current = (bookId, chapterIndex, paragraphIndex, title) => {
      if (title) rememberBookTitle(uid, bookId, title);
      tracker.note(bookId, chapterIndex, paragraphIndex);
      publish(uid, tracker, false);
    };
    const onVisibility = () => {
      const visible = document.visibilityState !== 'hidden';
      tracker.setForeground(visible);
      if (!visible) publish(uid, tracker, false);
    };
    const onHide = () => {
      tracker.setForeground(false);
      publish(uid, tracker, true);
    };
    const timer = window.setInterval(() => {
      tracker.tick();
      publish(uid, tracker, false);
    }, 15_000);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onHide);
    void syncReadingQueueOnce(uid, (sessions) => api.submitReadingSessions({ sessions }));
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onHide);
      tracker.setForeground(false);
      publish(uid, tracker, true);
      if (trackerRef.current === tracker) trackerRef.current = null;
    };
  }, [userId]);

  return noteRef;
}
