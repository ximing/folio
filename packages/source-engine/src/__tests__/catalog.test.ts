import {
  catalogEntryListQuerySchema,
  catalogFeedInfoSchema,
  startCatalogCrawlInputSchema,
  updateCatalogCrawlInputSchema,
} from '@folio/dto';
import { describe, expect, it } from 'vitest';
import { fetchCatalogPage } from '../engine.js';
import type { RawHttpTransport } from '../http-client.js';
import { normalizeCategory, normalizeSerialStatus } from '../normalize.js';
import { parseCatalogPage } from '../parse.js';
import {
  catalogFeedRuleSchema,
  getSourceById,
  loadSources,
  type SourceRule,
} from '../rules.js';

const builtinSources = loadSources();
const suduguu = getSourceById(builtinSources, 'suduguu')!;
const shuhaige = getSourceById(builtinSources, 'shuhaige')!;
const bqg = getSourceById(builtinSources, 'bqg-info')!;
const biquge365 = getSourceById(builtinSources, 'biquge365')!;
const d8zw = getSourceById(builtinSources, 'd8zw')!;
const xbiqugeInfo = getSourceById(builtinSources, 'xbiquge-info')!;
const fsshu = getSourceById(builtinSources, 'fsshu')!;

function htmlResponse(html: string, status = 200) {
  return {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(html, 'utf-8'),
  };
}

function getFeed(source: SourceRule, key: string) {
  const feed = source.catalogs?.find((f) => f.key === key);
  if (!feed) {
    throw new Error(`Missing catalog feed ${source.id}/${key}`);
  }
  return feed;
}

describe('catalog rules & DTOs', () => {
  it('configures valid catalog feeds for all 7 enabled builtin sources', () => {
    const enabled = builtinSources.filter((s) => s.enabled);
    expect(enabled).toHaveLength(7);

    for (const source of enabled) {
      expect(source.catalogs).toBeDefined();
      expect(source.catalogs!.length).toBeGreaterThanOrEqual(1);

      const keys = new Set<string>();
      for (const feed of source.catalogs!) {
        expect(() => catalogFeedRuleSchema.parse(feed)).not.toThrow();
        expect(keys.has(feed.key)).toBe(false);
        keys.add(feed.key);

        const feedInfo = {
          key: feed.key,
          sourceId: source.id,
          sourceName: source.name,
          label: feed.label,
          tier: feed.tier,
          startUrl: feed.url,
          defaultCategory: normalizeCategory(feed.defaultCategory),
          defaultStatus: feed.defaultStatus
            ? normalizeSerialStatus(feed.defaultStatus)
            : undefined,
        };
        expect(() => catalogFeedInfoSchema.parse(feedInfo)).not.toThrow();
      }
    }

    expect(bqg.catalogs?.length).toBe(3);
    expect(biquge365.catalogs?.length).toBe(9);
    expect(d8zw.catalogs?.length).toBe(2);
    expect(xbiqugeInfo.catalogs?.length).toBe(2);
    expect(fsshu.catalogs?.length).toBe(2);
    expect(suduguu.catalogs?.length).toBe(2);
    expect(shuhaige.catalogs?.length).toBe(11);

    // biquge365 sort-* feeds must use /sort/<id>_1/ URLs and never have full-1..full-7
    const b365SortFeeds = biquge365.catalogs!.filter((f) => f.key.startsWith('sort-'));
    expect(b365SortFeeds).toHaveLength(8);
    for (const feed of b365SortFeeds) {
      expect(feed.url).toMatch(/\/sort\/\d+_1\/$/);
      expect(feed.next).toBe('.page a');
      expect(feed.nextText).toBe('下页');
    }
    expect(biquge365.catalogs!.some((f) => /^full-\d+$/.test(f.key))).toBe(false);
    const b365Full = getFeed(biquge365, 'full');
    expect(b365Full.tier).toBe(3);
    expect(b365Full.defaultCategory).toBeUndefined();
    expect(b365Full.defaultStatus).toBe('完结');
    expect(b365Full.maxPages).toBe(8);

    // Mirror sources must always use active+li pagination, never »
    for (const mirror of [d8zw, xbiqugeInfo, fsshu]) {
      for (const feed of mirror.catalogs!) {
        expect(feed.next).toBe(
          'ul.pagination li.page-item.active + li.page-item > a.page-link',
        );
        expect(feed.nextText).toBeUndefined();
      }
    }
  });

  it('parses catalog DTO input defaults properly', () => {
    expect(startCatalogCrawlInputSchema.parse({})).toEqual({
      maxTier: 2,
      autoEnqueue: true,
    });
    expect(updateCatalogCrawlInputSchema.parse({ status: 'paused', resetCursor: true })).toEqual({
      status: 'paused',
      resetCursor: true,
    });
    expect(catalogEntryListQuerySchema.parse({})).toEqual({
      page: 1,
      pageSize: 50,
    });
  });
});

