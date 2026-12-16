import { TRANSLATION_PROVIDERS } from '@folio/dto';
import { Loader2, Settings2, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { useReaderTranslation } from '../lib/use-reader-translation.js';
import { Button } from './controls.js';
import { LanguageFields, type LanguagePair } from './LanguageFields.js';

const modes = [
  { value: 'original', label: '原文' },
  { value: 'bilingual', label: '双语' },
  { value: 'translated', label: '译文' },
] as const;

export function TranslationMenu({
  reader, close,
}: {
  reader: ReturnType<typeof useReaderTranslation>;
  close: () => void;
}) {
  const { settings, mode, pair, error, retry, busy } = reader;
  const [selection, setDraft] = useState<LanguagePair>();
  const [confirm, setConfirm] = useState(false);
  const draft = selection ?? pair;
  const provider = TRANSLATION_PROVIDERS.find((item) => item.value === settings?.providerId);
  const changed = draft.sourceLanguage !== pair.sourceLanguage || draft.targetLanguage !== pair.targetLanguage;
  const done = (success: boolean) => { if (success) close(); };

  return (
    <div className="reader-popover translation-menu" role="dialog" aria-label="阅读翻译">
      <div className="translation-menu-title">
        <strong>阅读翻译</strong>
        <Button className="reader-btn" onClick={close} aria-label="关闭翻译设置"><X size={16} /></Button>
      </div>
      {reader.settingsError ? (
        <div role="alert">无法获取翻译设置。<Button className="reader-btn" onClick={reader.reload}>重试</Button></div>
      ) : settings === undefined || !reader.ready ? (
        <Loader2 className="spinner" size={16} />
      ) : settings?.apiKeySet ? (
        <>
          <LanguageFields pair={draft} onChange={setDraft} disabled={busy} />
          <div className="reader-typeface" role="group" aria-label="翻译模式">
            {modes.map((choice) => (
              <Button
                key={choice.value}
                disabled={busy}
                aria-pressed={mode === choice.value && !changed}
                onClick={() => void reader.apply(choice.value, draft).then(done)}
              >
                {choice.label}
              </Button>
            ))}
          </div>
          <p className="translation-note">
            本书会记住模式和语言。先翻当前屏，再翻到章末，翻回前文时补译。进入下一章才会继续。
            已有译文自动复用，新内容将发送给 {provider?.label}（{settings.model}），可能产生费用。
          </p>
          {error && <Button className="reader-btn" disabled={busy} onClick={() => { retry(); close(); }}>重试翻译</Button>}
        </>
      ) : (
        <p className="translation-note">配置模型后即可逐段对照阅读，也可以只看译文。</p>
      )}
      {reader.ready && (confirm ? (
        <div className="translation-clear">
          <p className="translation-note">
            将删除本书所有章节、语言和模型的已存译文。清除后切回原文。
            {mode !== 'original' && !changed && '也可按当前设置从这里重译，可能再次计费。'}
          </p>
          <div>
            <Button disabled={busy} className="reader-btn" onClick={() => setConfirm(false)}>取消</Button>
            <Button disabled={busy} className="reader-btn" onClick={() => void reader.clear(false).then(done)}>确认清除</Button>
            {mode !== 'original' && !changed && (
              <Button disabled={busy} className="reader-btn" onClick={() => void reader.clear(true).then(done)}>清除并重译</Button>
            )}
          </div>
        </div>
      ) : (
        <Button className="reader-btn" disabled={busy} onClick={() => setConfirm(true)}><Trash2 size={14} />清除本书译文</Button>
      ))}
      <Link className="translation-config-link" to="/settings?section=translation">
        <Settings2 size={15} />
        {settings?.apiKeySet ? '修改模型设置' : '配置翻译模型'}
      </Link>
    </div>
  );
}
