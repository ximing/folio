import { translateChapterParagraphs } from '@folio/api-client';
import {
  DEFAULT_TRANSLATION_SETTINGS,
  TRANSLATION_PROVIDERS,
  type ChapterDetail,
  type TranslationMode,
  type TranslationSettings,
} from '@folio/dto';
import { Loader2, Settings2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../lib/api.js';
import { Button } from './controls.js';
import { LanguageFields, type LanguagePair } from './LanguageFields.js';

const modes = [
  { value: 'original', label: '原文' },
  { value: 'bilingual', label: '双语' },
  { value: 'translated', label: '译文' },
] as const;

interface Result {
  chapter: ChapterDetail;
  pair: LanguagePair;
  lines: string[];
  error?: string;
  complete?: boolean;
}

export function useReaderTranslation(chapter: ChapterDetail | null, open: boolean) {
  const [mode, setMode] = useState<TranslationMode>('original');
  const [settings, setSettings] = useState<TranslationSettings | null>();
  const [settingsError, setSettingsError] = useState(false);
  const [pair, setPair] = useState<LanguagePair>(DEFAULT_TRANSLATION_SETTINGS);
  const [result, setResult] = useState<Result>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || settings !== undefined || settingsError) return;
    let live = true;
    void api.getTranslationSettings().then((config) => {
      if (!live) return;
      setSettings(config);
      if (config) setPair({ sourceLanguage: config.sourceLanguage, targetLanguage: config.targetLanguage });
    }).catch(() => { if (live) setSettingsError(true); });
    return () => { live = false; };
  }, [open, settings, settingsError]);

  // Changing how translated paragraphs are displayed must not restart a paid request.
  const enabled = mode !== 'original';
  const current = result?.chapter === chapter && result?.pair === pair ? result : undefined;
  const complete = current?.complete;
  useEffect(() => {
    if (!chapter || !enabled || complete) return;
    const controller = new AbortController();
    const { signal } = controller;
    void translateChapterParagraphs(api, chapter, pair, signal, (lines) => {
      if (!signal.aborted) setResult({ chapter, pair, lines });
    }).then((lines) => {
      if (!signal.aborted) setResult({ chapter, pair, lines, complete: true });
    }).catch((err) => {
      if (signal.aborted) return;
      const error = err instanceof ApiError ? err.message : '翻译中断，请检查网络和模型配置。';
      setResult((prev) => ({
        chapter, pair, error,
        lines: prev?.chapter === chapter && prev.pair === pair ? prev.lines : [],
      }));
    });
    return () => controller.abort();
  }, [chapter, pair, enabled, complete, attempt]);

  const retry = () => {
    if (current) setResult({ ...current, error: undefined });
    setAttempt((n) => n + 1);
  };
  return {
    mode, setMode, pair, setPair, settings, settingsError, reload: () => setSettingsError(false),
    retry, lines: enabled ? current?.lines : undefined,
    error: enabled ? current?.error : undefined,
    working: enabled && !!chapter && !complete && !current?.error,
  };
}

export function TranslationMenu({
  reader, close,
}: {
  reader: ReturnType<typeof useReaderTranslation>;
  close: () => void;
}) {
  const { settings, mode, setMode, pair, setPair, error, retry } = reader;
  const [selection, setDraft] = useState<LanguagePair>();
  const draft = selection ?? pair;
  const provider = TRANSLATION_PROVIDERS.find((item) => item.value === settings?.providerId);
  const changed = draft.sourceLanguage !== pair.sourceLanguage || draft.targetLanguage !== pair.targetLanguage;

  return (
    <div className="reader-popover translation-menu" role="dialog" aria-label="阅读翻译">
      <div className="translation-menu-title">
        <strong>阅读翻译</strong>
        <Button className="reader-btn" onClick={close} aria-label="关闭翻译设置"><X size={16} /></Button>
      </div>
      {reader.settingsError ? (
        <div role="alert">无法获取模型配置。<Button className="reader-btn" onClick={reader.reload}>重试</Button></div>
      ) : settings === undefined ? (
        <Loader2 className="spinner" size={16} />
      ) : settings?.apiKeySet ? (
        <>
          <LanguageFields pair={draft} onChange={setDraft} />
          <p className="translation-note">
            选择双语或译文后，正文将按章分批发送给 {provider?.label}（{settings.model}）。翻章后继续翻译，可能产生费用。
          </p>
          <div className="reader-typeface" role="group" aria-label="翻译模式">
            {modes.map((choice) => (
              <Button
                key={choice.value}
                aria-pressed={mode === choice.value && !changed}
                onClick={() => {
                  if (changed) setPair(draft);
                  setMode(choice.value);
                  if (error && !changed) retry();
                  close();
                }}
              >
                {choice.label}
              </Button>
            ))}
          </div>
          {error && <Button className="reader-btn" onClick={() => { retry(); close(); }}>重试翻译</Button>}
        </>
      ) : (
        <p className="translation-note">配置模型后即可逐段对照阅读，也可以只看译文。</p>
      )}
      <Link className="translation-config-link" to="/settings?section=translation">
        <Settings2 size={15} />
        {settings?.apiKeySet ? '修改模型设置' : '配置翻译模型'}
      </Link>
    </div>
  );
}
