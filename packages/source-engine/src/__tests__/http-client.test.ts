import { gzipSync } from 'node:zlib';
import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import {
  decodeBody,
  encodeFormBody,
  getOpenCircuitSourceKeys,
  getSourceLimiter,
  HttpClient,
  resetSourceLimiters,
  SourceCircuitOpenError,
  SourceRateLimiter,
  SourceUnavailableError,
  type RawHttpTransport,
} from '../http-client.js';

describe('http-client', () => {
  it('decodes UTF-8, GBK, GB18030, and GB2312 via header, meta tag, and explicit encoding', () => {
    const sample = '<html><head><title>仙逆·耳根</title></head><body>正文内容</body></html>';

    // UTF-8 default
    expect(decodeBody(Buffer.from(sample, 'utf-8'), 'text/html; charset=utf-8')).toBe(
      sample,
    );

    // Explicit GBK
    const gbkBuf = iconv.encode(sample, 'gbk');
    expect(decodeBody(gbkBuf, 'text/html', 'gbk')).toBe(sample);

    // Auto-sniff from Content-Type header (gb2312 / gb18030)
    const gb18030Buf = iconv.encode('叐喆仙逆', 'gb18030');
    expect(decodeBody(gb18030Buf, 'text/html; charset=gb18030')).toBe('叐喆仙逆');
    expect(decodeBody(gbkBuf, 'text/html; charset=gb2312')).toBe(sample);

    // Auto-sniff from HTML <meta charset="gbk">
    const metaGbkHtml =
      '<html><head><meta charset="gbk"></head><body>第一章 离乡</body></html>';
    const metaGbkBuf = iconv.encode(metaGbkHtml, 'gbk');
    expect(decodeBody(metaGbkBuf, 'text/html')).toBe(metaGbkHtml);

    // Auto-sniff from legacy http-equiv meta tag + gzipped payload
    const legacyMeta =
      '<html><head><meta http-equiv="Content-Type" content="text/html; charset=gb2312"></head><body>第二章</body></html>';
    const gzLegacy = gzipSync(iconv.encode(legacyMeta, 'gbk'));
    expect(decodeBody(gzLegacy, 'text/html')).toBe(legacyMeta);
  });

  it('encodes form body in UTF-8 and GBK', () => {
    expect(encodeFormBody({ searchkey: '仙逆' })).toBe(
      'searchkey=%E4%BB%99%E9%80%86',
    );
    expect(encodeFormBody({ searchkey: '仙逆' }, 'gbk')).toBe(
      'searchkey=%CF%C9%C4%E6',
    );
  });

  it('retries on 502/503/429 and network errors then succeeds', async () => {
    let calls = 0;
    const transport: RawHttpTransport = async () => {
      calls += 1;
      if (calls === 1) {
        return { status: 502, headers: {} as Record<string, string>, body: Buffer.from('Bad Gateway') };
      }
      if (calls === 2) {
        throw new Error('ECONNRESET');
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: Buffer.from('仙逆', 'utf-8'),
      };
    };

    const client = new HttpClient({
      transport,
      delay: 0,
      retries: 2,
      retryDelay: 0.005,
      timeout: 2,
      budget: 5,
    });

    const text = await client.get('https://example.com/search');
    expect(text).toBe('仙逆');
    expect(calls).toBe(3);
    await client.close();
  });

  it('does NOT retry on 404', async () => {
    let calls = 0;
    const transport: RawHttpTransport = async () => {
      calls += 1;
      return { status: 404, headers: {}, body: Buffer.from('Not Found') };
    };

    const client = new HttpClient({
      transport,
      delay: 0,
      retries: 4,
      retryDelay: 0.005,
      timeout: 2,
      budget: 5,
    });

    await expect(client.get('https://example.com/missing')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SourceUnavailableError &&
        err.statusCode === 404 &&
        err.message.includes('404'),
    );
    expect(calls).toBe(1);
    await client.close();
  });

  it('stops retries when operation budget expires', async () => {
    let calls = 0;
    const transport: RawHttpTransport = async () => {
      calls += 1;
      return { status: 503, headers: {}, body: Buffer.from('Unavailable') };
    };

    const started = Date.now();
    const client = new HttpClient({
      transport,
      delay: 0,
      retries: 10,
      retryDelay: 0.12,
      timeout: 0.2,
      budget: 0.25,
    });

    await expect(client.get('https://example.com/down')).rejects.toBeInstanceOf(
      SourceUnavailableError,
    );
    expect(calls).toBeLessThan(10);
    expect(Date.now() - started).toBeLessThan(1500);
    await client.close();
  });

  it('enforces per-source delay between concurrent requests', async () => {
    const timestamps: number[] = [];
    const transport: RawHttpTransport = async () => {
      timestamps.push(Date.now());
      return { status: 200, headers: {}, body: Buffer.from('ok') };
    };

    const client = new HttpClient({
      transport,
      delay: 0.04,
      retries: 0,
      timeout: 2,
      budget: 5,
    });

    await Promise.all([
      client.get('https://example.com/1'),
      client.get('https://example.com/2'),
      client.get('https://example.com/3'),
    ]);

    expect(timestamps).toHaveLength(3);
    expect(timestamps[2] - timestamps[0]).toBeGreaterThanOrEqual(65);
    await client.close();
  });

  it('aborts immediately without retrying when AbortSignal fires', async () => {
    let calls = 0;
    const controller = new AbortController();
    const transport: RawHttpTransport = async (req) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        req.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
        setTimeout(() => controller.abort(), 15);
      });
    };

    const client = new HttpClient({
      transport,
      delay: 0,
      retries: 3,
      retryDelay: 0.01,
      timeout: 5,
      budget: 10,
    });

    await expect(
      client.get('https://example.com/slow', { signal: controller.signal }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
    expect(calls).toBe(1);
    await client.close();
  });

  it('attaches whitespace-normalized responseSnippet (<=300 chars) on HTTP 4xx/5xx errors', async () => {
    const longBody = `<html><body>\n  Rate   limit\t exceeded! ${'x'.repeat(400)}</body></html>`;
    const transport: RawHttpTransport = async () => ({
      status: 403,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: Buffer.from(longBody, 'utf-8'),
    });

    const client = new HttpClient({
      transport,
      delay: 0,
      retries: 0,
      timeout: 2,
      budget: 5,
    });

    let caught: unknown;
    try {
      await client.get('https://example.com/blocked');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SourceUnavailableError);
    const err = caught as SourceUnavailableError;
    expect(err.statusCode).toBe(403);
    expect(err.responseSnippet).toBeDefined();
    expect(err.responseSnippet?.length).toBeLessThanOrEqual(300);
    expect(err.responseSnippet).toContain('Rate limit exceeded!');
    expect(err.responseSnippet).not.toContain('\n');
    await client.close();
  });

  it('opens circuit breaker after threshold failures, cools down, and resets cleanly', () => {
    const limiter = new SourceRateLimiter('test-source', {
      jitterRatio: 0,
      circuitThreshold: 3,
      circuitCooldownMs: 60_000,
      maxBackoffMultiplier: 4,
      successesToDecay: 2,
    });

    const t0 = 1_000_000;
    expect(limiter.isCircuitOpen(t0)).toBe(false);
    expect(limiter.getBackoffMultiplier()).toBe(1);

    limiter.recordFailure({ backoff: true, now: t0 });
    expect(limiter.getBackoffMultiplier()).toBe(2);
    expect(limiter.isCircuitOpen(t0)).toBe(false);

    limiter.recordFailure({ backoff: true, now: t0 + 100 });
    expect(limiter.getBackoffMultiplier()).toBe(4);
    expect(limiter.isCircuitOpen(t0 + 100)).toBe(false);

    // 3rd consecutive failure trips circuit and caps backoff at 4x
    limiter.recordFailure({ backoff: true, now: t0 + 200 });
    expect(limiter.getBackoffMultiplier()).toBe(4);
    expect(limiter.isCircuitOpen(t0 + 200)).toBe(true);
    expect(limiter.getRetryAfterMs(t0 + 200)).toBe(60_000);

    expect(() => limiter.checkCircuit(t0 + 1000)).toThrow(SourceCircuitOpenError);

    // After cooldown expires, checkCircuit recovers
    expect(() => limiter.checkCircuit(t0 + 60_200)).not.toThrow();
    expect(limiter.isCircuitOpen(t0 + 60_200)).toBe(false);
    expect(limiter.getConsecutiveFailures()).toBe(0);

    // Consecutive successes decay backoff multiplier back down
    limiter.recordSuccess();
    expect(limiter.getBackoffMultiplier()).toBe(4);
    limiter.recordSuccess();
    expect(limiter.getBackoffMultiplier()).toBe(2);
    limiter.recordSuccess();
    limiter.recordSuccess();
    expect(limiter.getBackoffMultiplier()).toBe(1);

    // Reset clears everything
    limiter.recordFailure({ backoff: true, now: t0 });
    limiter.recordFailure({ backoff: true, now: t0 });
    limiter.recordFailure({ backoff: true, now: t0 });
    expect(limiter.isCircuitOpen(t0)).toBe(true);
    limiter.reset();
    expect(limiter.isCircuitOpen(t0)).toBe(false);
    expect(limiter.getBackoffMultiplier()).toBe(1);
    expect(limiter.getConsecutiveFailures()).toBe(0);
  });

  it('paces search requests independently via paceSearch and manages registry via getSourceLimiter/resetSourceLimiters', async () => {
    resetSourceLimiters();
    const a = getSourceLimiter('biquge365', { jitterRatio: 0 });
    const b = getSourceLimiter('biquge365');
    expect(a).toBe(b);

    const start = Date.now();
    await a.paceSearch(35);
    await a.paceSearch(35);
    expect(Date.now() - start).toBeGreaterThanOrEqual(25);

    resetSourceLimiters();
    const c = getSourceLimiter('biquge365');
    expect(c).not.toBe(a);
    resetSourceLimiters();
  });

  it('reports open circuit keys via getOpenCircuitSourceKeys and drops expired ones', () => {
    resetSourceLimiters();
    const t0 = 5_000_000;
    const mirror = getSourceLimiter('d8zw-mirror', {
      circuitThreshold: 2,
      circuitCooldownMs: 60_000,
    });
    const healthy = getSourceLimiter('bqg-info', {
      circuitThreshold: 2,
      circuitCooldownMs: 60_000,
    });

    expect(getOpenCircuitSourceKeys(t0)).toEqual([]);

    mirror.recordFailure({ backoff: true, now: t0 });
    healthy.recordFailure({ backoff: true, now: t0 });
    expect(getOpenCircuitSourceKeys(t0)).toEqual([]);

    mirror.recordFailure({ backoff: true, now: t0 + 100 });
    expect(getOpenCircuitSourceKeys(t0 + 200)).toEqual(['d8zw-mirror']);

    // Once cooldown expires, it is no longer reported as open
    expect(getOpenCircuitSourceKeys(t0 + 60_100)).toEqual([]);
    resetSourceLimiters();
  });

  it('preserves earlier root cause when a retry times out only due to remaining budget clamp', async () => {
    let calls = 0;
    const transport: RawHttpTransport = async (req) => {
      calls += 1;
      if (calls === 1) {
        await new Promise((r) => setTimeout(r, 90));
        return {
          status: 502,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: Buffer.from('502 Bad Gateway from origin'),
        };
      }
      // Second attempt hangs until budget-clamped timeout aborts it
      return new Promise((_resolve, reject) => {
        req.signal?.addEventListener('abort', () => {
          reject(req.signal?.reason ?? new Error('aborted'));
        });
      });
    };

    const client = new HttpClient({
      transport,
      delay: 0,
      retries: 2,
      retryDelay: 0.01,
      timeout: 5,
      budget: 0.18,
    });

    let caught: unknown;
    try {
      await client.get('https://example.com/flaky');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SourceUnavailableError);
    const err = caught as SourceUnavailableError;
    expect(err.statusCode).toBe(502);
    expect(err.responseSnippet).toContain('502 Bad Gateway from origin');
    expect(err.message).toContain('HTTP 502');
    expect(err.message).toContain('budget limit');
    await client.close();
  });
});
