import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  translationSettingsInputSchema, type TranslationSettings, type TranslationSettingsInput,
} from '@folio/dto';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { bookTranslationPreferences, translationSettings } from '../db/schema.js';
import { AppError } from '../errors.js';
import { ModelError, validateTranslationModel } from './model.js';

export type Secrets = TranslationSettingsInput & { apiKey: string };

function masterKey() {
  const key = config.TRANSLATION_ENCRYPTION_KEY;
  if (!key || key.startsWith('change-me')) {
    throw new AppError(503, 'TRANSLATION_KEY_MISSING', '服务器尚未配置翻译加密密钥，请联系管理员。');
  }
  return createHash('sha256').update(key).digest();
}

function seal(userId: string, settings: Secrets) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey(), iv);
  cipher.setAAD(Buffer.from('folio:translation:v1:' + userId));
  const body = Buffer.concat([cipher.update(JSON.stringify(settings), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export async function readSettings(userId: string) {
  const [row] = await getDb().select().from(translationSettings)
    .where(eq(translationSettings.userId, userId));
  if (!row) return null;
  const key = masterKey();
  try {
    const data = Buffer.from(row.sealed, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from('folio:translation:v1:' + userId));
    decipher.setAuthTag(data.subarray(12, 28));
    const plaintext = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
    const settings = translationSettingsInputSchema.parse(JSON.parse(plaintext.toString('utf8')));
    if (!settings.apiKey) throw new Error();
    return { ...settings, apiKey: settings.apiKey };
  } catch {
    throw new AppError(503, 'TRANSLATION_KEY_CHANGED', '无法解密翻译配置，请联系管理员或重新设置。');
  }
}

export function publicSettings(settings: Secrets): TranslationSettings {
  const { apiKey, ...rest } = settings;
  return { ...rest, apiKeySet: Boolean(apiKey) };
}

export async function resolveSettings(userId: string, body: unknown): Promise<Secrets> {
  const parsed = translationSettingsInputSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', '请检查模型名称、接口地址、语言和参数。');
  }
  const input = parsed.data;
  let apiKey = input.apiKey;
  if (!apiKey) {
    const saved = await readSettings(userId);
    if (!saved || saved.providerId !== input.providerId || saved.baseUrl !== input.baseUrl) {
      throw new AppError(400, 'TRANSLATION_KEY_REQUIRED', '首次设置或更换模型服务地址时，请填写 API 密钥。');
    }
    apiKey = saved.apiKey;
  }
  const settings = { ...input, apiKey };
  try {
    validateTranslationModel(settings);
  } catch (error) {
    throw new AppError(400, 'TRANSLATION_MODEL_INVALID',
      error instanceof ModelError ? error.message : '请检查模型参数。');
  }
  return settings;
}

export async function saveSettings(userId: string, settings: Secrets) {
  const sealed = seal(userId, settings);
  await getDb().insert(translationSettings).values({ userId, sealed }).onConflictDoUpdate({
    target: translationSettings.userId, set: { sealed, updatedAt: new Date() },
  });
}

export async function deleteSettings(userId: string) {
  await getDb().transaction(async tx => {
    await tx.delete(translationSettings).where(eq(translationSettings.userId, userId));
    await tx.update(bookTranslationPreferences).set({ mode: 'original', updatedAt: new Date() })
      .where(eq(bookTranslationPreferences.userId, userId));
  });
}
