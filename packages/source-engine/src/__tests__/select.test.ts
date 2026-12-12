import { load } from 'cheerio';
import { describe, expect, it } from 'vitest';
import {
  extractParagraphLines,
  readFirst,
  readLink,
  readValue,
  selectAll,
  selectOne,
  splitSelector,
} from '../select.js';

describe('select', () => {
  it('splits CSS selector and @attr suffix accurately', () => {
    expect(splitSelector('h1.title')).toEqual({ css: 'h1.title', attr: null });
    expect(
      splitSelector("meta[property='og:novel:author']@content"),
    ).toEqual({
      css: "meta[property='og:novel:author']",
      attr: 'content',
    });
    expect(splitSelector('a@href')).toEqual({ css: 'a', attr: 'href' });
    expect(splitSelector('a:not(.x)')).toEqual({ css: 'a:not(.x)', attr: null });
    expect(splitSelector("a[href*='@example']")).toEqual({
      css: "a[href*='@example']",
      attr: null,
    });
  });

  it('reads text, @attr, and tries selector arrays in order', () => {
    const $ = load(`
      <html>
        <head>
          <meta property="og:novel:book_name" content=" 仙逆 " />
          <meta property="og:novel:author" content="耳根" />
        </head>
        <body>
          <div id="info">
            <p></p>
            <p class="author">作者：耳根</p>
            <a class="go" href="/book/1/">进入</a>
          </div>
        </body>
      </html>
    `);

    const root = $.root();
    expect(
      readValue($, root, "meta[property='og:novel:book_name']@content"),
    ).toBe('仙逆');
    expect(readFirst($, root, ['#missing', '#info p.author'])).toBe('作者：耳根');
    expect(readFirst($, root, ['#info p:nth-of-type(1)', '#info p.author'])).toBe(
      '作者：耳根',
    );
    expect(readLink($, root, 'a.go')).toBe('/book/1/');
    expect(readLink($, root, 'a.go@href')).toBe('/book/1/');
  });

  it('supports sibling combinators in selectAll and selectOne', () => {
    const $ = load(`
      <div id="list">
        <dl>
          <dt>最新章节</dt>
          <dd><a href="/999.html">最新章</a></dd>
          <dt>正文</dt>
          <dd><a href="/1.html">第一章</a></dd>
          <dd><a href="/2.html">第二章</a></dd>
        </dl>
      </div>
    `);

    const items = selectAll($, $.root(), [
      '#list dl > dt:nth-of-type(2) ~ dd > a',
      '#list dd > a',
    ]);
    expect(items.length).toBe(2);
    expect(items.eq(0).text()).toBe('第一章');
    expect(items.eq(1).text()).toBe('第二章');

    const first = selectOne($, $.root(), ['#none', '#list dl > dt:nth-of-type(2) ~ dd > a']);
    expect(first?.text()).toBe('第一章');
  });

  it('extracts paragraphs preserving line breaks across <br>, <p>, and <div>', () => {
    const $br = load(`
      <div id="content">
        &nbsp;&nbsp;第一段内容<br><br/>
        第二段内容<br>
        <span>行内</span>拼接文本
      </div>
    `);
    expect(extractParagraphLines($br, $br('#content'))).toEqual([
      '第一段内容',
      '第二段内容',
      '行内拼接文本',
    ]);

    const $blocks = load(`
      <div id="content">
        <p>段落一</p>
        <div>段落二<div>嵌套段落三</div></div>
        <p>段落四<br>段落五</p>
      </div>
    `);
    expect(extractParagraphLines($blocks, $blocks('#content'))).toEqual([
      '段落一',
      '段落二',
      '嵌套段落三',
      '段落四',
      '段落五',
    ]);

    const $pOnly = load(`
      <div id="booktxt">
        <div class="ad">广告</div>
        <p>正文一</p>
        <p>正文二</p>
      </div>
    `);
    expect(extractParagraphLines($pOnly, $pOnly('#booktxt'), 'p')).toEqual([
      '正文一',
      '正文二',
    ]);
  });
});
