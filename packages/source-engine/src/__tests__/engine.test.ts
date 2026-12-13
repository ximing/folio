import { sourceSearchResponseSchema } from '@folio/dto';
import { describe, expect, it } from 'vitest';
import {
  assembleTxtWithChapters,
  downloadBook,
  fetchBookToc,
  searchSources,
  type BookTocResult,
  type DownloadedChapter,
  type DownloadProgress,
} from '../engine.js';
import {
  ChapterMissingError,
  SourceRateLimitedError,
  type RawHttpTransport,
} from '../http-client.js';
import { getSourceById, loadSources, type SourceRule } from '../rules.js';

const allBuiltin = loadSources();
const bqg = getSourceById(allBuiltin, 'bqg-info')!;
const d8zw = getSourceById(allBuiltin, 'd8zw')!;
const shuhaige = getSourceById(allBuiltin, 'shuhaige')!;
const suduguu = getSourceById(allBuiltin, 'suduguu')!;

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
        ...d8zw.search!,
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
      [healthySource, failing404Source, failing502Source, disabledSource, shuhaige],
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

  it('reuses prefetchedToc and existingChapters, emits onChapterResult, and exposes metadata fields', async () => {
    const source: SourceRule = {
      ...bqg,
      delay: 0,
      retries: 0,
      concurrency: 1,
    };

    const requestedUrls: string[] = [];
    const transport: RawHttpTransport = async (req) => {
      requestedUrls.push(req.url);
      if (req.url === 'https://www.bqg.info/read/9/101.html') {
        return htmlResponse(`
          <h1 class="readTitle">第二章 补抓</h1>
          <div id="booktxt"><p>第二章正文。</p></div>
        `);
      }
      if (req.url === 'https://www.bqg.info/read/9/102.html') {
        return htmlResponse('Missing chapter', 404);
      }
      throw new Error(`Unexpected URL fetch: ${req.url}`);
    };

    const prefetchedToc: BookTocResult = {
      title: '仙逆',
      author: '耳根',
      description: '修仙大作',
      category: '仙侠修真',
      rawCategory: '修真小说',
      serialStatus: 'completed',
      coverUrl: 'https://www.bqg.info/cover/9.jpg',
      tocUrl: 'https://www.bqg.info/book/9/',
      chapters: [
        { title: '第一章 已缓存', url: 'https://www.bqg.info/read/9/100.html' },
        { title: '第二章 补抓', url: 'https://www.bqg.info/read/9/101.html' },
        { title: '第三章 失败', url: 'https://www.bqg.info/read/9/102.html' },
      ],
    };

    const existingChapters = new Map<number, DownloadedChapter>([
      [
        0,
        {
          index: 0,
          title: '第一章 已缓存',
          url: 'https://www.bqg.info/read/9/100.html',
          content: '缓存的第一章正文。',
          status: 'fetched',
        },
      ],
      [
        1,
        {
          index: 1,
          title: '第二章 补抓',
          url: 'https://www.bqg.info/read/9/101.html',
          content: '',
          status: 'failed',
          error: 'previous timeout',
        },
      ],
    ]);

    const chapterEvents: DownloadedChapter[] = [];

    const result = await downloadBook(source, 'https://www.bqg.info/book/9/', {
      concurrency: 1,
      delay: 0,
      transport,
      prefetchedToc,
      existingChapters,
      onChapterResult: (ch) => {
        chapterEvents.push({ ...ch });
      },
    });

    // TOC URL and already-fetched chapter 0 were never requested over HTTP
    expect(requestedUrls).toEqual([
      'https://www.bqg.info/read/9/101.html',
      'https://www.bqg.info/read/9/102.html',
    ]);
    expect(result.category).toBe('仙侠修真');
    expect(result.rawCategory).toBe('修真小说');
    expect(result.serialStatus).toBe('completed');
    expect(result.coverUrl).toBe('https://www.bqg.info/cover/9.jpg');
    expect(result.fetchedChapters).toBe(2);
    expect(result.failedChapters).toBe(1);
    expect(result.chapters[0].content).toBe('缓存的第一章正文。');
    expect(result.chapters[1].content).toBe('第二章正文。');
    expect(result.chapters[2].status).toBe('failed');

    // onChapterResult fired for newly fetched and newly failed chapters
    expect(chapterEvents.map((c) => [c.index, c.status])).toEqual([
      [1, 'fetched'],
      [2, 'failed'],
    ]);
  });

  it('aborts early with SourceRateLimitedError after maxConsecutiveFailures', async () => {
    const source: SourceRule = {
      ...bqg,
      delay: 0,
      retries: 0,
      concurrency: 1,
    };

    let fetchCount = 0;
    const transport: RawHttpTransport = async () => {
      fetchCount += 1;
      return htmlResponse('Too Many Requests', 429);
    };

    const prefetchedToc: BookTocResult = {
      title: '仙逆',
      author: '耳根',
      description: '',
      category: null,
      rawCategory: null,
      serialStatus: 'unknown',
      coverUrl: null,
      tocUrl: 'https://www.bqg.info/book/9/',
      chapters: Array.from({ length: 10 }, (_, idx) => ({
        title: `第${idx + 1}章`,
        url: `https://www.bqg.info/read/9/${100 + idx}.html`,
      })),
    };

    const checkpointed: DownloadedChapter[] = [];

    await expect(
      downloadBook(source, 'https://www.bqg.info/book/9/', {
        concurrency: 1,
        delay: 0,
        transport,
        prefetchedToc,
        maxConsecutiveFailures: 3,
        onChapterResult: (ch) => {
          checkpointed.push(ch);
        },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SourceRateLimitedError &&
        err.consecutiveFailures === 3 &&
        err.statusCode === 429,
    );

    expect(fetchCount).toBe(3);
    expect(checkpointed).toHaveLength(3);
  });

  it('assembles exact UTF-8 byte offsets, survives fake inner chapter headings, and re-cleans cached homoglyph watermarks', () => {
    const chapters: DownloadedChapter[] = [
      {
        index: 0,
        title: '第1章 楔子 一块黑布',
        url: 'https://www.bqg.info/read/1/1.html',
        content:
          '范闲翻开书页，里面赫然写着：\r\n\r\n第一章 故事会\r\n\r\nⒷ ℚ ⓖ.𝙄n f 𝙊\r\n\r\n真正的正文继续。',
        status: 'fetched',
      },
      {
        index: 1,
        title: '第2章 失败章节',
        url: 'https://www.bqg.info/read/1/2.html',
        content: '',
        status: 'failed',
        error: 'timeout',
      },
      {
        index: 2,
        title: '第3章 京都风起',
        url: 'https://www.bqg.info/read/1/3.html',
        content: '第二章 假标题在正文里\n\n最新网址：𝐁 𝑸 𝙂.🅘n f o\n\n马车驶入城门。',
        status: 'fetched',
      },
    ];

    const assembled = assembleTxtWithChapters('庆余年', '猫腻', chapters, bqg);

    expect(assembled.chapters).toHaveLength(2);
    expect(assembled.txtContent).not.toContain('\r');
    expect(assembled.txtContent).not.toContain('Ⓑ');
    expect(assembled.txtContent).not.toContain('𝐁');

    const utf8 = Buffer.from(assembled.txtContent, 'utf8');
    expect(assembled.chapters[0].chapterIndex).toBe(0);
    expect(assembled.chapters[0].title).toBe('第1章 楔子 一块黑布');
    expect(
      utf8
        .subarray(
          assembled.chapters[0].byteOffset,
          assembled.chapters[0].byteOffset + assembled.chapters[0].byteLength,
        )
        .toString('utf8'),
    ).toBe('第1章 楔子 一块黑布\n\n范闲翻开书页，里面赫然写着：\n\n第一章 故事会\n\n真正的正文继续。');

    expect(assembled.chapters[1].chapterIndex).toBe(1);
    expect(assembled.chapters[1].title).toBe('第3章 京都风起');
    expect(
      utf8
        .subarray(
          assembled.chapters[1].byteOffset,
          assembled.chapters[1].byteOffset + assembled.chapters[1].byteLength,
        )
        .toString('utf8'),
    ).toBe('第3章 京都风起\n\n第二章 假标题在正文里\n\n马车驶入城门。');
  });

  it('keeps page-1 chapter title on paginated suduguu chapters and cleans cached pagination suffixes on assembly', async () => {
    const source: SourceRule = { ...suduguu, delay: 0, retries: 0, concurrency: 1 };
    const transport: RawHttpTransport = async (req) => {
      if (req.url === 'https://www.suduguu.com/book/88/100.html') {
        return htmlResponse(`
          <div class="submenu"><h1>庆余年 > 第1章 楔子 一块黑布</h1></div>
          <div class="con"><p>第一页正文。</p></div>
          <div class="prenext">
            <span><a href="99.html">上一章</a></span>
            <span><a href="100-2.html">下一页</a></span>
          </div>
        `);
      }
      if (req.url === 'https://www.suduguu.com/book/88/100-2.html') {
        return htmlResponse(`
          <div class="submenu"><h1>庆余年 > 第1章 楔子 一块黑布(2)</h1></div>
          <div class="con"><p>第二页正文。</p></div>
          <div class="prenext">
            <span><a href="100.html">上一页</a></span>
            <span><a href="101.html">下一章</a></span>
          </div>
        `);
      }
      return htmlResponse('Not found', 404);
    };

    const prefetchedToc: BookTocResult = {
      title: '庆余年',
      author: '猫腻',
      description: '',
      category: '历史军事',
      rawCategory: '历史',
      serialStatus: 'completed',
      coverUrl: null,
      tocUrl: 'https://www.suduguu.com/book/88/',
      chapters: [
        { title: '第1章 楔子 一块黑布', url: 'https://www.suduguu.com/book/88/100.html' },
        { title: '第2章 旧缓存章节', url: 'https://www.suduguu.com/book/88/101.html' },
      ],
    };

    const existingChapters = new Map<number, DownloadedChapter>([
      [
        1,
        {
          index: 1,
          title: '第2章 旧缓存章节（2）',
          url: 'https://www.suduguu.com/book/88/101.html',
          content: '旧缓存章节正文。',
          status: 'fetched',
        },
      ],
    ]);

    const result = await downloadBook(source, 'https://www.suduguu.com/book/88/', {
      delay: 0,
      transport,
      prefetchedToc,
      existingChapters,
    });

    expect(result.chapters[0].title).toBe('第1章 楔子 一块黑布');
    expect(result.assembledChapters).toHaveLength(2);
    expect(result.assembledChapters![0].title).toBe('第1章 楔子 一块黑布');
    expect(result.assembledChapters![1].title).toBe('第2章 旧缓存章节');

    const buf = Buffer.from(result.txtContent, 'utf8');
    expect(
      buf
        .subarray(
          result.assembledChapters![0].byteOffset,
          result.assembledChapters![0].byteOffset + result.assembledChapters![0].byteLength,
        )
        .toString('utf8'),
    ).toBe('第1章 楔子 一块黑布\n\n第一页正文。\n\n第二页正文。');
  });

  it('does not abort with SourceRateLimitedError on 15 consecutive missing chapters and marks them permanent', async () => {
    const source: SourceRule = {
      ...bqg,
      delay: 0,
      retries: 0,
      concurrency: 1,
    };

    const prefetchedToc: BookTocResult = {
      title: '深海余烬',
      author: '远瞳',
      description: '',
      category: '科幻未来',
      rawCategory: '科幻',
      serialStatus: 'completed',
      coverUrl: null,
      tocUrl: 'https://www.bqg.info/book/777/',
      chapters: Array.from({ length: 30 }, (_, idx) => ({
        title: `第${idx + 1}章`,
        url: `https://www.bqg.info/read/777/${idx + 1}.html`,
      })),
    };

    // Chapters 1..15 are upstream missing holes on HTTP 200; chapters 16..30 are intact!
    const transport: RawHttpTransport = async (req) => {
      const m = /\/(\d+)\.html$/.exec(req.url);
      const num = m ? Number(m[1]) : 0;
      if (num >= 1 && num <= 15) {
        return htmlResponse(`
          <h1 class="readTitle">第${num}章</h1>
          <div id="booktxt">章节内容缺失或章节不存在！请稍后重新尝试！</div>
        `);
      }
      return htmlResponse(`
        <h1 class="readTitle">第${num}章</h1>
        <div id="booktxt"><p>第${num}章完整正文内容。</p></div>
      `);
    };

    const result = await downloadBook(source, 'https://www.bqg.info/book/777/', {
      concurrency: 1,
      delay: 0,
      transport,
      prefetchedToc,
      maxConsecutiveFailures: 5, // Lower than 15, proving missing chapters do NOT trip transient limit!
    });

    expect(result.totalChapters).toBe(30);
    expect(result.fetchedChapters).toBe(15);
    expect(result.failedChapters).toBe(15);
    for (let i = 0; i < 15; i += 1) {
      expect(result.chapters[i]?.status).toBe('failed');
      expect(result.chapters[i]?.permanent).toBe(true);
    }
    for (let i = 15; i < 30; i += 1) {
      expect(result.chapters[i]?.status).toBe('fetched');
      expect(result.chapters[i]?.content).toContain(`第${i + 1}章完整正文内容`);
    }
  });

  it('aborts with ChapterMissingError when maxConsecutiveMissingFailures is exceeded', async () => {
    const source: SourceRule = {
      ...bqg,
      delay: 0,
      retries: 0,
      concurrency: 1,
    };

    const prefetchedToc: BookTocResult = {
      title: '全空书',
      author: '作者',
      description: '',
      category: null,
      rawCategory: null,
      serialStatus: 'unknown',
      coverUrl: null,
      tocUrl: 'https://www.bqg.info/book/888/',
      chapters: Array.from({ length: 10 }, (_, idx) => ({
        title: `第${idx + 1}章`,
        url: `https://www.bqg.info/read/888/${idx + 1}.html`,
      })),
    };

    const transport: RawHttpTransport = async () =>
      htmlResponse(`
        <h1 class="readTitle">空章</h1>
        <div id="booktxt">内容正在获取中，稍候重试</div>
      `);

    await expect(
      downloadBook(source, 'https://www.bqg.info/book/888/', {
        concurrency: 1,
        delay: 0,
        transport,
        prefetchedToc,
        maxConsecutiveMissingFailures: 4,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof ChapterMissingError);
  });
});
