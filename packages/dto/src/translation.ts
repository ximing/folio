import { z } from 'zod';

export const TRANSLATION_LANGUAGES = [
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英语' },
  { value: 'ja', label: '日语' },
  { value: 'ko', label: '韩语' },
  { value: 'fr', label: '法语' },
  { value: 'de', label: '德语' },
  { value: 'es', label: '西班牙语' },
  { value: 'it', label: '意大利语' },
  { value: 'ru', label: '俄语' },
  { value: 'pt', label: '葡萄牙语' },
] as const;

export const TRANSLATION_SAMPLES: Record<string, string> = {
  zh: '窗外的雨停了，她翻开了书的下一页。',
  en: 'The rain outside stopped, and she turned the page.',
  ja: '窓の外の雨がやみ、彼女は本のページをめくった。',
  ko: '창밖에 비가 그치자 그녀는 책장을 넘겼다.',
  fr: 'La pluie a cessé et elle a tourné la page.',
  de: 'Der Regen hörte auf und sie blätterte um.',
  es: 'Dejó de llover y ella pasó la página.',
  it: 'Smise di piovere e lei voltò pagina.',
  ru: 'Дождь за окном прекратился, и она перевернула страницу.',
  pt: 'A chuva parou e ela virou a página.',
};

export const TRANSLATION_PROVIDERS = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'google', label: 'Google Gemini' },
  { value: 'moonshot', label: 'Kimi' },
  { value: 'zhipu', label: '智谱 GLM' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'custom', label: '自定义 OpenAI 兼容接口' },
] as const;

export type TranslationMode = 'original' | 'bilingual' | 'translated';

const language = z.string().refine((value) => TRANSLATION_LANGUAGES.some((item) => item.value === value));
const direction = { sourceLanguage: language, targetLanguage: language };
const different = (v: { sourceLanguage: string; targetLanguage: string }) =>
  v.sourceLanguage !== v.targetLanguage;

export const translationDirectionSchema = z.object(direction).strict()
  .refine(different, '原文与译文语言不能相同');
export type TranslationDirection = z.infer<typeof translationDirectionSchema>;

export const bookTranslationPreferenceInputSchema = z.object({
  ...direction,
  mode: z.enum(['original', 'bilingual', 'translated']),
}).strict().refine(different, '原文与译文语言不能相同');
export type BookTranslationPreferenceInput = z.infer<typeof bookTranslationPreferenceInputSchema>;
export interface BookTranslationPreference extends BookTranslationPreferenceInput { cacheKey: string }
export const cachedTranslationsInputSchema = z.object({
  ...direction,
  chapterFingerprint: z.string().length(16).optional(),
}).strict().refine(different, '原文与译文语言不能相同');
export type CachedTranslationsInput = z.infer<typeof cachedTranslationsInputSchema>;

// Cross-runtime drift check for offline copies. Authorization and exact checks
// of every segment sent to a model are performed independently on the server.
export function chapterFingerprint(content: string, title: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const line of splitTranslationParagraphs(content, title)) {
    for (let i = 0; i <= line.length; i++) {
      const n = i === line.length ? 10 : line.charCodeAt(i);
      a = Math.imul(a ^ n, 0x01000193);
      b = Math.imul(b ^ n, 0x5bd1e995);
      b ^= b >>> 13;
    }
  }
  return [a, b].map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

export interface CachedTranslations { lines: (string | null)[]; cacheKey: string }

export function joinTranslationParts(parts: string[], targetLanguage: string): string {
  return parts.join(['zh', 'ja'].includes(targetLanguage) ? '' : ' ');
}

const parameters = z.object({
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  top_k: z.number().int().nonnegative().optional(),
  max_tokens: z.number().int().positive().max(131072).optional(),
  max_completion_tokens: z.number().int().positive().max(131072).optional(),
  reasoning_effort: z.string().regex(/^[a-z_]{1,16}$/).optional(),
  thinking: z.object({
    type: z.enum(['enabled', 'disabled', 'adaptive']),
    budget_tokens: z.number().int().positive().optional(),
  }).strict().optional(),
  do_sample: z.boolean().optional(),
}).strict().refine((v) => !(v.max_tokens && v.max_completion_tokens), '请只设置一个输出长度参数');

export const translationSettingsInputSchema = z.object({
  ...direction,
  providerId: z.enum(['openai', 'deepseek', 'anthropic', 'google', 'moonshot', 'zhipu', 'openrouter', 'custom']),
  model: z.string().trim().min(1).max(160).regex(/^[\w.:/@+-]+$/),
  baseUrl: z.string().trim().max(512).url().optional(),
  apiKey: z.string().trim().min(1).max(2048).regex(/^[!-~]+$/).optional(),
  parameters: parameters.default({}),
}).strict().refine(different, '原文与译文语言不能相同')
  .refine(v => (v.providerId === 'custom') === Boolean(v.baseUrl), '请检查自定义接口地址');

export type TranslationSettingsInput = Omit<z.infer<typeof translationSettingsInputSchema>, 'parameters'> & {
  parameters: Record<string, unknown>;
};
export type TranslationSettings = Omit<TranslationSettingsInput, 'apiKey'> & { apiKeySet: boolean };
export const DEFAULT_TRANSLATION_SETTINGS: TranslationSettingsInput = {
  providerId: 'openai', model: '', parameters: {}, sourceLanguage: 'zh', targetLanguage: 'en',
};

export const MAX_TRANSLATION_SEGMENTS = 24;
export const MAX_TRANSLATION_CHARS = 1800;
export const translationBatchInputSchema = z.object({
  ...direction,
  cacheKey: z.string().min(1).max(128).optional(),
  start: z.number().int().min(0).max(100_000_000),
  paragraphs: z.array(z.string().min(1).max(MAX_TRANSLATION_CHARS)).min(1).max(MAX_TRANSLATION_SEGMENTS)
    .refine(lines => lines.join('').length <= MAX_TRANSLATION_CHARS),
}).strict().refine(different, '原文与译文语言不能相同');
export type TranslationBatchInput = z.infer<typeof translationBatchInputSchema>;
export interface TranslationBatchResult { translations: string[] }

export function splitTranslationParagraphs(content: string, chapterTitle?: string): string[] {
  const lines = content.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
  const title = chapterTitle?.replace(/\s+/g, '');
  return title && lines[0]?.replace(/\s+/g, '') === title ? lines.slice(1) : lines;
}

// A single unbroken TXT line may be an entire chapter. Split at sentence boundaries
// when possible, and keep the paragraph index so clients can reassemble the pieces.
export function translationSegments(content: string, title: string) {
  return splitTranslationParagraphs(content, title).flatMap((line, paragraph) => {
    const parts: { text: string; paragraph: number }[] = [];
    let offset = 0;
    while (offset < line.length) {
      let end = Math.min(offset + MAX_TRANSLATION_CHARS, line.length);
      if (end < line.length) {
        const tail = line.slice(end - 600, end);
        const stop = Math.max(...['。', '！', '？', '.', '!', '?', ' '].map(c => tail.lastIndexOf(c)));
        if (stop >= 0) end -= tail.length - stop - 1;
        if (/[\uD800-\uDBFF]/.test(line[end - 1]!)) end--;
      }
      parts.push({ text: line.slice(offset, end), paragraph });
      offset = end;
    }
    return parts;
  });
}
