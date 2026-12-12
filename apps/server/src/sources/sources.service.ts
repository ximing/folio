import type { SourceInfo, SourceSearchQuery, SourceSearchResponse } from '@folio/dto';
import {
  getSourceById,
  loadSources,
  matchSourceByUrl,
  searchSources,
  toSourceInfo,
  type SourceRule,
} from '@folio/source-engine';
import path from 'node:path';
import { config } from '../config.js';
import { AppError } from '../errors.js';

export function getCustomSourcesDir(customSourcesDir?: string): string {
  return customSourcesDir ?? path.join(config.DATA_DIR, 'sources');
}

export function loadAvailableSources(customSourcesDir?: string): SourceRule[] {
  return loadSources(getCustomSourcesDir(customSourcesDir));
}

export function listAvailableSources(customSourcesDir?: string): SourceInfo[] {
  return loadAvailableSources(customSourcesDir).map(toSourceInfo);
}

export function parseSourceIdsFilter(sources?: string | string[]): string[] | undefined {
  if (!sources) return undefined;
  const rawItems = Array.isArray(sources) ? sources : [sources];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawItems) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out.length > 0 ? out : undefined;
}

export interface SearchAcrossSourcesOptions {
  customSourcesDir?: string;
  signal?: AbortSignal;
  searchSourcesFn?: typeof searchSources;
}

export async function searchAcrossSources(
  query: SourceSearchQuery,
  opts?: SearchAcrossSourcesOptions,
): Promise<SourceSearchResponse> {
  const rules = loadAvailableSources(opts?.customSourcesDir);
  const sourceIds = parseSourceIdsFilter(query.sources);
  if (sourceIds && sourceIds.length > 0) {
    const matchedRules = sourceIds
      .map((id) => getSourceById(rules, id))
      .filter((r): r is SourceRule => Boolean(r && r.enabled));
    if (matchedRules.length > 0 && matchedRules.every((r) => !r.search)) {
      throw AppError.of(400, 'SOURCE_NOT_SEARCHABLE');
    }
  }
  const searchFn = opts?.searchSourcesFn ?? searchSources;

  return searchFn(rules, query.keyword, {
    sourceIds,
    timeout: query.timeout,
    retries: query.retries,
    budget: query.budget,
    proxy: config.SOURCE_PROXY_URL,
    signal: opts?.signal,
  });
}

export interface ResolveSourceOptions {
  customSourcesDir?: string;
  sources?: SourceRule[];
}

export function resolveSourceForJob(
  sourceId?: string | null,
  url?: string,
  opts?: ResolveSourceOptions,
): SourceRule {
  const rules = opts?.sources ?? loadAvailableSources(opts?.customSourcesDir);
  const trimmedId = sourceId?.trim();

  if (trimmedId) {
    const matched = getSourceById(rules, trimmedId);
    if (!matched || !matched.enabled) {
      throw AppError.of(400, 'SOURCE_NOT_FOUND');
    }
    return matched;
  }

  if (!url?.trim()) {
    throw AppError.of(400, 'UNSUPPORTED_SOURCE_URL');
  }

  const matched = matchSourceByUrl(rules, url.trim());
  if (!matched || !matched.enabled) {
    throw AppError.of(400, 'UNSUPPORTED_SOURCE_URL');
  }
  return matched;
}
