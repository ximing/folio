import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSLATION_SETTINGS, type TranslationSettings } from '@folio/dto';
import { modelInput, type ModelDraft } from '../../../src/features/settings/translation-input.js';

describe('model settings', () => {
  const saved: TranslationSettings = {
    ...DEFAULT_TRANSLATION_SETTINGS, providerId: 'custom', model: 'model-1',
    baseUrl: 'https://example.org/v1', apiKeySet: true,
  };
  const draft: ModelDraft = {
    ...saved, apiKey: ' ', parameters: '{"temperature":0.2}',
  };

  it('omits blank API keys and server-only fields while keeping the configured endpoint', () => {
    expect(modelInput(saved, draft)).toEqual({
      sourceLanguage: 'zh', targetLanguage: 'en', providerId: 'custom', model: 'model-1',
      baseUrl: saved.baseUrl, parameters: { temperature: 0.2 },
    });
  });

  it('requires a fresh key when creating or changing the provider or endpoint', () => {
    expect(() => modelInput(null, draft)).toThrow(/API Key/);
    expect(() => modelInput(saved, { ...draft, providerId: 'openai', baseUrl: '' })).toThrow(/API Key/);
    expect(() => modelInput(saved, { ...draft, baseUrl: 'https://example.com/v1' })).toThrow(/API Key/);
    const next = modelInput(saved, { ...draft, providerId: 'deepseek', apiKey: 'test' });
    expect(next.apiKey).toEqual('test');
    expect(next).not.toHaveProperty('baseUrl');
  });

  it('rejects invalid JSON, unsupported model parameters and identical languages', () => {
    for (const parameters of ['{', '[]', '{"temperature":3}', '{"key":"test"}']) {
      expect(() => modelInput(saved, { ...draft, parameters })).toThrow(/参数/);
    }
    expect(() => modelInput(saved, { ...draft, targetLanguage: 'zh' })).toThrow(/方向/);
  });
});
