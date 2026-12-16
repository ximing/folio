import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ApiError } from '@folio/api-client';
import { ArrowRight } from 'lucide-react-native';
import {
  DEFAULT_TRANSLATION_SETTINGS, TRANSLATION_LANGUAGES, TRANSLATION_PROVIDERS, TRANSLATION_SAMPLES,
  type TranslationMode, type TranslationSettings,
} from '@folio/dto';
import { BottomSheet } from '../../components/BottomSheet.js';
import { Button } from '../../components/Button.js';
import { Chip } from '../../components/Chip.js';
import { Field } from '../../components/Field.js';
import { Segments } from '../../components/Segments.js';
import { Spinner } from '../../components/Spinner.js';
import { toast } from '../../components/toast.js';
import { client } from '../../lib/api.js';
import { humanError } from '../../lib/errors.js';
import { useTheme } from '../../theme/use-theme.js';
import { canKeepKey, modelInput, type Direction, type ModelDraft } from './translation-input.js';

interface ReaderTranslation {
  mode: TranslationMode;
  error?: string;
  completed: number;
  total: number;
  clear: (retranslate: boolean) => Promise<void>;
  direction: Direction | null;
  apply: (mode: TranslationMode, direction?: Direction) => void;
}

const modes = [
  { value: 'original', label: '原文' },
  { value: 'bilingual', label: '双语对照' },
  { value: 'translated', label: '仅译文' },
] as const;

const languageName = (value: string) => TRANSLATION_LANGUAGES.find(item => item.value === value)?.label;

function LanguagePair({ value, onChange }: { value: Direction; onChange: (pair: Direction) => void }) {
  const t = useTheme();
  const [selecting, setSelecting] = useState<keyof Direction | null>(null);
  const { sourceLanguage, targetLanguage } = value;
  return (
    <View style={styles.group}>
      <View style={styles.row}>
        <Button size="sm" style={styles.flex} variant={selecting === 'sourceLanguage' ? 'primary' : 'secondary'}
          onPress={() => setSelecting(selecting === 'sourceLanguage' ? null : 'sourceLanguage')}>
          {`原文 · ${languageName(sourceLanguage)}`}
        </Button>
        <ArrowRight size={15} color={t.fgSecondary} />
        <Button size="sm" style={styles.flex} variant={selecting === 'targetLanguage' ? 'primary' : 'secondary'}
          onPress={() => setSelecting(selecting === 'targetLanguage' ? null : 'targetLanguage')}>
          {`译文 · ${languageName(targetLanguage)}`}
        </Button>
      </View>
      {selecting && (
        <View style={styles.chips}>
          {TRANSLATION_LANGUAGES.map(item => (
            <Chip key={item.value} selected={value[selecting] === item.value} label={item.label}
              onPress={() => {
                const lang = item.value;
                onChange(selecting === 'sourceLanguage'
                  ? { sourceLanguage: lang, targetLanguage: lang === targetLanguage ? sourceLanguage : targetLanguage }
                  : { sourceLanguage: lang === sourceLanguage ? targetLanguage : sourceLanguage, targetLanguage: lang });
                setSelecting(null);
              }} />
          ))}
        </View>
      )}
    </View>
  );
}

