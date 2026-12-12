import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceInfoSchema } from '@folio/dto';
import { describe, expect, it } from 'vitest';
import {
  getSourceById,
  loadSources,
  matchSourceByUrl,
  toSourceInfo,
} from '../rules.js';

describe('rules', () => {
  it('loads all 9 builtin sources and validates them', () => {
    const sources = loadSources();
    expect(sources).toHaveLength(9);
    const ids = sources.map((s) => s.id);
    expect(ids).toEqual([
      'bqg-info',
      'biquge365',
      'd8zw',
      'xbiquge-info',
      'ibiqugu',
      'xbiquwk',
      'ujxsw',
      '99wx',
      'mcxs',
    ]);
    for (const source of sources) {
      expect(source.builtin).toBe(true);
      expect(source.enabled).toBe(true);
      expect(() => sourceInfoSchema.parse(toSourceInfo(source))).not.toThrow();
    }
  });

  it('merges custom directory rules: overrides matching id and adds new custom sources', () => {
    const dir = mkdtempSync(join(tmpdir(), 'folio-source-rules-'));
    try {
      const overrideRule = {
        id: 'bqg-info',
        name: '笔趣阁info (自定义覆盖)',
        homepage: 'https://www.bqg.info/',
        hosts: ['bqg.info', 'www.bqg.info'],
        enabled: true,
        delay: 1.2,
        search: {
          url: 'https://www.bqg.info/search/?q={keyword}',
          list: 'div.item',
          name: 'a',
        },
        toc: { list: 'dl dd a' },
        chapter: { content: '#content' },
      };

      const customRule = {
        id: 'my-custom-source',
        name: '自定义书源',
        homepage: 'https://custom.example.com/',
        enabled: true,
        encoding: 'gbk',
        search: {
          url: 'https://custom.example.com/s?q={keyword}',
          list: '.book',
          name: 'h3 a',
        },
        toc: { list: '#toc a', skip: 2 },
        chapter: { content: '#text' },
      };

      writeFileSync(
        join(dir, '01-override.json'),
        JSON.stringify(overrideRule),
        'utf-8',
      );
      writeFileSync(
        join(dir, '02-extra.json'),
        JSON.stringify([customRule]),
        'utf-8',
      );

      const sources = loadSources(dir);
      expect(sources).toHaveLength(10);

      const overridden = getSourceById(sources, 'bqg-info');
      expect(overridden).not.toBeNull();
      expect(overridden?.name).toBe('笔趣阁info (自定义覆盖)');
      expect(overridden?.delay).toBe(1.2);
      expect(overridden?.builtin).toBe(false);

      const added = getSourceById(sources, 'my-custom-source');
      expect(added).not.toBeNull();
      expect(added?.builtin).toBe(false);
      expect(added?.encoding).toBe('gbk');
      expect(added?.toc.skip).toBe(2);

      const untouched = getSourceById(sources, 'd8zw');
      expect(untouched?.builtin).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores non-existent custom directory cleanly', () => {
    const sources = loadSources('/tmp/non-existent-folio-sources-dir-xyz');
    expect(sources).toHaveLength(9);
  });

  it('matches URL host ignoring leading www. and skips disabled sources', () => {
    const sources = loadSources().map((s) =>
      s.id === 'd8zw' ? { ...s, enabled: false } : s,
    );

    expect(matchSourceByUrl(sources, 'https://bqg.info/book/123/')?.id).toBe(
      'bqg-info',
    );
    expect(
      matchSourceByUrl(sources, 'https://www.bqg.info/book/123/')?.id,
    ).toBe('bqg-info');
    expect(matchSourceByUrl(sources, 'http://ibiqugu.net/1/2/')?.id).toBe(
      'ibiqugu',
    );

    // Disabled source should not match
    expect(matchSourceByUrl(sources, 'https://www.d8zw.com/1/2/')).toBeNull();

    // Unknown or invalid URL
    expect(matchSourceByUrl(sources, 'https://unknown.example.com/')).toBeNull();
    expect(matchSourceByUrl(sources, 'not-a-url')).toBeNull();

    // Source without explicit hosts falls back to homepage host
    const customNoHosts = {
      ...sources[0],
      id: 'no-hosts',
      homepage: 'https://www.fallback-host.example/',
      hosts: undefined,
      enabled: true,
    };
    expect(
      matchSourceByUrl([customNoHosts], 'https://fallback-host.example/book/1/')
        ?.id,
    ).toBe('no-hosts');
  });
});
