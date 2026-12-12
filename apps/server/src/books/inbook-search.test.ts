import { describe, expect, it } from 'vitest';
import { searchInBookBuffer } from './inbook-search.js';
import { parseChapters } from './txt-parser.js';

describe('inbook-search', () => {
  it('finds case-insensitive matches across chapters with snippets and respects limit', () => {
    const content = [
      '第一章 初遇',
      '少年名叫王林，来自赵国偏远山村。王林自幼聪慧，渴望踏上仙途，寻找传说中的古剑。',
      '',
      '第二章 试炼',
      '山谷中回荡着剑鸣声，Magic Sword 在月光下闪烁着微弱的寒芒，magic sword 令人震撼。',
      '',
      '第三章 离别',
      '王林回头望了一眼故乡，转身步入云海深处。',
    ].join('\n');

    const chapters = parseChapters(content);
    const buf = Buffer.from(content, 'utf8');

    const resCn = searchInBookBuffer(buf, chapters, '王林', 50);
    expect(resCn.totalMatches).toBe(3);
    expect(resCn.truncated).toBe(false);
    expect(resCn.matches).toHaveLength(2);
    expect(resCn.matches[0]).toMatchObject({
      chapterIndex: 0,
      chapterTitle: '第一章 初遇',
      matchCount: 2,
    });
    expect(resCn.matches[0]!.snippet).toContain('王林');
    expect(resCn.matches[1]).toMatchObject({
      chapterIndex: 2,
      chapterTitle: '第三章 离别',
      matchCount: 1,
    });

    const resLimited = searchInBookBuffer(buf, chapters, '王林', 1);
    expect(resLimited.totalMatches).toBe(3);
    expect(resLimited.truncated).toBe(true);
    expect(resLimited.matches).toHaveLength(1);

    const resEn = searchInBookBuffer(buf, chapters, 'MAGIC SWORD', 50);
    expect(resEn.totalMatches).toBe(2);
    expect(resEn.matches).toHaveLength(1);
    expect(resEn.matches[0]!.chapterIndex).toBe(1);
    expect(resEn.matches[0]!.matchCount).toBe(2);
  });
});