export function TranslationSheet({ reader, onClose }: {
  reader?: ReaderTranslation;
  onClose: () => void;
}) {
  const t = useTheme();
  const [saved, setSaved] = useState<TranslationSettings | null>();
  const [error, setError] = useState('');
  const [canReset, setCanReset] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirm, setConfirm] = useState<'clear' | 'retranslate' | null>(null);
  const [clearing, setClearing] = useState(false);
  const [editing, setEditing] = useState(!reader);
  const [mode, setMode] = useState<TranslationMode>(reader?.mode ?? 'original');
  const [initialDirection] = useState(reader?.direction);
  const [pair, setPair] = useState<Direction>(initialDirection ?? DEFAULT_TRANSLATION_SETTINGS);

  useEffect(() => {
    let open = true;
    setError('');
    void client.getTranslationSettings().then(settings => {
      if (!open) return;
      setSaved(settings);
      if (settings && !initialDirection) setPair(settings);
    }).catch(err => {
      if (!open) return;
      setError(humanError(err));
      setCanReset(err instanceof ApiError && err.code === 'TRANSLATION_KEY_CHANGED');
    });
    return () => { open = false; };
  }, [attempt, initialDirection]);

  function showOriginal() {
    reader?.apply('original');
    onClose();
  }

  return (
    <BottomSheet visible title={editing ? '翻译模型' : '段落翻译'} onClose={onClose}>
      {confirm && reader ? (
        <View style={styles.stack}>
          <Text style={{ color: t.fgPrimary }}>
            清空本书所有语言的译文？当前账号的云端和本机译文都将删除，无法撤销。
            {confirm === 'retranslate' ? '随后会按原来的翻译方向从当前屏开始重新翻译，可能产生费用。' : '清空后将切回原文。'}
          </Text>
          {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
          <View style={styles.row}>
            <Button style={styles.flex} disabled={clearing} variant="secondary"
              onPress={() => setConfirm(null)}>取消</Button>
            <Button style={styles.flex} disabled={clearing} loading={clearing} variant="danger"
              onPress={() => {
                setClearing(true);
                setError('');
                void reader.clear(confirm === 'retranslate').then(() => {
                  toast('本书译文已清空');
                  onClose();
                }).catch(err => {
                  setClearing(false);
                  setError(humanError(err, '清空译文失败'));
                });
              }}>{confirm === 'retranslate' ? '清空并重新翻译' : '确认清空'}</Button>
          </View>
        </View>
      ) : saved === undefined ? (
        <View style={styles.stack}>
          {error ? (
            <>
              <Text style={{ color: t.danger }}>{error}</Text>
              {canReset && <Button onPress={() => {
                setSaved(null);
                setEditing(true);
              }}>重新设置模型与密钥</Button>}
              {reader?.direction && !canReset && (
                <Segments<TranslationMode> label="显示已缓存译文" value={mode} options={modes}
                  onChange={next => {
                    reader.apply(next);
                    onClose();
                  }} />
              )}
              <Button variant="secondary" onPress={() => setAttempt(n => n + 1)}>重新加载</Button>
            </>
          ) : <Spinner color={t.accent} />}
          {reader && <Button onPress={showOriginal}>只看原文</Button>}
        </View>
      ) : editing || !reader ? (
        <ModelForm saved={saved} onSave={settings => {
          if (!reader) {
            onClose();
            toast('翻译模型已保存');
            return;
          }
          if (reader.mode !== 'original') reader.apply(reader.mode, reader.direction ?? settings);
          setSaved(settings);
          setPair(reader.direction ?? settings);
          setEditing(false);
          if (mode === 'original') setMode('bilingual');
        }} onDelete={() => {
          showOriginal();
          toast('翻译模型已删除');
        }} />
      ) : (
        <View style={styles.stack}>
          {!!reader.error && <Text style={{ color: t.danger }}>{reader.error}</Text>}
          <Segments<TranslationMode> label="显示方式" value={mode} options={modes} onChange={setMode} />
          {mode !== 'original' && saved && <LanguagePair value={pair} onChange={setPair} />}
          <View style={styles.row}>
            <Text style={[styles.flex, { color: t.fgSecondary }]} numberOfLines={2}>
              {saved ? saved.model : '请先为当前账号设置翻译模型'}
            </Text>
            <Button size="sm" variant="secondary" onPress={() => {
              setEditing(true);
            }}>{saved ? '编辑模型' : '设置模型'}</Button>
          </View>
          <Text style={[styles.hint, { color: t.fgSecondary }]}>
            本书会记住语言和显示方式。优先翻译当前屏，翻到本章末尾就停。打开下一章后才继续。只把缺少译文的段落发送给模型服务商，可能产生费用。切回原文或离开阅读即可停止。
          </Text>
          {reader.mode !== 'original' && <Text style={[styles.hint, { color: t.fgSecondary }]}>
            本章已译 {reader.completed}/{reader.total} 段
          </Text>}
          <View style={styles.row}>
            <Button style={styles.flex} variant="secondary" size="sm"
              onPress={() => setConfirm('clear')}>清空本书译文</Button>
            {reader.mode !== 'original' && saved && <Button style={styles.flex} variant="secondary" size="sm"
              onPress={() => setConfirm('retranslate')}>重新翻译本书</Button>}
          </View>
          <Button disabled={mode !== 'original' && !saved} onPress={() => {
            reader.apply(mode, pair);
            onClose();
          }}>{mode === 'original' ? '只看原文' : '启用翻译'}</Button>
        </View>
      )}
    </BottomSheet>
  );
}

