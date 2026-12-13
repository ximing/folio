import { describe, expect, it } from 'vitest';
import {
  computeShingleOverlap,
  extractProseFingerprint,
  isNearDuplicateShingleOverlap,
  normalizeBookAuthor,
  normalizeBookTitle,
  normalizeCategory,
  normalizeSerialStatus,
} from '../normalize.js';

describe('normalize', () => {
  describe('normalizeBookTitle', () => {
    it('strips book guillemets, edition/status brackets, punctuation, spaces, and lowercases', () => {
      expect(normalizeBookTitle('《仙逆》')).toBe('仙逆');
      expect(normalizeBookTitle('《诡秘之主》（精校版）')).toBe('诡秘之主');
      expect(normalizeBookTitle('诡秘之主 (全本) [完结]')).toBe('诡秘之主');
      expect(normalizeBookTitle('凡人修仙传(校对版)(无弹窗)')).toBe('凡人修仙传');
      expect(normalizeBookTitle('  My Novel: Vol. 1!  ')).toBe('mynovelvol1');
      expect(normalizeBookTitle('Ｓｏｌｏ　Ｌｅｖｅｌｉｎｇ')).toBe('sololeveling');
    });

    it('normalizes common Traditional Chinese novel characters to Simplified', () => {
      expect(normalizeBookTitle('《劍來》（全本）')).toBe('剑来');
      expect(normalizeBookTitle('詭秘之主')).toBe('诡秘之主');
      expect(normalizeBookTitle('凡人修仙傳')).toBe('凡人修仙传');
    });

    it('handles empty input', () => {
      expect(normalizeBookTitle('')).toBe('');
      expect(normalizeBookTitle('   ')).toBe('');
    });
  });

  describe('normalizeBookAuthor', () => {
    it('strips leading author prefix, punctuation, whitespace, and lowercases', () => {
      expect(normalizeBookAuthor('作者：耳根')).toBe('耳根');
      expect(normalizeBookAuthor('作者: 爱潜水的乌贼')).toBe('爱潜水的乌贼');
      expect(normalizeBookAuthor('作 者 ： 辰东 ')).toBe('辰东');
      expect(normalizeBookAuthor('愛潛水的烏賊')).toBe('爱潜水的乌贼');
      expect(normalizeBookAuthor('J. K. Rowling')).toBe('jkrowling');
      expect(normalizeBookAuthor('')).toBe('');
    });
  });

  describe('normalizeCategory', () => {
    it('maps raw site categories into the 12 canonical categories', () => {
      expect(normalizeCategory('玄幻小说')).toBe('玄幻奇幻');
      expect(normalizeCategory('东方玄幻')).toBe('玄幻奇幻');
      expect(normalizeCategory('魔法异界')).toBe('玄幻奇幻');
      expect(normalizeCategory('修真小说')).toBe('仙侠修真');
      expect(normalizeCategory('古典仙侠')).toBe('仙侠修真');
      expect(normalizeCategory('武侠仙侠')).toBe('仙侠修真');
      expect(normalizeCategory('传统武侠')).toBe('武侠');
      expect(normalizeCategory('都市生活')).toBe('都市现实');
      expect(normalizeCategory('官场职场')).toBe('都市现实');
      expect(normalizeCategory('科幻末世')).toBe('科幻未来');
      expect(normalizeCategory('星际机甲')).toBe('科幻未来');
      expect(normalizeCategory('历史军事')).toBe('历史军事');
      expect(normalizeCategory('架空历史')).toBe('历史军事');
      expect(normalizeCategory('恐怖灵异')).toBe('悬疑灵异');
      expect(normalizeCategory('侦探推理')).toBe('悬疑灵异');
      expect(normalizeCategory('网游竞技')).toBe('游戏竞技');
      expect(normalizeCategory('电子竞技')).toBe('游戏竞技');
      expect(normalizeCategory('二次元同人')).toBe('轻小说');
      expect(normalizeCategory('轻小说')).toBe('轻小说');
      expect(normalizeCategory('古代言情')).toBe('言情女频');
      expect(normalizeCategory('穿越重生')).toBe('言情女频');
      expect(normalizeCategory('女生频道')).toBe('言情女频');
      expect(normalizeCategory('经典名著')).toBe('传统文学');
      expect(normalizeCategory('传记散文')).toBe('传统文学');
      expect(normalizeCategory('未分类杂谈')).toBe('其他');
    });

    it('returns null for null/undefined/empty values', () => {
      expect(normalizeCategory(null)).toBeNull();
      expect(normalizeCategory(undefined)).toBeNull();
      expect(normalizeCategory('   ')).toBeNull();
    });
  });

  describe('normalizeSerialStatus', () => {
    it('normalizes completed, ongoing, and unknown statuses', () => {
      expect(normalizeSerialStatus('完结')).toBe('completed');
      expect(normalizeSerialStatus('已完结')).toBe('completed');
      expect(normalizeSerialStatus('全本')).toBe('completed');
      expect(normalizeSerialStatus('完本')).toBe('completed');
      expect(normalizeSerialStatus('Completed')).toBe('completed');
      expect(normalizeSerialStatus('finished')).toBe('completed');
      expect(normalizeSerialStatus('连载中')).toBe('ongoing');
      expect(normalizeSerialStatus('連載')).toBe('ongoing');
      expect(normalizeSerialStatus('更新中')).toBe('ongoing');
      expect(normalizeSerialStatus('ongoing')).toBe('ongoing');
      expect(normalizeSerialStatus('未知')).toBe('unknown');
      expect(normalizeSerialStatus('')).toBe('unknown');
      expect(normalizeSerialStatus(null)).toBe('unknown');
      expect(normalizeSerialStatus(undefined)).toBe('unknown');
    });
  });

  describe('extractProseFingerprint & computeShingleOverlap', () => {
    function makeNovelProse(seed: number, length: number): string {
      const chars: string[] = [];
      let state = (seed * 2654435761) >>> 0;
      for (let i = 0; i < length; i += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const cp = 0x4e00 + (state % 2800);
        chars.push(String.fromCharCode(cp));
      }
      return chars.join('');
    }

    it('returns null fingerprint and empty shingles for very short content (<300 chars)', () => {
      const short = '书名：短篇\n作者：某人\n\n第一章 开头\n这是一段很短的文字。';
      expect(extractProseFingerprint(short)).toEqual({
        contentFingerprint: null,
        proseShingles: [],
      });
    });

    it('produces high overlap (>= 0.8) for identical prose with 1-char retitling (医胥叶凡唐若雪 vs 王胥叶凡唐若雪)', () => {
      const body = makeNovelProse(1, 6000);
      const bookA = `书名：医胥叶凡唐若雪\n作者：一起成功\n\n第一章 天价彩礼\n${body.slice(0, 3000)}\n\n第二章 医道圣手\n${body.slice(3000)}`;
      const bookB = `书名：王胥叶凡唐若雪\n作者：一起成功\n\n第1章 初遇\n${body.slice(0, 3000)}\n\n第2章 觉醒\n${body.slice(3000)}`;

      const fpA = extractProseFingerprint(bookA);
      const fpB = extractProseFingerprint(bookB);

      expect(fpA.contentFingerprint).toBeTruthy();
      expect(fpA.proseShingles).toHaveLength(24);
      expect(fpB.proseShingles).toHaveLength(24);
      expect(fpA.contentFingerprint).toBe(fpB.contentFingerprint);

      const overlap = computeShingleOverlap(fpA.proseShingles, fpB.proseShingles);
      expect(overlap.ratio).toBeGreaterThanOrEqual(0.8);
      expect(overlap.shared).toBe(24);
      expect(isNearDuplicateShingleOverlap(fpA.proseShingles, fpB.proseShingles)).toBe(true);
    });

    it('survives a 3,300+ char prepended prologue (三体前传：球状闪电 vs 球状闪电) with overlap >= 0.5', () => {
      const mainNovel = makeNovelProse(7, 30_000);
      const prologue = makeNovelProse(99, 3307); // intentionally not a multiple of 16

      const plainEdition = `书名：球状闪电\n作者：刘慈欣\n\n第一章 生日\n${mainNovel}`;
      const prologueEdition = `书名：三体前传：球状闪电\n作者：刘慈欣\n\n序 曲\n${prologue}\n\n第一章 生日\n${mainNovel}`;

      const fpPlain = extractProseFingerprint(plainEdition);
      const fpPrologue = extractProseFingerprint(prologueEdition);

      expect(fpPlain.proseShingles).toHaveLength(24);
      expect(fpPrologue.proseShingles).toHaveLength(24);

      const overlap = computeShingleOverlap(fpPlain.proseShingles, fpPrologue.proseShingles);
      expect(overlap.ratio).toBeGreaterThanOrEqual(0.5);
      expect(isNearDuplicateShingleOverlap(fpPlain.proseShingles, fpPrologue.proseShingles)).toBe(
        true,
      );
    });

    it('produces 0 overlap for two completely different novels', () => {
      const novelA = `书名：小说甲\n作者：作者甲\n\n第一章\n${makeNovelProse(11, 8000)}`;
      const novelB = `书名：小说乙\n作者：作者乙\n\n第一章\n${makeNovelProse(53, 8000)}`;

      const fpA = extractProseFingerprint(novelA);
      const fpB = extractProseFingerprint(novelB);

      const overlap = computeShingleOverlap(fpA.proseShingles, fpB.proseShingles);
      expect(overlap.shared).toBe(0);
      expect(overlap.ratio).toBe(0);
      expect(isNearDuplicateShingleOverlap(fpA.proseShingles, fpB.proseShingles)).toBe(false);
    });
  });
});
