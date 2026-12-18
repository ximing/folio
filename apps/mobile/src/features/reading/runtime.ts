import AsyncStorage from '@react-native-async-storage/async-storage';
import { browserTimeZone, ReadingTracker } from '@folio/api-client';
import type { ReadingSessionInput } from '@folio/dto';
import { client } from '../../lib/api.js';
import { createReadingCapture } from './capture.js';
import { createReadingPanels } from './panels.js';
import { createEventId, createReadingQueue } from './queue.js';

const queue = createReadingQueue(AsyncStorage, (batch) => client.submitReadingSessions(batch));
const panels = createReadingPanels(AsyncStorage, {
  summary: (timeZone) => client.getReadingSummary(timeZone),
  calendar: (year, month, timeZone) => client.getReadingCalendar(year, month, timeZone),
  day: (date, timeZone) => client.getReadingDay(date, timeZone),
  year: (year, timeZone) => client.getReadingYear(year, timeZone),
});

const captures = new Map<string, ReturnType<typeof createReadingCapture>>();

function captureFor(userId: string) {
  let capture = captures.get(userId);
  if (!capture) {
    const tracker = new ReadingTracker({
      now: () => Date.now(),
      timeZone: () => browserTimeZone(),
      newId: () => createEventId(),
    });
    capture = createReadingCapture(tracker, (sessions) => {
      void acceptSessions(userId, sessions);
    });
    captures.set(userId, capture);
  }
  return capture;
}

export function acceptSessions(userId: string, sessions: ReadingSessionInput[]): Promise<void> {
  return queue.enqueue(userId, sessions).then(() => queue.flush(userId)).then(() => undefined, () => undefined);
}

export function readingCapture(userId: string) {
  return captureFor(userId);
}

export function readingQueue() {
  return queue;
}

export function readingPanels() {
  return panels;
}

export function deviceTimeZone(): string {
  return browserTimeZone();
}
