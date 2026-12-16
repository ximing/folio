import {
  DEFAULT_TRANSLATION_SETTINGS,
  TRANSLATION_PROVIDERS,
  TRANSLATION_SAMPLES,
  translationSettingsInputSchema,
  type TranslationSettings,
  type TranslationSettingsInput,
} from '@folio/dto';
import { Check, Languages, Loader2, Play, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api.js';
import { useToast } from './Toast.js';
import { Button, Disclosure, Input, Option, Select, TextArea } from './controls.js';
import { LanguageFields } from './LanguageFields.js';

type Draft = Omit<TranslationSettingsInput, 'parameters'> & { parameters: string };

function edit(settings: TranslationSettings | null): Draft {
  const { providerId, model, sourceLanguage, targetLanguage, baseUrl, parameters } =
    settings ?? DEFAULT_TRANSLATION_SETTINGS;
  return {
    providerId, model, sourceLanguage, targetLanguage, baseUrl,
    parameters: Object.keys(parameters).length ? JSON.stringify(parameters, null, 2) : '',
  };
}

export function TranslationSettingsPanel() {
  const { notify } = useToast();
  const [saved, setSaved] = useState<TranslationSettings | null>(null);
  const [draft, setDraft] = useState(() => edit(null));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<'test' | 'save' | 'delete' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sample, setSample] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
    setLoadError('');
    void api.getTranslationSettings().then((settings) => {
      if (!live) return;
      setSaved(settings);
      setDraft(edit(settings));
    }).catch((err) => {
      if (!live) return;
      if (err instanceof ApiError && err.code === 'TRANSLATION_KEY_CHANGED') {
        setError(err.message);
        return;
      }
      setLoadError(err instanceof ApiError ? err.message : '无法读取翻译设置。');
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [reload]);

  if (loading) return <span role="status">正在读取翻译设置…</span>;
  if (loadError) return (
    <div className="alert alert-error" role="alert">
      {loadError}
      <Button className="btn btn-secondary btn-sm" onClick={() => setReload((n) => n + 1)}>重试</Button>
    </div>
  );

  const custom = draft.providerId === 'custom';
  const retainKey = saved?.apiKeySet && saved.providerId === draft.providerId &&
    (!custom || saved.baseUrl === draft.baseUrl?.trim());
  function change(patch: Partial<Draft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    setError('');
    setSample('');
    setConfirmDelete(false);
  }

  async function submit(action: 'save' | 'test' | 'delete') {
    if (busy) return;
    setError('');
    setBusy(action);
    try {
      if (action === 'delete') {
        await api.deleteTranslationSettings();
        setSaved(null);
        setDraft(edit(null));
        setConfirmDelete(false);
        setSample('');
        notify('已删除翻译设置和密钥', 'success');
        return;
      }
      if (custom && !draft.baseUrl?.trim().startsWith('https://')) return setError('请填写有效的 HTTPS 接口地址。');
      if (!draft.model.trim()) return setError('请输入模型 ID。');
      if (!retainKey && !draft.apiKey?.trim()) return setError('请为当前服务商和接口地址填写 API Key。');
      let parameters: unknown;
      try {
        parameters = JSON.parse(draft.parameters.trim() || '{}');
      } catch {
        return setError('模型参数需填写有效的 JSON 对象。');
      }
      const input = translationSettingsInputSchema.safeParse({
        ...draft,
        parameters,
        model: draft.model.trim(),
        apiKey: draft.apiKey?.trim() || undefined,
        baseUrl: custom ? draft.baseUrl?.trim() : undefined,
      });
      if (!input.success) {
        const issue = input.error.issues[0];
        if (issue?.path[0] === 'baseUrl') return setError('请填写有效的 HTTPS 接口地址。');
        if (issue?.path[0] === 'parameters') return setError('请检查高级参数的名称和取值。');
        return setError('请检查模型和接口配置。');
      }
      if (action === 'test') {
        setSample('');
        const result = await api.testTranslationSettings(input.data);
        setSample(result.translation);
        return;
      }
      const settings = await api.saveTranslationSettings(input.data);
      setSaved(settings);
      setDraft(edit(settings));
      setConfirmDelete(false);
      notify('已保存翻译设置', 'success');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '请求未完成，请稍后再试。');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card translation-settings">
      <div className="card-body">
        <h2 className="section-title"><Languages size={18} /> 阅读翻译</h2>
        <p className="translation-note">在阅读器里选择「双语」或「译文」，按段翻译当前章节。配置随账号在网页和 App 间同步。</p>
        <form onSubmit={(event: FormEvent) => { event.preventDefault(); void submit('save'); }}>
          <fieldset disabled={!!busy}>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="model-provider" className="field-label">模型服务商</label>
                <Select id="model-provider" value={draft.providerId} onValueChange={(value) => {
                  const provider = TRANSLATION_PROVIDERS.find((item) => item.value === value);
                  if (!provider) return;
                  const next = edit(saved?.providerId === value ? saved : null);
                  change({ ...next, providerId: provider.value, apiKey: '', sourceLanguage: draft.sourceLanguage, targetLanguage: draft.targetLanguage });
                }}>
                  {TRANSLATION_PROVIDERS.map(({ value, label }) => (
                    <Option key={value} value={value}>{label}</Option>
                  ))}
                </Select>
              </div>
              <div className="field">
                <label htmlFor="model-id" className="field-label">模型 ID</label>
                <Input id="model-id" value={draft.model} spellCheck={false}
                  autoComplete="off" placeholder="填写服务商提供的模型名称"
                  onChange={(event) => change({ model: event.target.value })} />
              </div>
            </div>
            {custom && (
              <div className="field">
                <label htmlFor="model-base" className="field-label">接口地址 · API Base</label>
                <Input id="model-base" value={draft.baseUrl ?? ''} spellCheck={false}
                  autoComplete="off" placeholder="https://api.example.com/v1"
                  onChange={(event) => change({ baseUrl: event.target.value, apiKey: '' })} />
              </div>
            )}
            <div className="field">
              <label htmlFor="model-key" className="field-label">API Key</label>
              <Input key={draft.providerId} id="model-key" type="password" autoComplete="new-password"
                placeholder={retainKey ? '密钥已保存，留空保留原密钥' : '填写你的模型服务商密钥'}
                value={draft.apiKey ?? ''} onChange={(event) => change({ apiKey: event.target.value })} />
            </div>
            <LanguageFields pair={draft} onChange={change} disabled={!!busy} />
            <Disclosure summary="高级参数 · JSON">
              <TextArea aria-label="模型参数 JSON" rows={4} value={draft.parameters}
                spellCheck={false} placeholder={'{ "temperature": 0.3, "max_tokens": 4096 }'}
                onChange={(event) => change({ parameters: event.target.value })} />
              <span className="field-hint">可选，留空使用模型默认值。请勿在这里填入密钥。</span>
            </Disclosure>
            <div className="translation-sample">
              <div>
                <span>{TRANSLATION_SAMPLES[draft.sourceLanguage]}</span>
                {sample && <p role="status">{sample}</p>}
              </div>
              <Button className="btn btn-secondary" onClick={() => void submit('test')}>
                {busy === 'test' ? <Loader2 className="spinner" size={15} /> : <Play size={15} />}
                试译
              </Button>
            </div>
            <div className="field-hint">试译只发送上面的例句。开启翻译后，正文会分批发送给所选服务商，可能产生费用。</div>
            {error && <div className="alert alert-error" role="alert">{error}</div>}
            <div className="translation-form-actions">
              <Button type="submit" className="btn btn-primary">
                {busy === 'save' ? <Loader2 className="spinner" size={16} /> : <Check size={16} />}
                保存设置
              </Button>
              {saved && !confirmDelete && (
                <Button className="btn btn-ghost" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={14} />删除配置
                </Button>
              )}
              {confirmDelete && (
                <>
                  <span>删除此账号的模型配置和密钥？</span>
                  <Button className="btn btn-secondary" onClick={() => setConfirmDelete(false)}>取消</Button>
                  <Button className="btn btn-danger" onClick={() => void submit('delete')}>确认删除</Button>
                </>
              )}
            </div>
          </fieldset>
        </form>
      </div>
    </section>
  );
}
