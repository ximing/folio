import { describe, expect, it } from 'vitest';
import {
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
});
