import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ApiError, createChapterTranslator, type TranslationProgress } from '@folio/api-client';
import {
  DEFAULT_TRANSLATION_SETTINGS, splitTranslationParagraphs,
  type BookTranslationPreference, type ChapterDetail, type TranslationMode,
} from '@folio/dto';
import { client } from '../../lib/api.js';
import { humanError } from '../../lib/errors.js';
import { useAuth } from '../../services/auth.service.js';
import type { Direction } from '../settings/translation-input.js';
import { readingParagraphs } from './reading-paragraphs.js';
import { createTranslationStorage } from './translation-storage.js';
import type { VisibleWindow } from './visible-window.js';

type Queue = ReturnType<typeof createChapterTranslator>;
type Result = TranslationProgress & { chapter: ChapterDetail; direction: string; error?: string };
const EMPTY: string[] = [];
const offline = (error: unknown) =>
  !(error instanceof ApiError) || error.status === 0 || error.code === 'NETWORK_ERROR';

export function useChapterTranslation(bookId: string, chapter: ChapterDetail | null, loading: boolean) {
  const { user, serverUrl } = useAuth();
  const storage = useMemo(() => user?.id ? createTranslationStorage(serverUrl, user.id, bookId) : null,
    [serverUrl, user?.id, bookId]);
  const [preference, setPreference] = useState<BookTranslationPreference | null>(null);
  const [result, setResult] = useState<Result>();
  const [failure, setFailure] = useState('');
  const [foreground, setForeground] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [reload, setReload] = useState(0);
  const [offlineOnly, setOfflineOnly] = useState(false);
  const version = useRef(0);
  const visible = useRef<{ chapter: ChapterDetail; window: VisibleWindow } | null>(null);
  const active = useRef<{ chapter: ChapterDetail; queue: Queue; controller: AbortController } | null>(null);

  useFocusEffect(useCallback(() => {
    setForeground(AppState.currentState == null || AppState.currentState === 'active');
    const listener = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        active.current?.controller.abort();
        setHydrated(false);
      }
      setForeground(state === 'active');
    });
    return () => {
      listener.remove();
      setHydrated(false);
      setForeground(false);
      active.current?.controller.abort();
    };
  }, []));

  useEffect(() => {
    if (!storage || !foreground) return;
    const seq = ++version.current;
    setFailure('');
    void (async () => {
      const local = await storage.preference();
      if (seq !== version.current) return;
      try {
        const saved = local?.dirty
          ? await client.saveBookTranslationPreference(bookId, local.value)
          : await client.getBookTranslationPreference(bookId);
        if (seq !== version.current) return;
        setOfflineOnly(false);
        setPreference(saved);
        await storage.remember(saved);
      } catch (error) {
        if (seq !== version.current) return;
        setOfflineOnly(true);
        setPreference(offline(error) && local ? local.value : null);
        if (!offline(error)) setFailure(humanError(error));
      } finally {
        if (seq === version.current) setHydrated(true);
      }
    })();
    return () => { version.current++; };
  }, [bookId, storage, foreground, reload]);

  const mode = preference?.mode ?? 'original';
  const sourceLanguage = preference?.sourceLanguage ?? '';
  const targetLanguage = preference?.targetLanguage ?? '';
  const cacheKey = preference?.cacheKey ?? '';
  const direction = useMemo(() => sourceLanguage && targetLanguage ? { sourceLanguage, targetLanguage } : null,
    [sourceLanguage, targetLanguage]);
  const enabled = mode !== 'original' && !!direction;
  const source = useMemo(() => chapter ? splitTranslationParagraphs(chapter.content, chapter.title) : EMPTY, [chapter]);
  const sourceLengths = useMemo(() => source.map(text => text.length), [source]);
  const identity = sourceLanguage + '-' + targetLanguage + ':' + cacheKey;

  const focus = useCallback((window: VisibleWindow) => {
    if (!chapter) return;
    const prior = visible.current;
    visible.current = { chapter, window };
    if (active.current?.chapter !== chapter) return;
    if (prior?.chapter === chapter && prior.window.paragraphIndex === window.paragraphIndex &&
        prior.window.last === window.last) return;
    active.current.queue.focus(window.paragraphIndex, window.last);
  }, [chapter]);

  useEffect(() => {
    if (!hydrated || !enabled || !direction || !chapter || !storage || !foreground || !source.length || loading) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const disk = await storage.chapter(chapter, { ...direction, cacheKey }).catch(() => null);
      const initial = await disk?.load();
      if (signal.aborted) return;
      if (offlineOnly) {
        const lines = initial?.lines ?? [];
        const completed = lines.filter(Boolean).length;
        setResult({ chapter, direction: identity, cacheKey, lines, completed, total: source.length, pending: false,
          error: completed < source.length ? '离线阅读，联网可继续翻译' : undefined });
        return;
      }
      let savedCount = initial?.lines.filter(Boolean).length ?? 0;
      let savedKey = initial?.cacheKey;
      const queue = createChapterTranslator({
        client, chapter, direction, signal, initial,
        onProgress(progress) {
          if (signal.aborted) return;
          setResult({ chapter, direction: identity, ...progress });
          if (progress.completed && (progress.completed !== savedCount || progress.cacheKey !== savedKey)) {
            disk?.save(progress);
            savedCount = progress.completed;
            savedKey = progress.cacheKey;
          }
        },
        onError(error) {
          if (signal.aborted) return;
          setResult(prev => prev?.chapter === chapter && prev.direction === identity
            ? { ...prev, error: offline(error) && prev.completed === prev.total ? undefined : humanError(error, '翻译失败') }
            : prev);
        },
      });
      active.current = { chapter, queue, controller };
      if (visible.current?.chapter === chapter) {
        const { paragraphIndex, last } = visible.current.window;
        queue.focus(paragraphIndex, last);
      }
    })();
    return () => {
      controller.abort();
      active.current = null;
    };
  }, [hydrated, enabled, direction, chapter, storage, foreground, source.length, loading, cacheKey, offlineOnly, identity]);

  async function apply(next: TranslationMode, pair?: Direction) {
    const { sourceLanguage, targetLanguage } = pair ?? direction ?? DEFAULT_TRANSLATION_SETTINGS;
    const input = { sourceLanguage, targetLanguage, mode: next };
    const seq = ++version.current;
    setFailure('');
    const same = sourceLanguage === direction?.sourceLanguage && targetLanguage === direction.targetLanguage;
    if (next === 'original' || !same) {
      active.current?.controller.abort();
      setPreference({ ...input, mode: 'original', cacheKey: same ? cacheKey : '' });
    }
    try {
      const saved = await client.saveBookTranslationPreference(bookId, input);
      if (seq !== version.current) return;
      setPreference(saved);
      setOfflineOnly(false);
      await storage?.remember(saved);
    } catch (error) {
      if (seq !== version.current) return;
      if (offline(error) && (same || next === 'original')) {
        const value = { ...input, cacheKey: same ? cacheKey : '' };
        setOfflineOnly(true);
        setPreference(value);
        await storage?.remember(value, true);
      } else setFailure(humanError(error, '未能保存阅读翻译设置'));
    } finally {
      if (seq === version.current) setHydrated(true);
    }
  }

  async function clear(retranslate: boolean) {
    const seq = ++version.current;
    active.current?.controller.abort();
    setPreference(null);
    setResult(undefined);
    setFailure('');
    try {
      await client.clearBookTranslations(bookId);
      await storage?.clear();
      if (retranslate && enabled && seq === version.current) await apply(mode, direction!);
    } catch (error) {
      if (seq === version.current) {
        setPreference(preference);
        setFailure(humanError(error, '清空译文失败'));
      }
      throw error;
    }
  }

  const current = result?.chapter === chapter && result?.direction === identity && enabled ? result : undefined;
  const paragraphs = useMemo(() => readingParagraphs(source, current?.lines ?? EMPTY, mode),
    [mode, source, current?.lines]);
  return {
    paragraphs, mode, direction, apply, focus, clear, sourceLengths,
    error: failure || current?.error,
    pending: !!current?.pending && !loading && foreground,
    completed: current?.completed ?? 0,
    total: source.length,
    retry() {
      if (failure || offlineOnly) setReload(n => n + 1);
      else active.current?.queue.retry();
    },
  };
}
