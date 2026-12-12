import { describe, expect, it } from 'vitest';
import { guessBookMetadataFromFilename } from '../filename-meta';
import { formatWordCount, parseTagInput, splitHighlightSegments } from '../format';

describe('filename metadata guesser', () => {
  it('parses 《书名》作者：xxx format', () => {
    expect(guessBookMetadataFromFilename('《仙逆》作者：耳根.txt')).toEqual({
      title: '仙逆',
      author: '耳根',
    });
  });

  it('parses 书名（作者） format', () => {
    expect(guessBookMetadataFromFilename('诡秘之主（爱潜水的乌贼）.txt')).toEqual({
      title: '诡秘之主',
      author: '爱潜水的乌贼',
    });
  });

  it('parses 书名 - 作者 and 书名_作者 formats', () => {
    expect(guessBookMetadataFromFilename('三体 - 刘慈欣.txt')).toEqual({
      title: '三体',
      author: '刘慈欣',
    });
    expect(guessBookMetadataFromFilename('雪中悍刀行_烽火戏诸侯.txt')).toEqual({
      title: '雪中悍刀行',
      author: '烽火戏诸侯',
    });
  });

  it('handles plain filenames without author', () => {
    expect(guessBookMetadataFromFilename('红楼梦.txt')).toEqual({
      title: '红楼梦',
      author: '',
    });
  });
});

describe('format helpers', () => {
  it('formats Chinese word counts cleanly', () => {
    expect(formatWordCount(0)).toBe('0 字');
    expect(formatWordCount(3200)).toBe('3,200 字');
    expect(formatWordCount(124500)).toBe('12.5 万字');
    expect(formatWordCount(1200000)).toBe('120 万字');
  });

  it('deduplicates tags case-insensitively and splits commas', () => {
    expect(parseTagInput('玄幻，科幻, 玄幻、SciFi', ['scifi'])).toEqual(['scifi', '玄幻', '科幻']);
  });

  it('splits highlight segments case-insensitively without losing text', () => {
    const segs = splitHighlightSegments('Hello Folio world, folio!', 'folio');
    expect(segs).toEqual([
      { text: 'Hello ', matched: false },
      { text: 'Folio', matched: true },
      { text: ' world, ', matched: false },
      { text: 'folio', matched: true },
      { text: '!', matched: false },
    ]);
  });
});
