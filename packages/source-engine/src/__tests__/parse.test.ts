import { sourceSearchResultSchema } from '@folio/dto';
import { describe, expect, it } from 'vitest';
import {
  isSameChapter,
  parseBookMeta,
  parseChapterPage,
  parseSearchResults,
  parseTocPage,
  resolveTocUrl,
  scoreName,
} from '../parse.js';
import { getSourceById, loadSources, type SourceRule } from '../rules.js';

const builtinSources = loadSources();
const bqg = getSourceById(builtinSources, 'bqg-info')!;
const d8zw = getSourceById(builtinSources, 'd8zw')!;
const biquge365 = getSourceById(builtinSources, 'biquge365')!;

describe('parse', () => {
  it('scores exact title higher than prefix and unrelated titles', () => {
    expect(scoreName('仙逆', '仙逆')).toBe(100);
    expect(scoreName('仙逆', '仙逆同人')).toBe(85);
    expect(scoreName('仙逆', '重生之仙逆')).toBe(70);
    expect(scoreName('仙逆', '仙逆同人')).toBeGreaterThan(
      scoreName('仙逆', '无关的书'),
    );
  });

  it('parses search results, cleans title with nameClean, skips invalid links, and resolves relative URLs', () => {
    const html = `
      <div class="box hot">
        <dl>
          <dd><h3><a href="/1/2/">[修真] 仙逆同人</a></h3></dd>
          <dd class="book_other"><span>甲作者</span></dd>
        </dl>
        <dl>
          <dd><h3><a href="/3/4/">[玄幻] 仙逆</a></h3></dd>
          <dd class="book_other"><span>耳根</span></dd>
        </dl>
        <dl>
          <dd><h3><a href="javascript:void(0)">无效链接</a></h3></dd>
          <dd class="book_other"><span>无</span></dd>
        </dl>
      </div>
    `;

    const hits = parseSearchResults(
      html,
      'https://www.d8zw.com/search.php?q=x',
      d8zw,
      '仙逆',
    );
    expect(hits).toHaveLength(2);
    expect(hits[0]).toEqual({
      sourceId: 'd8zw',
      sourceName: '第八中文网',
      title: '仙逆',
      author: '耳根',
      url: 'https://www.d8zw.com/3/4/',
      latestChapter: null,
    });
    expect(hits[1].title).toBe('仙逆同人');
    expect(hits[1].url).toBe('https://www.d8zw.com/1/2/');

    for (const hit of hits) {
      expect(() => sourceSearchResultSchema.parse(hit)).not.toThrow();
    }
  });

  it('respects skipNames in search rules', () => {
    const html = `
      <ul class="search">
        <li><span class="name"><a href="/header">书名</a></span></li>
        <li>
          <span class="name"><a href="/book/49611/">仙逆</a></span>
          <span class="zuo"><a href="/author/1/">耳根</a></span>
          <span class="jie"><a href="/book/49611/999.html">第2088章 大结局</a></span>
        </li>
      </ul>
    `;
    const hits = parseSearchResults(
      html,
      'https://www.biquge365.net/s.php',
      biquge365,
      '仙逆',
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].title).toBe('仙逆');
    expect(hits[0].author).toBe('耳根');
    expect(hits[0].latestChapter).toBe('第2088章 大结局');
    expect(hits[0].url).toBe('https://www.biquge365.net/book/49611/');
  });

  it('parses book metadata and resolves tocUrl via idFrom + template', () => {
    const html = `
      <html>
        <head>
          <meta property="og:novel:book_name" content="仙逆" />
          <meta property="og:novel:author" content="作者：耳根" />
        </head>
        <body>
          <div id="intro_pc">顺为凡，逆则仙。</div>
        </body>
      </html>
    `;

    const meta = parseBookMeta(
      html,
      d8zw,
      'https://www.d8zw.com/12/34567/',
    );
    expect(meta).toEqual({
      title: '仙逆',
      author: '耳根',
      description: '顺为凡，逆则仙。',
      tocUrl: 'https://www.d8zw.com/12/34567/index_1.html',
    });

    expect(
      resolveTocUrl(biquge365, 'https://www.biquge365.net/book/49611/'),
    ).toBe('https://www.biquge365.net/newbook/49611/');
  });

  it('parses TOC page with deduplication, next page link, and toc.skip', () => {
    const html = `
      <div class="book_list2">
        <ul>
          <li><a href="/12/34567/100.html">第一章-《仙逆》</a></li>
          <li><a href="/12/34567/100.html">第一章-《仙逆》</a></li>
          <li><a href="/12/34567/101.html">第二章-《仙逆》</a></li>
        </ul>
      </div>
      <ul class="pagination">
        <li class="page-item active"><a href="index_1.html">1</a></li>
        <li class="page-item"><a href="index_2.html">2</a></li>
      </ul>
    `;

    const page = parseTocPage(
      html,
      'https://www.d8zw.com/12/34567/index_1.html',
      d8zw,
    );
    expect(page.chapters).toEqual([
      { title: '第一章', url: 'https://www.d8zw.com/12/34567/100.html' },
      { title: '第二章', url: 'https://www.d8zw.com/12/34567/101.html' },
    ]);
    expect(page.nextPageUrl).toBe(
      'https://www.d8zw.com/12/34567/index_2.html',
    );

    const ruleWithSkip: SourceRule = {
      ...d8zw,
      toc: { ...d8zw.toc, skip: 1 },
    };
    const skipped = parseTocPage(
      html,
      'https://www.d8zw.com/12/34567/index_1.html',
      ruleWithSkip,
    );
    expect(skipped.chapters).toEqual([
      { title: '第二章', url: 'https://www.d8zw.com/12/34567/101.html' },
    ]);
  });

  it('parses chapter page, filters ad lines with drop, and follows same-chapter pagination only', () => {
    const page1Html = `
      <h1 class="readTitle">第一章 离乡</h1>
      <div id="booktxt">
        <p>[笔趣阁信息] 广告</p>
        <p>第一章 离乡</p>
        <p>第一段内容。</p>
        <p>第二段内容。</p>
        <p>(本章完)</p>
      </div>
      <a id="linkNext" href="/read/9/100_2.html">下一页</a>
    `;

    const page1 = parseChapterPage(
      page1Html,
      'https://www.bqg.info/read/9/100.html',
      bqg,
    );
    expect(page1.title).toBe('第一章 离乡');
    expect(page1.content).toBe('第一段内容。\n\n第二段内容。');
    expect(page1.nextPageUrl).toBe('https://www.bqg.info/read/9/100_2.html');
    expect(
      isSameChapter(
        'https://www.bqg.info/read/9/100.html',
        'https://www.bqg.info/read/9/100_2.html',
      ),
    ).toBe(true);
    expect(
      isSameChapter(
        'https://www.bqg.info/read/9/100_2.html',
        'https://www.bqg.info/read/9/101.html',
      ),
    ).toBe(false);

    // Next link pointing to next chapter (101.html) must NOT be followed in same-chapter mode
    const page2Html = `
      <h1 class="readTitle">第一章 离乡</h1>
      <div id="booktxt">
        <p>第三段内容。</p>
      </div>
      <a id="linkNext" href="/read/9/101.html">下一章</a>
    `;
    const page2 = parseChapterPage(
      page2Html,
      'https://www.bqg.info/read/9/100_2.html',
      bqg,
    );
    expect(page2.content).toBe('第三段内容。');
    expect(page2.nextPageUrl).toBeNull();
  });

  it('selects article.font_max rather than font size button on d8zw and cleans chapter title', () => {
    const html = `
      <h1>第1章 开头-《某书》</h1>
      <a id="font_max">大</a>
      <article class="font_max">
        <script>console.log("ad")</script>
        第一段<br>
        天才一秒记住本站地址<br>
        第二段
      </article>
    `;

    const result = parseChapterPage(
      html,
      'https://www.d8zw.com/1/2/3.html',
      d8zw,
    );
    expect(result.title).toBe('第1章 开头');
    expect(result.content).toBe('第一段\n\n第二段');
    expect(result.content).not.toContain('大');
    expect(result.content).not.toContain('console.log');
  });
});
