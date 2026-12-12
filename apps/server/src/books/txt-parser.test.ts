import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import {
  countWords,
  decodeTxtBuffer,
  inferMetadata,
  parseChapters,
} from './txt-parser.js';

describe('txt-parser', () => {
  it('decodes UTF-8, UTF-8 BOM, UTF-16LE, and GBK/GB18030 buffers cleanly', () => {
    const sample = '第一章 离家\r\n王林站在山脚下，回望故乡。';

    const utf8 = decodeTxtBuffer(Buffer.from(sample, 'utf8'));
    expect(utf8.text).toBe('第一章 离家\n王林站在山脚下，回望故乡。');
    expect(utf8.encoding).toBe('utf8');

    const utf8Bom = decodeTxtBuffer(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sample, 'utf8')]),
    );
    expect(utf8Bom.text).toBe('第一章 离家\n王林站在山脚下，回望故乡。');
    expect(utf8Bom.encoding).toBe('utf8-bom');

    const utf16Le = decodeTxtBuffer(
      Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(sample, 'utf16-le')]),
    );
    expect(utf16Le.text).toBe('第一章 离家\n王林站在山脚下，回望故乡。');

    const gbk = decodeTxtBuffer(iconv.encode(sample, 'gbk'));
    expect(gbk.text).toBe('第一章 离家\n王林站在山脚下，回望故乡。');
    expect(gbk.encoding).toBe('gb18030');
  });

  it('infers title and author from filename and first 30 lines', () => {
    expect(inferMetadata('正文开始', '《仙逆》作者：耳根.txt')).toEqual({
      title: '仙逆',
      author: '耳根',
    });

    expect(inferMetadata('正文开始', '诡秘之主 - 爱潜水的乌贼.txt')).toEqual({
      title: '诡秘之主',
      author: '爱潜水的乌贼',
    });

    expect(inferMetadata('正文开始', '凡人修仙传_忘语.txt')).toEqual({
      title: '凡人修仙传',
      author: '忘语',
    });

    const headerText = '书名：《雪中悍刀行》\n作者：烽火戏诸侯\n\n第一章 小二上酒\n正文。';
    expect(inferMetadata(headerText, null)).toEqual({
      title: '雪中悍刀行',
      author: '烽火戏诸侯',
    });
  });

  it('parses Chinese & English chapters with exact UTF-8 byte offsets and filters TOC blocks', () => {
    const content = [
      '目录',
      '第一章 起点',
      '第二章 出发',
      '第三章 归来',
      '',
      '第一章 起点',
      '这是一段足够长的正文内容，用来确保真实章节不会被目录过滤器误杀。少年背起行囊走向远方，心中满怀期待与憧憬。',
      '',
      '第二章 出发',
      '第二天清晨，朝阳升起在东方的群山之上，薄雾渐渐散去。一行人沿着青石板路继续向南前行。',
      '',
      'Chapter 3 Arrival',
      'At last they reached the ancient city gates before sunset, weary from the long journey across the plains.',
    ].join('\n');

    const chapters = parseChapters(content);
    expect(chapters.map((c) => c.title)).toEqual([
      '第一章 起点',
      '第二章 出发',
      'Chapter 3 Arrival',
    ]);

    const buf = Buffer.from(content, 'utf8');
    for (const ch of chapters) {
      const slice = buf.subarray(ch.byteOffset, ch.byteOffset + ch.byteLength).toString('utf8');
      expect(slice.startsWith(ch.title)).toBe(true);
      expect(ch.wordCount).toBe(countWords(slice));
    }
    expect(chapters[2]!.byteOffset + chapters[2]!.byteLength).toBe(buf.length);
  });

  it('auto-splits long headingless books into ~5000-char sections with contiguous byte ranges', () => {
    const paragraph = '这是没有章节标题的长段落内容，测试自动分段逻辑是否保持字节偏移严格连续且不丢字。'.repeat(12);
    const paragraphs = Array.from({ length: 30 }, () => paragraph);
    const content = paragraphs.join('\n\n');
    expect(content.length).toBeGreaterThan(8000);

    const chapters = parseChapters(content);
    expect(chapters.length).toBeGreaterThanOrEqual(2);
    expect(chapters[0]!.title).toBe('第 1 节');
    expect(chapters[1]!.title).toBe('第 2 节');

    const buf = Buffer.from(content, 'utf8');
    let reconstructed = '';
    let expectedOffset = 0;
    for (const ch of chapters) {
      expect(ch.byteOffset).toBe(expectedOffset);
      reconstructed += buf
        .subarray(ch.byteOffset, ch.byteOffset + ch.byteLength)
        .toString('utf8');
      expectedOffset += ch.byteLength;
    }
    expect(expectedOffset).toBe(buf.length);
    expect(reconstructed).toBe(content);
  });
});