describe('parseCatalogPage', () => {
  it('parses suduguu catalog list, cleans author, deduplicates URLs, and finds 下一页', () => {
    const feed = getFeed(suduguu, 'wanjie');
    const html = `
      <div class="container">
        <div class="item">
          <div class="itemtxt">
            <h3><a href="/book/1001/">凡人修仙传</a></h3>
            <p><span>已完结</span><span>仙侠修真</span></p>
            <p><a href="/author/wangyu/">作者：忘语</a></p>
            <ul><li><a href="/book/1001/2446.html">第二千四百四十六章 飞升仙界</a></li></ul>
          </div>
        </div>
        <div class="item">
          <div class="itemtxt">
            <h3><a href="/book/1001/">凡人修仙传</a></h3>
            <p><span>已完结</span><span>仙侠修真</span></p>
            <p><a href="/author/wangyu/">作者：忘语</a></p>
          </div>
        </div>
        <div class="item">
          <div class="itemtxt">
            <h3><a href="/book/1002/">诡秘之主</a></h3>
            <p><span>完本</span><span>玄幻</span></p>
            <p><a href="/author/cuttlefish/">爱潜水的乌贼</a></p>
            <ul><li><a href="/book/1002/1432.html">终章</a></li></ul>
          </div>
        </div>
      </div>
      <div class="page">
        <a href="/wanjie/1.html">上一页</a>
        <a href="/wanjie/2.html">下一页</a>
      </div>
    `;

    const parsed = parseCatalogPage(
      html,
      'https://www.suduguu.com/wanjie/',
      feed,
      suduguu,
    );

    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toEqual({
      sourceId: 'suduguu',
      sourceName: '速读谷',
      feedKey: 'wanjie',
      tier: 1,
      title: '凡人修仙传',
      author: '忘语',
      url: 'https://www.suduguu.com/book/1001/',
      normTitle: '凡人修仙传',
      normAuthor: '忘语',
      rawCategory: '仙侠修真',
      category: '仙侠修真',
      rawStatus: '已完结',
      serialStatus: 'completed',
      latestChapter: '第二千四百四十六章 飞升仙界',
    });
    expect(parsed.items[1].title).toBe('诡秘之主');
    expect(parsed.items[1].category).toBe('玄幻奇幻');
    expect(parsed.items[1].serialStatus).toBe('completed');
    expect(parsed.nextPageUrl).toBe('https://www.suduguu.com/wanjie/2.html');
  });

  it('parses shuhaige rank list (skipping header li) and shuku completed dl list', () => {
    const rankFeed = getFeed(shuhaige, 'allvisit');
    const rankHtml = `
      <div class="novelslist2">
        <ul>
          <li><span class="s1">类别</span><span class="s2">书名</span><span class="s3">最新</span><span class="s4">作者</span><span class="s6">状态</span></li>
          <li>
            <span class="s1">[玄幻小说]</span>
            <span class="s2"><a href="/12345/">宿命之环</a></span>
            <span class="s3"><a href="/12345/999.html">第1180章 终局</a></span>
            <span class="s4">爱潜水的乌贼</span>
            <span class="s6">连载中</span>
          </li>
        </ul>
      </div>
      <div id="pagelink">
        <a href="/allvisit/1.html">1</a>
        <a href="/allvisit/2.html">下一页</a>
      </div>
    `;

    const rankParsed = parseCatalogPage(
      rankHtml,
      'https://www.shuhaige.net/allvisit/',
      rankFeed,
      shuhaige,
    );
    expect(rankParsed.items).toHaveLength(1);
    expect(rankParsed.items[0]).toMatchObject({
      sourceId: 'shuhaige',
      feedKey: 'allvisit',
      tier: 1,
      title: '宿命之环',
      author: '爱潜水的乌贼',
      url: 'https://www.shuhaige.net/12345/',
      rawCategory: '玄幻小说',
      category: '玄幻奇幻',
      rawStatus: '连载中',
      serialStatus: 'ongoing',
      latestChapter: '第1180章 终局',
    });
    expect(rankParsed.nextPageUrl).toBe('https://www.shuhaige.net/allvisit/2.html');

    const shukuFeed = getFeed(shuhaige, 'shuku-xuanhuan');
    const shukuHtml = `
      <div class="novelslist2">
        <dl>
          <dt><a href="/88888/"><img src="/cover.jpg" /></a></dt>
          <dd><h3><a href="/88888/">斗破苍穹</a></h3></dd>
          <dd class="book_other">作者：<span>天蚕土豆</span>状态：<span>完结</span></dd>
          <dd class="book_des">简介文本</dd>
          <dd class="book_other">最新：<a href="/88888/1648.html">大结局</a></dd>
        </dl>
      </div>
      <div id="pagelink">
        <a href="/shuku/allvisit_1_2_2.html">下一页</a>
      </div>
    `;

    const shukuParsed = parseCatalogPage(
      shukuHtml,
      'https://www.shuhaige.net/shuku/allvisit_1_2_1.html',
      shukuFeed,
      shuhaige,
    );
    expect(shukuParsed.items).toHaveLength(1);
    expect(shukuParsed.items[0]).toMatchObject({
      feedKey: 'shuku-xuanhuan',
      tier: 2,
      title: '斗破苍穹',
      author: '天蚕土豆',
      url: 'https://www.shuhaige.net/88888/',
      rawCategory: '玄幻奇幻',
      category: '玄幻奇幻',
      rawStatus: '完结',
      serialStatus: 'completed',
      latestChapter: '大结局',
    });
    expect(shukuParsed.nextPageUrl).toBe(
      'https://www.shuhaige.net/shuku/allvisit_1_2_2.html',
    );
  });

  it('parses bqg-info table with @title anti-truncation and fallback to text', () => {
    const feed = getFeed(bqg, 'quanben');
    const html = `
      <table class="table">
        <tbody>
          <tr>
            <th>类别</th><th>书名</th><th>最新章节</th><th>作者</th><th>字数</th><th>更新</th><th>状态</th>
          </tr>
          <tr>
            <td>都市</td>
            <td><a href="/book/555/" title="重回1988从倒卖国库券开始发家致富">重回1988从倒卖...</a></td>
            <td><a href="/book/555/800.html">第800章 完结感言</a></td>
            <td>作者：老司机</td>
            <td>200万</td>
            <td>2026-01-01</td>
            <td>完结</td>
          </tr>
          <tr>
            <td>科幻</td>
            <td><a href="/book/556/" title="">三体</a></td>
            <td><a href="/book/556/100.html">死神永生</a></td>
            <td>刘慈欣</td>
            <td>90万</td>
            <td>2026-01-02</td>
            <td>全本</td>
          </tr>
        </tbody>
      </table>
      <div id="pagelink">
        <a href="/quanben/sort/1.html">&lt;&lt;</a>
        <a href="/quanben/sort/2.html">&gt;&gt;</a>
      </div>
    `;

    const parsed = parseCatalogPage(
      html,
      'https://www.bqg.info/quanben/sort/',
      feed,
      bqg,
    );
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toMatchObject({
      title: '重回1988从倒卖国库券开始发家致富',
      author: '老司机',
      url: 'https://www.bqg.info/book/555/',
      category: '都市现实',
      serialStatus: 'completed',
      latestChapter: '第800章 完结感言',
    });
    expect(parsed.items[1]).toMatchObject({
      title: '三体',
      author: '刘慈欣',
      url: 'https://www.bqg.info/book/556/',
      category: '科幻未来',
      serialStatus: 'completed',
    });
    expect(parsed.nextPageUrl).toBe('https://www.bqg.info/quanben/sort/2.html');
  });

  it('parses biquge365 with @title + nameClean and 下页 pagination', () => {
    const fullFeed = getFeed(biquge365, 'full');
    const html = `
      <ul class="gengxin">
        <li>
          <span class="name"><a href="/book/49611/" title="《完美世界》文章列表">完美世界...</a></span>
          <span class="jie"><a href="/book/49611/2015.html">第2015章 独断万古</a></span>
          <span class="zuo">辰东</span>
        </li>
        <li>
          <span class="name"><a href="/book/49612/">遮天</a></span>
          <span class="jie"><a href="/book/49612/1822.html">终章</a></span>
          <span class="zuo">辰东</span>
        </li>
      </ul>
      <div class="page">
        <a href="/sort/1_1/">上页</a>
        <a href="/sort/1_2/">下页</a>
      </div>
    `;

    const fullParsed = parseCatalogPage(
      html,
      'https://www.biquge365.net/full/',
      fullFeed,
      biquge365,
    );
    expect(fullParsed.items).toHaveLength(2);
    expect(fullParsed.items[0]).toMatchObject({
      title: '完美世界',
      normTitle: '完美世界',
      author: '辰东',
      url: 'https://www.biquge365.net/book/49611/',
      category: null,
      serialStatus: 'completed',
      latestChapter: '第2015章 独断万古',
    });
    expect(fullParsed.items[1].title).toBe('遮天');
    expect(fullParsed.nextPageUrl).toBe('https://www.biquge365.net/sort/1_2/');

    const sortFeed = getFeed(biquge365, 'sort-1');
    const sortParsed = parseCatalogPage(
      html,
      'https://www.biquge365.net/sort/1_1/',
      sortFeed,
      biquge365,
    );
    expect(sortParsed.items[0].category).toBe('玄幻奇幻');
    expect(sortParsed.items[0].serialStatus).toBe('unknown');
    expect(sortParsed.nextPageUrl).toBe('https://www.biquge365.net/sort/1_2/');
  });

  it('parses d8zw with categoryExtract, active+li pager, and ignores javascript:/self links', () => {
    const feed = getFeed(d8zw, 'top');
    const html = `
      <div class="box hot">
        <dl>
          <dd><h3><a href="/12/345/">[修真] 仙逆</a></h3></dd>
          <dd>作者：<span>耳根</span></dd>
          <dd>状态：已完结</dd>
          <dd>简介：顺为凡，逆则仙</dd>
          <dd>最新：<a href="/12/345/2088.html">第2088章 踏天</a></dd>
        </dl>
        <dl>
          <dd><h3><a href="/12/346/">无分类前缀的书</a></h3></dd>
          <dd>作者：<span>某作者</span></dd>
          <dd>状态：连载中</dd>
          <dd>简介</dd>
          <dd>最新：<a href="/12/346/10.html">第十章</a></dd>
        </dl>
        <dl>
          <dd><h3><a href="javascript:void(0)">[玄幻] 广告占位</a></h3></dd>
          <dd>作者：<span>广告</span></dd>
        </dl>
      </div>
      <ul class="pagination">
        <li class="page-item active"><a class="page-link" href="/top/1.html">1</a></li>
        <li class="page-item"><a class="page-link" href="/top/2.html">2</a></li>
        <li class="page-item"><a class="page-link" href="/top/720.html">»</a></li>
      </ul>
    `;

    const parsed = parseCatalogPage(
      html,
      'https://www.d8zw.com/top/1.html',
      feed,
      d8zw,
    );
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toEqual({
      sourceId: 'd8zw',
      sourceName: '第八中文网',
      feedKey: 'top',
      tier: 1,
      title: '仙逆',
      author: '耳根',
      url: 'https://www.d8zw.com/12/345/',
      normTitle: '仙逆',
      normAuthor: '耳根',
      rawCategory: '修真',
      category: '仙侠修真',
      rawStatus: '已完结',
      serialStatus: 'completed',
      latestChapter: '第2088章 踏天',
    });
    expect(parsed.items[1]).toMatchObject({
      title: '无分类前缀的书',
      rawCategory: null,
      category: null,
      rawStatus: '连载中',
      serialStatus: 'ongoing',
    });
    expect(parsed.nextPageUrl).toBe('https://www.d8zw.com/top/2.html');

    // Last page: active + li points to javascript:void(0) -> nextPageUrl must be null
    const lastPageHtml = `
      <div class="box hot">
        <dl>
          <dd><h3><a href="/12/345/">[修真] 仙逆</a></h3></dd>
          <dd>作者：<span>耳根</span></dd>
          <dd>状态：已完结</dd>
        </dl>
      </div>
      <ul class="pagination">
        <li class="page-item active"><a class="page-link" href="/top/720.html">720</a></li>
        <li class="page-item disabled"><a class="page-link" href="javascript:void(0)">下一页</a></li>
      </ul>
    `;
    const lastParsed = parseCatalogPage(
      lastPageHtml,
      'https://www.d8zw.com/top/720.html',
      feed,
      d8zw,
    );
    expect(lastParsed.nextPageUrl).toBeNull();

    // Self-referential next link -> nextPageUrl must be null
    const selfPageHtml = `
      <div class="box hot"></div>
      <ul class="pagination">
        <li class="page-item active"><a class="page-link" href="/top/720.html">720</a></li>
        <li class="page-item"><a class="page-link" href="/top/720.html">»</a></li>
      </ul>
    `;
    const selfParsed = parseCatalogPage(
      selfPageHtml,
      'https://www.d8zw.com/top/720.html',
      feed,
      d8zw,
    );
    expect(selfParsed.nextPageUrl).toBeNull();
  });
});

