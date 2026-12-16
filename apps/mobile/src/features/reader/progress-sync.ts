import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReadingProgress, UpdateReadingProgressInput } from '@folio/dto';
import { client } from '../../lib/api.js';

export const LOCAL_PROGRESS_KEY_PREFIX = 'folio.reader.progress.v1.';
export const DEFAULT_PROGRESS_DEBOUNCE_MS = 900;

export interface LocalProgressRecord {
  chapterIndex: number;
  scrollRatio: number;
  paragraphIndex?: number;
  paragraphOffset?: number;
  updatedAt: string;
  dirty: boolean;
}

export interface ResolvedInitialProgress {
  chapterIndex: number;
  scrollRatio: number;
  paragraphIndex?: number;
  paragraphOffset?: number;
  source: 'remote' | 'local' | 'default';
  shouldSyncToRemote: boolean;
}

export interface ProgressStorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface ProgressSyncDeps {
  storage?: ProgressStorageAdapter;
  pushRemote?: (bookId: string, input: UpdateReadingProgressInput) => Promise<ReadingProgress>;
  debounceMs?: number;
  now?: () => number;
}

export interface ProgressSyncManager {
  loadLocalProgress(bookId: string): Promise<LocalProgressRecord | null>;
  saveLocalProgress(bookId: string, record: LocalProgressRecord): Promise<void>;
  recordProgress(
    bookId: string,
    input: UpdateReadingProgressInput,
    options?: { immediate?: boolean },
  ): Promise<LocalProgressRecord>;
  flushPendingProgress(bookId: string): Promise<boolean>;
  cancel(bookId?: string): void;
}

function storageKey(bookId: string): string {
  return `${LOCAL_PROGRESS_KEY_PREFIX}${bookId}`;
}

function clampChapterIndex(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function clampScrollRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function extractAnchor(value: { paragraphIndex?: number; paragraphOffset?: number }) {
  const { paragraphIndex, paragraphOffset = 0 } = value;
  if (paragraphIndex === undefined || !Number.isInteger(paragraphIndex) ||
      paragraphIndex < 0 || !Number.isInteger(paragraphOffset) || paragraphOffset < 0) return {};
  return { paragraphIndex, paragraphOffset };
}

function parseTimestamp(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  return Date.parse(iso);
}

function isLocalProgressRecord(value: unknown): value is LocalProgressRecord {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.chapterIndex === 'number' &&
    Number.isFinite(r.chapterIndex) &&
    typeof r.scrollRatio === 'number' &&
    Number.isFinite(r.scrollRatio) &&
    typeof r.updatedAt === 'string' &&
    typeof r.dirty === 'boolean'
  );
}

export function resolveInitialProgress(
  remoteProgress: ReadingProgress | null | undefined,
  localRecord: LocalProgressRecord | null | undefined,
): ResolvedInitialProgress {
  if (!remoteProgress && !localRecord) {
    return {
      chapterIndex: 0,
      scrollRatio: 0,
      source: 'default',
      shouldSyncToRemote: false,
    };
  }

  if (remoteProgress && !localRecord) {
    return {
      chapterIndex: clampChapterIndex(remoteProgress.chapterIndex),
      scrollRatio: clampScrollRatio(remoteProgress.scrollRatio),
      ...extractAnchor(remoteProgress),
      source: 'remote',
      shouldSyncToRemote: false,
    };
  }

  if (!remoteProgress && localRecord) {
    return {
      chapterIndex: clampChapterIndex(localRecord.chapterIndex),
      scrollRatio: clampScrollRatio(localRecord.scrollRatio),
      ...extractAnchor(localRecord),
      source: 'local',
      shouldSyncToRemote: localRecord.dirty,
    };
  }

  const remote = remoteProgress!;
  const local = localRecord!;
  const remoteTs = parseTimestamp(remote.updatedAt);
  const localTs = parseTimestamp(local.updatedAt);

  const localIsNewer =
    (Number.isFinite(localTs) && !Number.isFinite(remoteTs)) ||
    (Number.isFinite(localTs) && Number.isFinite(remoteTs) && localTs > remoteTs);

  if (localIsNewer) {
    return {
      chapterIndex: clampChapterIndex(local.chapterIndex),
      scrollRatio: clampScrollRatio(local.scrollRatio),
      ...extractAnchor(local),
      source: 'local',
      shouldSyncToRemote: local.dirty,
    };
  }

  return {
    chapterIndex: clampChapterIndex(remote.chapterIndex),
    scrollRatio: clampScrollRatio(remote.scrollRatio),
    ...extractAnchor(remote),
    source: 'remote',
    shouldSyncToRemote: false,
  };
}

