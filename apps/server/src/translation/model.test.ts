import { DEFAULT_TRANSLATION_SETTINGS, TRANSLATION_PROVIDERS } from '@folio/dto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelError, generateModelText, translateParagraphs, validateTranslationModel } from './model.js';
import { modelFetch, publicLookup } from './transport.js';

const { dispatch, lookup } = vi.hoisted(() => ({ dispatch: vi.fn(), lookup: vi.fn() }));
vi.mock('undici', async (load) => ({ ...(await load<typeof import('undici')>()), fetch: dispatch }));
vi.mock('node:dns', async (load) => ({ ...(await load<typeof import('node:dns')>()), lookup }));

const settings = { ...DEFAULT_TRANSLATION_SETTINGS, model: 'fiction-1', apiKey: 'mock-credential' };
const custom = { ...settings, providerId: 'custom' as const, baseUrl: 'https://llm.example.com/v1/' };
const reply = (content: string, reason = 'stop') =>
  Response.json({ choices: [{ finish_reason: reason, message: { role: 'assistant', content } }] });
const first = { id: 0, text: 'The rain stopped.' };
const second = { id: 1, text: 'She turned the page.' };

afterEach(() => vi.resetAllMocks());

describe('translation provider', () => {
  it('validates every native protocol without network I/O and prevents overwriting transport settings', () => {
    for (const { value } of TRANSLATION_PROVIDERS) {
      validateTranslationModel(value === 'custom' ? custom : { ...settings, providerId: value });
    }
    expect(() => validateTranslationModel({ ...settings, baseUrl: custom.baseUrl })).toThrow(ModelError);
    expect(() => validateTranslationModel({ ...custom, parameters: { apiKey: 'other' } })).toThrow(ModelError);
    expect(() => validateTranslationModel({ ...settings, parameters: { max_tokens: 1, max_completion_tokens: 1 } })).toThrow(ModelError);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('uses the bound chat protocol, passes only the data in the user message and orders results by id', async () => {
    dispatch.mockResolvedValueOnce(reply(JSON.stringify({ translations: [second, first] })));
    const input = ['雨停了。', '她翻开书。'];
    expect(await translateParagraphs({
      ...custom, parameters: { temperature: 0, top_p: 0.8, max_completion_tokens: 500, top_k: 8 },
    }, input)).toEqual([first.text, second.text]);
    const [url, options] = dispatch.mock.calls[0]!;
    expect(String(url)).toBe('https://llm.example.com/v1/chat/completions');
    expect(options.redirect).toBe('error');
    expect(options.headers.get('authorization')).toBe('Bearer ' + settings.apiKey);
    const payload = JSON.parse(options.body);
    expect(payload).toMatchObject({ model: settings.model, temperature: 0, top_p: 0.8, max_completion_tokens: 500, top_k: 8 });
    expect(payload.messages[0].content).toContain('zh to en');
    expect(JSON.parse(payload.messages[1].content)).toEqual(input.map((text, id) => ({ id, text })));
  });

  it('rejects truncated, malformed, missing, duplicate, unknown or empty paragraph results', async () => {
    for (const rows of [[first], [first, first], [second, { ...first, id: 3 }], [first, { ...second, text: ' ' }]]) {
      dispatch.mockResolvedValueOnce(reply(JSON.stringify({ translations: rows })));
      await expect(translateParagraphs(settings, ['甲', '乙'])).rejects.toThrow('段落不完整');
    }
    dispatch.mockResolvedValueOnce(reply('bad'));
    await expect(translateParagraphs(settings, ['甲'])).rejects.toThrow('段落不完整');
    dispatch.mockResolvedValueOnce(reply(JSON.stringify({ translations: [first] }), 'length'));
    await expect(translateParagraphs(settings, ['甲'])).rejects.toThrow('截断');
  });

  it('does not expose request credentials or provider error text and honors aborts', async () => {
    dispatch.mockResolvedValueOnce(new Response(settings.apiKey, { status: 401 }));
    await expect(translateParagraphs(settings, ['甲'])).rejects.toThrow('模型鉴权失败，请检查密钥与模型权限。');
    dispatch.mockRejectedValueOnce(new Error(settings.apiKey));
    await expect(translateParagraphs(settings, ['甲'])).rejects.toThrow('无法连接翻译模型，请检查网络与模型配置后重试。');
    await expect(translateParagraphs(settings, ['甲'], AbortSignal.abort())).rejects.toThrow('已取消');
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('returns character text from the same adapter and strips credential echoes', async () => {
    dispatch.mockResolvedValueOnce(reply('{"characters":[]}'));
    await expect(generateModelText(custom, '整理已读人物', '{"paragraphs":[{"paragraphIndex":0,"text":"林夏"}]}'))
      .resolves.toBe('{"characters":[]}');
    const payload = JSON.parse(dispatch.mock.calls[0]![1].body);
    expect(payload.messages[1].content).toContain('林夏');
    expect(payload.messages[1].content).not.toContain('后文');
    dispatch.mockResolvedValueOnce(reply('key ' + custom.apiKey));
    await expect(generateModelText(custom, '整理', '片段')).rejects.toThrow('模型输出异常');
    dispatch.mockResolvedValueOnce(reply('  '));
    await expect(generateModelText(custom, '整理', '片段')).rejects.toThrow('没有返回内容');
    await expect(generateModelText(custom, '整理', '片段', AbortSignal.abort())).rejects.toThrow('人物整理已取消');
  });
});

describe('translation transport', () => {
  it('blocks private addresses, non-HTTPS endpoints, embedded credentials, and origin changes', async () => {
    for (const baseUrl of [
      'http://llm.example.com', 'https://127.0.0.1', 'https://localhost', 'https://[::1]',
      'https://[::ffff:127.0.0.1]', 'https://169.254.169.254', 'https://llm.example.com/?key=x',
      'https://user@llm.example.com',
    ]) {
      expect(() => validateTranslationModel({ ...custom, baseUrl })).toThrow(ModelError);
    }
    await expect(modelFetch(custom.baseUrl)('https://other.example.com')).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('passes checked addresses directly to the socket and rejects mixed public/private answers', () => {
    const record = { address: '1.1.1.1', family: 4 };
    const done = vi.fn();
    lookup.mockImplementationOnce((_, __, cb) => cb(null, [record]));
    publicLookup('llm.example.com', { all: true }, done);
    expect(done).toHaveBeenLastCalledWith(null, [record]);
    lookup.mockImplementationOnce((_, __, cb) => cb(null, [record, { address: '10.0.0.1', family: 4 }]));
    publicLookup('llm.example.com', {}, done);
    expect(done).toHaveBeenLastCalledWith(expect.any(Error), '');
  });
});