describe('fetchCatalogPage', () => {
  it('fetches default feed URL and explicit cursor URL via mock transport', async () => {
    const source: SourceRule = { ...d8zw, delay: 0, retries: 0 };
    const feed = getFeed(source, 'top');
    const requested: Array<{ url: string; referer?: string }> = [];

    const transport: RawHttpTransport = async (req) => {
      requested.push({ url: req.url, referer: req.headers['Referer'] });
      if (req.url === 'https://www.d8zw.com/top/') {
        return htmlResponse(`
          <div class="box hot">
            <dl>
              <dd><h3><a href="/1/10/">[玄幻] 诡秘之主</a></h3></dd>
              <dd>作者：<span>爱潜水的乌贼</span></dd>
              <dd>状态：已完结</dd>
            </dl>
          </div>
          <ul class="pagination">
            <li class="page-item active"><a class="page-link" href="/top/">1</a></li>
            <li class="page-item"><a class="page-link" href="/top/2.html">2</a></li>
          </ul>
        `);
      }
      if (req.url === 'https://www.d8zw.com/top/2.html') {
        return htmlResponse(`
          <div class="box hot">
            <dl>
              <dd><h3><a href="/1/11/">[仙侠] 一念永恒</a></h3></dd>
              <dd>作者：<span>耳根</span></dd>
              <dd>状态：完结</dd>
            </dl>
          </div>
          <ul class="pagination">
            <li class="page-item active"><a class="page-link" href="/top/2.html">2</a></li>
          </ul>
        `);
      }
      throw new Error(`Unexpected URL: ${req.url}`);
    };

    const page1 = await fetchCatalogPage(source, feed, undefined, { transport });
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0].title).toBe('诡秘之主');
    expect(page1.nextPageUrl).toBe('https://www.d8zw.com/top/2.html');

    const page2 = await fetchCatalogPage(source, feed, page1.nextPageUrl!, {
      transport,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0].title).toBe('一念永恒');
    expect(page2.nextPageUrl).toBeNull();

    expect(requested).toEqual([
      { url: 'https://www.d8zw.com/top/', referer: 'https://www.d8zw.com/' },
      { url: 'https://www.d8zw.com/top/2.html', referer: 'https://www.d8zw.com/' },
    ]);
  });

  it('aborts immediately when signal is already aborted', async () => {
    const source: SourceRule = { ...bqg, delay: 0, retries: 0 };
    const feed = getFeed(source, 'rank');
    const controller = new AbortController();
    controller.abort();

    let called = false;
    const transport: RawHttpTransport = async () => {
      called = true;
      return htmlResponse('');
    };

    await expect(
      fetchCatalogPage(source, feed, undefined, {
        transport,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(called).toBe(false);
  });
});