export function createProgressSync(deps: ProgressSyncDeps = {}): ProgressSyncManager {
  const storage: ProgressStorageAdapter = deps.storage ?? AsyncStorage;
  const pushRemote =
    deps.pushRemote ?? ((bookId, input) => client.updateReadingProgress(bookId, input));
  const debounceMs = Math.max(0, deps.debounceMs ?? DEFAULT_PROGRESS_DEBOUNCE_MS);
  const now = deps.now ?? Date.now;

  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const latestRecords = new Map<string, LocalProgressRecord>();
  const versions = new Map<string, number>();

  const bumpVersion = (bookId: string): number => {
    const next = (versions.get(bookId) ?? 0) + 1;
    versions.set(bookId, next);
    return next;
  };

  const clearTimer = (bookId: string) => {
    const handle = timers.get(bookId);
    if (handle !== undefined) {
      clearTimeout(handle);
      timers.delete(bookId);
    }
  };

  const loadLocalProgress = async (bookId: string): Promise<LocalProgressRecord | null> => {
    const inMem = latestRecords.get(bookId);
    if (inMem) return { ...inMem };
    try {
      const raw = await storage.getItem(storageKey(bookId));
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!isLocalProgressRecord(parsed)) return null;
      const normalized: LocalProgressRecord = {
        chapterIndex: clampChapterIndex(parsed.chapterIndex),
        scrollRatio: clampScrollRatio(parsed.scrollRatio),
        ...extractAnchor(parsed),
        updatedAt: parsed.updatedAt,
        dirty: parsed.dirty,
      };
      latestRecords.set(bookId, normalized);
      return { ...normalized };
    } catch {
      return null;
    }
  };

  const saveLocalProgress = async (bookId: string, record: LocalProgressRecord): Promise<void> => {
    const normalized: LocalProgressRecord = {
      chapterIndex: clampChapterIndex(record.chapterIndex),
      scrollRatio: clampScrollRatio(record.scrollRatio),
      ...extractAnchor(record),
      updatedAt: record.updatedAt,
      dirty: record.dirty,
    };
    latestRecords.set(bookId, normalized);
    try {
      await storage.setItem(storageKey(bookId), JSON.stringify(normalized));
    } catch {
      // Ignore storage failure so reading flow is never interrupted.
    }
  };

  const flushPendingProgress = async (bookId: string): Promise<boolean> => {
    clearTimer(bookId);
    const current = await loadLocalProgress(bookId);
    if (!current || !current.dirty) {
      return true;
    }

    const expectedVersion = versions.get(bookId) ?? 0;
    try {
      await pushRemote(bookId, {
        chapterIndex: current.chapterIndex,
        scrollRatio: current.scrollRatio,
        ...extractAnchor(current),
      });
      // Only clear dirty flag if no newer local write occurred while the request was in flight.
      if ((versions.get(bookId) ?? 0) === expectedVersion) {
        await saveLocalProgress(bookId, {
          ...current,
          dirty: false,
        });
      }
      return true;
    } catch {
      return false;
    }
  };

  const recordProgress = async (
    bookId: string,
    input: UpdateReadingProgressInput,
    options?: { immediate?: boolean },
  ): Promise<LocalProgressRecord> => {
    const record: LocalProgressRecord = {
      chapterIndex: clampChapterIndex(input.chapterIndex),
      scrollRatio: clampScrollRatio(input.scrollRatio),
      ...extractAnchor(input),
      updatedAt: new Date(now()).toISOString(),
      dirty: true,
    };
    bumpVersion(bookId);
    await saveLocalProgress(bookId, record);

    clearTimer(bookId);
    if (options?.immediate) {
      await flushPendingProgress(bookId);
    } else {
      const handle = setTimeout(() => {
        timers.delete(bookId);
        void flushPendingProgress(bookId);
      }, debounceMs);
      timers.set(bookId, handle);
    }

    return latestRecords.get(bookId) ?? record;
  };

  const cancel = (bookId?: string): void => {
    if (bookId !== undefined) {
      clearTimer(bookId);
      return;
    }
    for (const id of [...timers.keys()]) {
      clearTimer(id);
    }
  };

  return {
    loadLocalProgress,
    saveLocalProgress,
    recordProgress,
    flushPendingProgress,
    cancel,
  };
}

export const progressSync = createProgressSync();

export function loadLocalProgress(bookId: string): Promise<LocalProgressRecord | null> {
  return progressSync.loadLocalProgress(bookId);
}

export function recordReadingProgress(
  bookId: string,
  input: UpdateReadingProgressInput,
  options?: { immediate?: boolean },
): Promise<LocalProgressRecord> {
  return progressSync.recordProgress(bookId, input, options);
}

export function flushPendingProgress(bookId: string): Promise<boolean> {
  return progressSync.flushPendingProgress(bookId);
}
