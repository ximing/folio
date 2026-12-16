import {
  translationSettingsInputSchema, type TranslationSettings, type TranslationSettingsInput,
} from '@folio/dto';

export type Direction = Pick<TranslationSettingsInput, 'sourceLanguage' | 'targetLanguage'>;
export type ModelDraft = Omit<TranslationSettingsInput, 'parameters'> & {
  parameters: string;
};

export function canKeepKey(saved: TranslationSettings | null, draft: ModelDraft) {
  return saved?.apiKeySet && saved.providerId === draft.providerId &&
    (saved.baseUrl ?? '') === (draft.baseUrl ?? '').trim();
}

export function modelInput(saved: TranslationSettings | null, draft: ModelDraft): TranslationSettingsInput {
  const apiKey = draft.apiKey?.trim();
  if (!draft.model.trim()) throw new Error('请填写模型 ID');
  if (draft.providerId === 'custom' && !draft.baseUrl?.trim()) throw new Error('请填写自定义接口地址');
  if (!apiKey && !canKeepKey(saved, draft)) throw new Error('请填写该接口的 API Key');
  let parameters: unknown;
  try {
    parameters = JSON.parse(draft.parameters.trim() || '{}');
  } catch {
    throw new Error('请检查模型参数的 JSON 格式');
  }
  const parsed = translationSettingsInputSchema.safeParse({
    providerId: draft.providerId, model: draft.model,
    sourceLanguage: draft.sourceLanguage, targetLanguage: draft.targetLanguage,
    ...(draft.providerId === 'custom' ? { baseUrl: draft.baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    parameters,
  });
  if (parsed.success) return parsed.data;
  switch (parsed.error.issues[0]?.path[0]) {
    case 'model': throw new Error('请检查模型 ID，不能包含空格');
    case 'baseUrl': throw new Error('请检查接口地址');
    case 'apiKey': throw new Error('请检查 API Key 格式');
    case 'parameters': throw new Error('请检查模型参数名、取值范围及格式');
    default: throw new Error('请检查翻译方向与接口地址');
  }
}
