import { createChapterTranslator, type TranslationProgress } from '@folio/api-client';
import {
  DEFAULT_TRANSLATION_SETTINGS, type BookTranslationPreferenceInput,
  type ChapterDetail, type TranslationMode, type TranslationSettings,
} from '@folio/dto';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { api, ApiError } from './api.js';
import type { LanguagePair } from '../components/LanguageFields.js';
import { visibleParagraphs } from './reader-viewport.js';
import { useToast } from '../components/Toast.js';

type Result = {
  chapter: ChapterDetail;
  sourceLanguage: string;
  targetLanguage: string;
  progress?: TranslationProgress;
  error?: string;
};

export function useReaderTranslation(
  bookId: string | undefined, chapter: ChapterDetail | null, open: boolean,
  article: RefObject<HTMLElement | null>,
) {
  const { notify } = useToast();
  const [preference, setPreference] = useState<BookTranslationPreferenceInput | null>();
  const [settings, setSettings] = useState<TranslationSettings | null>();
  const [visible, setVisible] = useState(() => !document.hidden);
  const [synced, setSynced] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [settingsError, setSettingsError] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const active = useRef<ReturnType<typeof createChapterTranslator> | null>(null);
  const [paused, setPaused] = useState(false);
  const mode = preference?.mode ?? 'original';
  const { sourceLanguage, targetLanguage } = preference ?? settings ?? DEFAULT_TRANSLATION_SETTINGS;
  const enabled = mode !== 'original' && !paused && visible && synced;

  // A background tab cannot spend tokens. On return another device may have
  // changed the book mode, cleared translations, or completed the chapter.
  useEffect(() => {
    function hide() {
      setVisible(false);
      setSynced(false);
      setSettings(undefined);
    }
    function restore() {
      if (document.hidden) hide();
      else setVisible(true);
    }
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', restore);
    return () => {
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', restore);
    };
  }, []);

  useEffect(() => {
    if (!bookId || !visible || synced || busy) return;
    let live = true;
    void api.getBookTranslationPreference(bookId).then(value => {
      if (!live) return;
      setPreference(value);
      setSynced(true);
      setLoadError(false);
    }).catch(() => { if (live) setLoadError(true); });
    return () => { live = false; };
  }, [bookId, visible, synced, busy, reload]);

  useEffect(() => {
    if (!open || settings !== undefined || !visible) return;
    let live = true;
    void api.getTranslationSettings().then(value => {
      if (live) { setSettings(value); setSettingsError(false); }
    }).catch(() => { if (live) setSettingsError(true); });
    return () => { live = false; };
  }, [open, settings, visible, reload]);

  useEffect(() => {
    if (!chapter || !enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const context = { chapter, sourceLanguage, targetLanguage };
    let latest: TranslationProgress | undefined;
    let deferred = false;
    let settle: number | undefined;
    let frame: number | undefined;
    const translator = createChapterTranslator({
      client: api, chapter, direction: { sourceLanguage, targetLanguage }, signal,
      onProgress(progress) {
        if (signal.aborted || !progress.cacheKey) return;
        latest = progress;
        if (settle === undefined) setResult({ ...context, progress });
        else deferred = true;
      },
      onError(error) {
        if (signal.aborted) return;
        clearTimeout(settle);
        deferred = false;
        settle = undefined;
        const message = error instanceof ApiError ? error.message : '翻译中断，请检查网络和模型配置。';
        setResult({ ...context, progress: latest, error: message });
      },
    });
    active.current = translator;

    let lastStart = -1;
    let lastEnd = -1;
    function focus() {
      frame = undefined;
      const body = article.current?.querySelector('.reading-paragraphs');
      const range = body && visibleParagraphs(body);
      if (!range || signal.aborted || document.hidden || (range.first === lastStart && range.last === lastEnd)) return;
      lastStart = range.first;
      lastEnd = range.last;
      translator.focus(range.first, range.last);
    }
    function schedule() {
      if (frame === undefined) frame = requestAnimationFrame(focus);
      // Let the reader finish a wheel or trackpad gesture before inserting new text.
      clearTimeout(settle);
      settle = window.setTimeout(() => {
        settle = undefined;
        if (!signal.aborted && latest && deferred) setResult({ ...context, progress: latest });
        deferred = false;
      }, 140);
    }

    // Wait until chapter progress / search results have positioned the reader.
    frame = requestAnimationFrame(focus);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      active.current = null;
      controller.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(settle);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [article, chapter, enabled, sourceLanguage, targetLanguage]);

  const current = result?.chapter === chapter && result?.sourceLanguage === sourceLanguage &&
    result.targetLanguage === targetLanguage ? result : undefined;
  const retry = () => {
    setResult(current && { ...current, error: undefined });
    active.current?.retry();
  };

  async function apply(next: TranslationMode, pair: LanguagePair) {
    if (!bookId || busy) return false;
    const changed = pair.sourceLanguage !== sourceLanguage || pair.targetLanguage !== targetLanguage;
    if (mode === next && !changed) {
      if (current?.error) retry();
      return true;
    }
    if (changed || next === 'original') setPaused(true);
    setBusy(true);
    try {
      const saved = await api.saveBookTranslationPreference(bookId, { ...pair, mode: next });
      setPreference(saved);
      if (next === 'original' || changed) setResult(undefined);
      return true;
    } catch {
      notify('无法保存本书的翻译偏好，请重试。', 'error');
      return false;
    } finally {
      setBusy(false);
      setPaused(false);
    }
  }

  async function clear(restart: boolean) {
    if (!bookId || busy) return false;
    setPaused(true);
    setBusy(true);
    try {
      await api.clearBookTranslations(bookId);
      setPreference({ mode: 'original', sourceLanguage, targetLanguage });
      setResult(undefined);
      if (restart && mode !== 'original') {
        try {
          setPreference(await api.saveBookTranslationPreference(bookId, { mode, sourceLanguage, targetLanguage }));
        } catch {
          notify('已清除译文，请重新开启翻译。', 'error');
          return false;
        }
      }
      notify(restart ? '已清除译文，正在从当前位置重译。' : '已清除本书译文，已切到原文。', 'success');
      return true;
    } catch {
      notify('清除译文失败，请稍后重试。', 'error');
      return false;
    } finally {
      setBusy(false);
      setPaused(false);
    }
  }

  return {
    mode, apply, clear, busy, pair: { sourceLanguage, targetLanguage }, settings,
    ready: synced, settingsError: settingsError || loadError,
    reload: () => { setLoadError(false); setSettingsError(false); setReload(n => n + 1); },
    retry, lines: mode !== 'original' ? current?.progress?.lines : undefined,
    error: mode !== 'original' ? current?.error : undefined,
    working: enabled && !!chapter && !current?.error && (current?.progress?.pending ?? true),
  };
}
