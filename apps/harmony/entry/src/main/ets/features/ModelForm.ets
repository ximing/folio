export const providerIds = ['openai', 'deepseek', 'anthropic', 'google', 'moonshot', 'zhipu', 'openrouter', 'custom']
export const providerNames = ['OpenAI', 'DeepSeek', 'Anthropic', 'Google Gemini', 'Kimi', '智谱 GLM', 'OpenRouter', '自定义 OpenAI 兼容接口']
export const languageIds = ['zh', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'ru', 'pt']
export const languageNames = ['中文', '英语', '日语', '韩语', '法语', '德语', '西班牙语', '意大利语', '俄语', '葡萄牙语']

export interface Direction {
  sourceLanguage: string
  targetLanguage: string
}

interface ModelSettings extends Direction {
  providerId: string
  model: string
  parameters: Object
  baseUrl?: string
}

export interface SavedModel extends ModelSettings {
  apiKeySet: boolean
}

interface ModelInput extends ModelSettings {
  apiKey?: string
}

export function keepKey(model: SavedModel | null, provider: string, endpoint: string): boolean {
  return model !== null && model.apiKeySet && model.providerId === provider && (model.baseUrl ?? '') === endpoint.trim()
}

export function modelInput(saved: SavedModel | null, provider: string, name: string, endpoint: string,
  key: string, source: string, target: string, params: string): ModelInput {
  if (!/^[\w.:/@+-]{1,160}$/.test(name.trim())) throw new Error('请填写有效的模型 ID，不能包含空格')
  if (source === target) throw new Error('请选择不同的原文和译文语言')
  if (provider === 'custom' && !/^https:\/\/[^\s/?#]+(?:\/\S*)?$/i.test(endpoint.trim())) {
    throw new Error('请填写自定义 HTTPS 接口地址')
  }
  if (!key.trim() && !keepKey(saved, provider, endpoint)) throw new Error('请填写该接口的 API Key')
  let parameters: Object
  try {
    parameters = JSON.parse(params.trim() || '{}') as Object
  } catch {
    throw new Error('请检查模型参数的 JSON 格式')
  }
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
    throw new Error('模型参数应为 JSON 对象')
  }
  const input: ModelInput = {
    providerId: provider, model: name.trim(), sourceLanguage: source, targetLanguage: target, parameters: parameters
  }
  if (provider === 'custom') input.baseUrl = endpoint.trim()
  if (key.trim()) input.apiKey = key.trim()
  return input
}