function ModelForm({ saved, onSave, onDelete }: {
  saved: TranslationSettings | null;
  onSave: (settings: TranslationSettings) => void;
  onDelete: () => void;
}) {
  const t = useTheme();
  const [draft, setDraft] = useState<ModelDraft>(() => {
    const model = saved ?? DEFAULT_TRANSLATION_SETTINGS;
    return {
      providerId: model.providerId, model: model.model, baseUrl: model.baseUrl,
      sourceLanguage: model.sourceLanguage, targetLanguage: model.targetLanguage,
      apiKey: '', parameters: JSON.stringify(model.parameters, null, 2),
    };
  });
  const [advanced, setAdvanced] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<'test' | 'save' | 'delete' | null>(null);
  const [error, setError] = useState('');
  const [sample, setSample] = useState('');
  const label = [styles.label, { color: t.fgPrimary }];
  const hint = [styles.hint, { color: t.fgSecondary }];
  const field = [styles.field, { borderColor: t.borderStrong }];
  const fieldProps = { style: field, autoCapitalize: 'none' as const, autoCorrect: false, editable: !busy };

  function change(update: Partial<ModelDraft>) {
    setDraft(current => ({ ...current, ...update }));
    setSample('');
    setError('');
    setConfirmDelete(false);
  }

  async function submit(action: NonNullable<typeof busy>) {
    setBusy(action);
    setError('');
    setSample('');
    try {
      if (action === 'delete') {
        await client.deleteTranslationSettings();
        onDelete();
      } else {
        const input = modelInput(saved, draft);
        if (action === 'test') setSample((await client.testTranslationSettings(input)).translation);
        else onSave(await client.saveTranslationSettings(input));
      }
    } catch (err) {
      setError(humanError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={styles.stack}>
      <Text style={hint}>配置随账号同步。密钥加密保存在服务器，保存后无法查看。试译会向服务商发送一条例句，可能产生费用。</Text>
      <View style={styles.stack} pointerEvents={busy ? 'none' : 'auto'}>
        <View style={styles.group}>
          <Text style={label}>模型服务商</Text>
          <View style={styles.chips}>
            {TRANSLATION_PROVIDERS.map(item => (
              <Chip key={item.value} selected={item.value === draft.providerId} label={item.label}
                onPress={() => {
                  if (item.value !== draft.providerId) {
                    change({ providerId: item.value, apiKey: '', model: '', baseUrl: '' });
                  }
                }} />
            ))}
          </View>
        </View>
        {draft.providerId === 'custom' && (
          <Field {...fieldProps} value={draft.baseUrl ?? ''} placeholder="公网 HTTPS 接口地址，例如 https://…/v1"
            keyboardType="url" onChangeText={baseUrl => change({ baseUrl, apiKey: '' })} />
        )}
        <View style={styles.group}>
          <Text style={label}>模型 ID</Text>
          <Field {...fieldProps} value={draft.model} placeholder="填写服务商提供的模型 ID"
            onChangeText={model => change({ model })} />
        </View>
        <View style={styles.group}>
          <Text style={label}>API Key</Text>
          <Field {...fieldProps} value={draft.apiKey ?? ''} secureTextEntry autoComplete="off"
            importantForAutofill="no" placeholder={canKeepKey(saved, draft) ? '已设置，留空保留原密钥' : '请输入 API Key'}
            onChangeText={apiKey => change({ apiKey })} />
        </View>
        <View style={styles.group}>
          <Text style={label}>默认翻译方向</Text>
          <LanguagePair value={draft} onChange={change} />
        </View>
        <Button size="sm" variant="ghost" onPress={() => setAdvanced(!advanced)}>
          {advanced ? '收起模型参数' : '编辑模型参数（可选）'}
        </Button>
        {advanced && (
          <View style={styles.group}>
            <Text style={hint}>JSON 对象，可填写 temperature、top_p、max_tokens 等模型参数。</Text>
            <Field {...fieldProps} value={draft.parameters} multiline accessibilityLabel="模型参数 JSON"
              placeholder='{"temperature": 0.3}' onChangeText={parameters => change({ parameters })} />
          </View>
        )}
      </View>
      {!!sample && (
        <View style={[styles.sample, { backgroundColor: t.bgSubtle }]}>
          <Text style={{ color: t.fgPrimary }}>{TRANSLATION_SAMPLES[draft.sourceLanguage]}</Text>
          <Text selectable style={{ color: t.accent }}>{sample}</Text>
        </View>
      )}
      {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
      <View style={styles.row}>
        <Button style={styles.flex} variant="secondary" disabled={!!busy} loading={busy === 'test'}
          onPress={() => void submit('test')}>试译</Button>
        <Button style={styles.flex} disabled={!!busy} loading={busy === 'save'}
          onPress={() => void submit('save')}>保存模型</Button>
      </View>
      {saved && (confirmDelete ? (
        <View style={styles.group}>
          <Text style={hint}>删除当前账号的模型和密钥？如需再次翻译，要重新设置。</Text>
          <View style={styles.row}>
            <Button style={styles.flex} disabled={!!busy} variant="secondary"
              onPress={() => setConfirmDelete(false)}>取消</Button>
            <Button style={styles.flex} disabled={!!busy} loading={busy === 'delete'} variant="danger"
              onPress={() => void submit('delete')}>确认删除</Button>
          </View>
        </View>
      ) : (
        <Button size="sm" variant="ghost" disabled={!!busy} onPress={() => setConfirmDelete(true)}>删除模型与密钥</Button>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  group: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
  label: { fontSize: 14, fontWeight: '600' },
  hint: { fontSize: 13, lineHeight: 20 },
  field: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, minHeight: 44 },
  chips: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  sample: { gap: 8, padding: 14, borderRadius: 12 },
});
