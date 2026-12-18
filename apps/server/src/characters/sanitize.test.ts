import { type TextChunk } from '@folio/dto';
import { describe, expect, it } from 'vitest';
import { sanitizeCharacterExtraction } from './sanitize.js';

const chunk: TextChunk = {
  chapterIndex: 0,
  paragraphStart: 0,
  paragraphEnd: 1,
  paragraphs: [
    { index: 0, text: '林夏走进雨里。' },
    { index: 1, text: '阿宁把伞递给林夏。' },
  ],
};

describe('sanitizeCharacterExtraction', () => {
  it('keeps names grounded in the cited paragraph and drops later or invented names', () => {
    const raw = `\`\`\`json
${JSON.stringify({
  characters: [
    {
      name: '林夏',
      aliases: ['阿宁', '陈锋', '林夏'],
      paragraphIndex: 1,
      summary: '林夏后来遇到义父。',
      excerpts: [
        { paragraphIndex: 1, text: '阿宁把伞递给林夏。' },
        { paragraphIndex: 1, text: '陈锋的真名' },
      ],
    },
    { name: '路人甲', paragraphIndex: 0, summary: '不在原文' },
    { name: '陈锋', paragraphIndex: 0, summary: '说出了真名' },
    { name: '义父', paragraphIndex: 1, summary: '站在门口' },
  ],
  relations: [
    {
      from: '林夏', to: '阿宁', label: '朋友', paragraphIndex: 1,
      description: '阿宁把伞递给林夏。义父知情。', excerpt: '阿宁把伞递给林夏。',
    },
    {
      from: '林夏', to: '陈锋', label: '对手', paragraphIndex: 1,
      description: '后文', excerpt: '林夏',
    },
  ],
})}
\`\`\``;
    const result = sanitizeCharacterExtraction(chunk, raw);
    expect(result.mentions.map((mention) => mention.name)).toEqual(['林夏']);
    expect(result.mentions[0]?.aliases).toEqual(['阿宁']);
    expect(result.mentions[0]?.summary).toBe('');
    expect(result.mentions[0]?.excerpts.every((excerpt) => chunk.paragraphs[1]?.text.includes(excerpt.text))).toBe(true);
    expect(result.relations).toEqual([
      expect.objectContaining({
        fromName: '林夏', toName: '阿宁', label: '朋友', description: '',
      }),
    ]);
    const encoded = JSON.stringify(result);
    expect(encoded).not.toContain('陈锋');
    expect(encoded).not.toContain('义父');
    expect(encoded).not.toContain('真名');
    expect(encoded).not.toContain('路人甲');
  });

  it('rejects text that is not the expected JSON object', () => {
    expect(() => sanitizeCharacterExtraction(chunk, '不是 JSON')).toThrow('人物结果无法解析');
  });
});
