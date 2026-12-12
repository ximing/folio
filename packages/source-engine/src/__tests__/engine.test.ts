import { sourceSearchResponseSchema } from '@folio/dto';
import { describe, expect, it } from 'vitest';
import {
  downloadBook,
  fetchBookToc,
  searchSources,
  type DownloadProgress,
} from '../engine.js';
import type { RawHttpTransport } from '../http-client.js';
import { getSourceById, loadSources, type SourceRule } from '../rules.js';

const allBuiltin = loadSources();
const bqg = getSourceById(allBuiltin, 'bqg-info')!;
const d8zw = getSourceById(allBuiltin, 'd8zw')!;

function htmlResponse(html: string, status = 200) {
  return {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(html, 'utf-8'),
  };
}

describe('engine', () => {
  it('isolates failing/404 sources in searchSources while returning healthy results', async () => {
    const healthySource: SourceRule = { ...bqg, delay: 0, retries: 0 };
    const failing404Source: SourceRule = {
      ...d8zw,
      id: 'bad-404',
      name: '坏源404',
      delay: 0,
      retries: 1,
    };
    const failing502Source: SourceRule = {
      ...d8zw,
      id: 'bad-502',
      name: '坏源502',
      delay: 0,
      retries: 0,
      search: {
        ...d8zw.search,
        url: 'https://bad502.example.com/search?q={keyword}',
      },
    };
    const disabledSource: SourceRule = {
      ...bqg,
      id: 'disabled-source',
      enabled: false,
    };

    const transport: RawHttpTransport = async (req) => {
      if (req.url.includes('bqg.info')) {
        return htmlResponse(`
          <div class="book-coverlist"><h4><a href="/book/1/">仙逆</a></h4></div>
          <div class="book-coverlist"><h4><a href="/book/2/">仙逆外传</a></h4></div>
        `);
      }
      if (req.url.includes('d8zw.com')) {
        return htmlResponse('Not found', 404);
      }
      if (req.url.includes('bad502.example.com')) {
        return htmlResponse('Bad Gateway', 502);
      }
      throw new Error(`Unexpected URL: ${req.url}`);
    };

    const res = await searchSources(
      [healthySource, failing404Source, failing502Source, disabledSource],
      '仙逆',
      { transport },
    );

    expect(() => sourceSearchResponseSchema.parse(res)).not.toThrow();
    expect(res.keyword).toBe('仙逆');
    expect(res.results).toHaveLength(2);
    expect(res.results[0].sourceId).toBe('bqg-info');
    expect(res.results[0].title).toBe('仙逆');
    expect(res.errors).toHaveLength(2);
    expect(res.errors.map((e) => e.sourceId).sort()).toEqual([
      'bad-404',
      'bad-502',
    ]);
  });

  it('fetches paginated TOC with cycle guard and maxTocPages limit', async () => {
    const source: SourceRule = { ...d8zw, delay: 0, retries: 0 };
    let requests = 0;

    const transport: RawHttpTransport = async (req) => {
      requests += 1;
      if (req.url === 'https://www.d8zw.com/12/34/') {
        return htmlResponse(`
          <meta property="og:novel:book_name" content="仙逆" />
          <meta property="og:novel:author" content="耳根" />
          <div id="intro_pc">简介</div>
        `);
      }
      if (req.url === 'https://www.d8zw.com/12/34/index_1.html') {
        return htmlResponse(`
          <div class="book_list2"><ul>
            <li><a href="/12/34/1.html">第一章</a></li>
            <li><a href="/12/34/2.html">第二章</a></li>
          </ul></div>
          <ul class="pagination">
            <li class="page-item active"><a href="index_1.html">1</a></li>
            <li class="page-item"><a href="index_2.html">2</a></li>
          </ul>
        `);
      }
      if (req.url === 'https://www.d8zw.com/12/34/index_2.html') {
        // Points back to index_1.html to test cycle guard!
        return htmlResponse(`
          <div class="book_list2"><ul>
            <li><a href="/12/34/2.html">第二章</a></li>
            <li><a href="/12/34/3.html">第三章</a></li>
          </ul></div>
          <ul class="pagination">
            <li class="page-item active"><a href="index_2.html">2</a></li>
            <li class="page-item"><a href="index_1.html">1</a></li>
          </ul>
        `);
      }
      return htmlResponse('not found', 404);
    };

    const toc = await fetchBookToc(source, 'https://www.d8zw.com/12/34/', {
      transport,
    });

    expect(toc.title).toBe('仙逆');
    expect(toc.author).toBe('耳根');
    expect(toc.description).toBe('简介');
    expect(toc.chapters).toEqual([
      { title: '第一章', url: 'https://www.d8zw.com/12/34/1.html' },
      { title: '第二章', url: 'https://www.d8zw.com/12/34/2.html' },
      { title: '第三章', url: 'https://www.d8zw.com/12/34/3.html' },
    ]);
    // 1 detail page + 2 TOC pages (cycle prevented revisiting index_1.html)
    expect(requests).toBe(3);
  });

  it('downloads book end-to-end with multi-page chapters, progress callbacks, single-chapter failure resilience, and maxChapters', async () => {
    const source: SourceRule = {
      ...bqg,
      delay: 0,
      retries: 0,
      concurrency: 2,
    };

    const transport: RawHttpTransport = async (req) => {
      switch (req.url) {
        case 'https://www.bqg.info/book/9/':
          return htmlResponse(`
            <meta property="og:novel:book_name" content="仙逆" />
            <meta property="og:novel:author" content="耳根" />
            <div id="bookIntro">修仙大作</div>
            <dl id="newlist">
              <dd><a href="/read/9/100.html">第一章 离乡</a></dd>
              <dd><a href="/read/9/101.html">第二章 失败章</a></dd>
              <dd><a href="/read/9/102.html">第三章 仙人</a></dd>
              <dd><a href="/read/9/103.html">第四章 被截断</a></dd>
            </dl>
          `);
        case 'https://www.bqg.info/read/9/100.html':
          return htmlResponse(`
            <h1 class="readTitle">第一章 离乡</h1>
            <div id="booktxt">
              <p>[笔趣阁信息] 广告行</p>
              <p>第一页正文。</p>
            </div>
            <a id="linkNext" href="/read/9/100_2.html">下一页</a>
          `);
        case 'https://www.bqg.info/read/9/100_2.html':
          return htmlResponse(`
            <h1 class="readTitle">第一章 离乡</h1>
            <div id="booktxt">
              <p>第二页正文。</p>
            </div>
            <a id="linkNext" href="/read/9/101.html">下一章</a>
          `);
        case 'https://www.bqg.info/read/9/101.html':
          return htmlResponse('Missing chapter', 404);
        case 'https://www.bqg.info/read/9/102.html':
          return htmlResponse(`
            <h1 class="readTitle">第三章 仙人</h1>
            <div id="booktxt">
              <p>第三章正文。</p>
            </div>
          `);
        default:
          return htmlResponse('Unexpected', 404);
      }
    };

    const progressEvents: DownloadProgress[] = [];

    const result = await downloadBook(source, 'https://www.bqg.info/book/9/', {
      maxChapters: 3,
      concurrency: 2,
      delay: 0,
      transport,
      onProgress: async (p) => {
        progressEvents.push({ ...p });
      },
    });

    expect(result.title).toBe('仙逆');
    expect(result.author).toBe('耳根');
    expect(result.description).toBe('修仙大作');
    expect(result.totalChapters).toBe(3);
    expect(result.fetchedChapters).toBe(2);
    expect(result.failedChapters).toBe(1);
    expect(result.chapters).toHaveLength(3);
    expect(result.chapters[0].status).toBe('fetched');
    expect(result.chapters[0].content).toBe('第一页正文。\n\n第二页正文。');
    expect(result.chapters[1].status).toBe('failed');
    expect(result.chapters[1].error).toContain('404');
    expect(result.chapters[2].status).toBe('fetched');

    expect(result.txtContent).toBe(
      '书名：仙逆\n作者：耳根\n\n第一章 离乡\n\n第一页正文。\n\n第二页正文。\n\n第三章 仙人\n\n第三章正文。\n',
    );

    expect(progressEvents[0].status).toBe('fetching-toc');
    expect(progressEvents[progressEvents.length - 1].status).toBe('completed');
    expect(progressEvents[progressEvents.length - 1].fetchedChapters).toBe(2);
    expect(progressEvents[progressEvents.length - 1].failedChapters).toBe(1);
  });

  it('cancels downloadBook cleanly via AbortSignal', async () => {
    const source: SourceRule = {
      ...bqg,
      delay: 0,
      retries: 0,
      concurrency: 1,
    };
    const controller = new AbortController();
    const statuses: string[] = [];

    const transport: RawHttpTransport = async (req) => {
      if (req.url === 'https://www.bqg.info/book/9/') {
        return htmlResponse(`
          <meta property="og:novel:book_name" content="仙逆" />
          <meta property="og:novel:author" content="耳根" />
          <dl id="newlist">
            <dd><a href="/read/9/100.html">第一章</a></dd>
            <dd><a href="/read/9/101.html">第二章</a></dd>
            <dd><a href="/read/9/102.html">第三章</a></dd>
          </dl>
        `);
      }
      if (req.url === 'https://www.bqg.info/read/9/100.html') {
        return htmlResponse(`
          <h1 class="readTitle">第一章</h1>
          <div id="booktxt"><p>正文一</p></div>
        `);
      }
      // Abort while fetching chapter 2
      return new Promise((_resolve, reject) => {
        req.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
        setTimeout(() => controller.abort(), 10);
      });
    };

    await expect(
      downloadBook(source, 'https://www.bqg.info/book/9/', {
        concurrency: 1,
        delay: 0,
        signal: controller.signal,
        transport,
        onProgress: (p) => {
          statuses.push(p.status);
        },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );

    expect(statuses).toContain('fetching-toc');
    expect(statuses).toContain('downloading');
    expect(statuses[statuses.length - 1]).toBe('cancelled');
  });
});
