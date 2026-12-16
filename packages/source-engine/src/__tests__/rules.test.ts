import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceInfoSchema } from '@folio/dto';
import { describe, expect, it } from 'vitest';
import { testSources } from './fixtures.js';
import { getSourceById, getSourceRateLimitKey, loadSources, matchSourceByUrl, toSourceInfo } from '../rules.js';

describe('private source rules', () => {
  it('does not provide sources without a configured directory', () => {
    expect(loadSources()).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'folio-empty-'));
    try {
      expect(loadSources(dir)).toEqual([]);
      expect(loadSources(join(dir, 'missing'))).toEqual([]);
      writeFileSync(join(dir, 'draft.json.tmp'), 'incomplete');
      expect(loadSources(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads configured rules, keeping private settings out of the API', () => {
    expect(testSources).toHaveLength(7);
    for (const source of testSources) {
      const info = toSourceInfo(source);
      expect(sourceInfoSchema.parse(info).builtin).toBe(false);
      expect(info.searchable).toBe(Boolean(source.search));
      expect(info.proxyRequired).toBe(source.proxyRequired);
      expect(info).not.toHaveProperty('headers');
      expect(info).not.toHaveProperty('chapter');
    }
    for (const id of ['gamma', 'delta', 'epsilon']) {
      const mirror = getSourceById(testSources, id)!;
      expect(getSourceRateLimitKey(mirror)).toBe('gamma-mirror');
      expect(mirror.maxConcurrentJobs).toBe(1);
    }
    const primary = getSourceById(testSources, 'alpha')!;
    expect(getSourceRateLimitKey(primary)).toBe(primary.id);
    expect(primary.maxConcurrentJobs).toBe(2);
    expect(getSourceById(testSources, 'beta')?.searchDelay).toBe(15);
  });

  it('merges objects and arrays by sorted filename and never accepts a builtin flag', () => {
    const dir = mkdtempSync(join(tmpdir(), 'folio-source-rules-'));
    try {
      const first = testSources[0]!;
      const other = { ...first, id: 'secondary', encoding: 'gbk', proxyRequired: true };
      writeFileSync(join(dir, '02.json'), JSON.stringify({ ...first, delay: 1.2, builtin: true }));
      writeFileSync(join(dir, '01.json'), JSON.stringify([first, other]));
      const sources = loadSources(dir);
      expect(sources).toHaveLength(2);
      expect(sources[0]).toMatchObject({ id: first.id, builtin: false, delay: 1.2 });
      expect(sources[1]).toMatchObject({ id: 'secondary', encoding: 'gbk', proxyRequired: true });
      writeFileSync(join(dir, '03.json'), JSON.stringify({ ...first, categoryWeight: -1 }));
      expect(() => loadSources(dir)).toThrow(/categoryWeight/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('matches configured hosts, falls back to homepage and skips disabled sources', () => {
    const source = testSources[0]!;
    expect(matchSourceByUrl([source], 'https://alpha.test/book/1')).toBe(source);
    const alias = { ...source, hosts: ['alias.test'] };
    expect(matchSourceByUrl([alias], 'https://www.alias.test/book/1')).toBe(alias);
    expect(matchSourceByUrl([{ ...alias, enabled: false }], 'https://alias.test/')).toBeNull();
    expect(matchSourceByUrl(testSources, 'https://unknown.test/')).toBeNull();
    expect(matchSourceByUrl(testSources, 'not-a-url')).toBeNull();
  });
});
