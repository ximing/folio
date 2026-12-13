import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SourceInfo } from '@folio/dto';
import { z } from 'zod';

export const selectorSpecSchema = z.union([z.string(), z.array(z.string().min(1)).min(1)]);
export type SelectorSpec = z.infer<typeof selectorSpecSchema>;

export const searchRuleSchema = z.object({
  url: z.string().min(1),
  method: z
    .string()
    .optional()
    .default('GET')
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(['GET', 'POST'])),
  data: z.record(z.string(), z.string()).optional(),
  list: selectorSpecSchema,
  name: selectorSpecSchema,
  nameClean: z.string().optional(),
  author: selectorSpecSchema.optional(),
  authorClean: z.string().optional(),
  latest: selectorSpecSchema.optional(),
  intro: selectorSpecSchema.optional(),
  link: selectorSpecSchema.optional(),
  skipNames: z.array(z.string()).optional(),
});
export type SearchRule = z.infer<typeof searchRuleSchema>;

export const bookRuleSchema = z.object({
  name: selectorSpecSchema.optional(),
  nameClean: z.string().optional(),
  author: selectorSpecSchema.optional(),
  authorClean: z.string().optional(),
  category: selectorSpecSchema.optional(),
  categoryClean: z.string().optional(),
  status: selectorSpecSchema.optional(),
  statusClean: z.string().optional(),
  cover: selectorSpecSchema.optional(),
  intro: selectorSpecSchema.optional(),
});
export type BookRule = z.infer<typeof bookRuleSchema>;

export const tocRuleSchema = z.object({
  url: z.string().optional(),
  idFrom: z.string().optional(),
  list: selectorSpecSchema,
  next: selectorSpecSchema.optional(),
  skip: z.number().int().nonnegative().optional(),
});
export type TocRule = z.infer<typeof tocRuleSchema>;

export const chapterRuleSchema = z.object({
  title: selectorSpecSchema.optional(),
  titleClean: z.string().optional(),
  content: selectorSpecSchema,
  paragraphs: z.string().optional(),
  next: selectorSpecSchema.optional(),
  nextMode: z.enum(['same-chapter', 'always']).optional(),
  remove: z.array(z.string()).optional(),
  drop: z.array(z.string()).optional(),
  missingPatterns: z.array(z.string()).optional(),
});
export type ChapterRule = z.infer<typeof chapterRuleSchema>;

export const catalogFeedRuleSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  url: z.string().url(),
  list: selectorSpecSchema,
  name: selectorSpecSchema,
  nameClean: z.string().optional(),
  link: selectorSpecSchema.optional(),
  author: selectorSpecSchema.optional(),
  authorClean: z.string().optional(),
  category: selectorSpecSchema.optional(),
  categoryClean: z.string().optional(),
  categoryExtract: z.string().optional(),
  defaultCategory: z.string().optional(),
  status: selectorSpecSchema.optional(),
  statusClean: z.string().optional(),
  defaultStatus: z.string().optional(),
  latest: selectorSpecSchema.optional(),
  next: selectorSpecSchema.optional(),
  nextText: z.string().optional(),
  maxPages: z.number().int().positive().optional(),
});
export type CatalogFeedRule = z.infer<typeof catalogFeedRuleSchema>;

export const sourceRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  homepage: z.string().url(),
  hosts: z.array(z.string().min(1)).optional(),
  rateLimitGroup: z.string().min(1).optional(),
  enabled: z.boolean().default(true),
  builtin: z.boolean().default(false),
  proxyRequired: z.boolean().default(false),
  encoding: z.string().optional(),
  timeout: z.number().positive().default(8),
  retries: z.number().int().nonnegative().default(2),
  budget: z.number().positive().default(12),
  delay: z.number().nonnegative().default(0.3),
  searchDelay: z.number().nonnegative().optional(),
  concurrency: z.number().int().positive().default(3),
  maxConcurrentJobs: z.number().int().min(1).max(4).default(1),
  headers: z.record(z.string(), z.string()).optional(),
  note: z.string().optional(),
  search: searchRuleSchema.optional(),
  book: bookRuleSchema.optional(),
  toc: tocRuleSchema,
  chapter: chapterRuleSchema,
  catalogs: z.array(catalogFeedRuleSchema).optional(),
});

export type SourceRule = z.infer<typeof sourceRuleSchema>;
export type SourceRuleInput = z.input<typeof sourceRuleSchema>;

export function getBuiltinSourcesPath(): string {
  return fileURLToPath(new URL('../sources/builtin.json', import.meta.url));
}

export function parseSourceFile(filePath: string, builtin: boolean): SourceRule[] {
  const rawText = readFileSync(filePath, 'utf-8');
  const parsed: unknown = JSON.parse(rawText);
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items.map((item, idx) => {
    const result = sourceRuleSchema.safeParse(item);
    if (!result.success) {
      throw new Error(
        `Invalid source rule in ${filePath}[${idx}]: ${result.error.issues
          .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
          .join('; ')}`,
      );
    }
    return {
      ...result.data,
      builtin,
    };
  });
}

export function loadSources(customDir?: string): SourceRule[] {
  const byId = new Map<string, SourceRule>();

  const builtinPath = getBuiltinSourcesPath();
  for (const rule of parseSourceFile(builtinPath, true)) {
    byId.set(rule.id, rule);
  }

  if (customDir && existsSync(customDir) && statSync(customDir).isDirectory()) {
    const files = readdirSync(customDir)
      .filter((name) => name.endsWith('.json'))
      .sort();

    for (const fileName of files) {
      const fullPath = join(customDir, fileName);
      if (!statSync(fullPath).isFile()) {
        continue;
      }
      for (const rule of parseSourceFile(fullPath, false)) {
        byId.set(rule.id, rule);
      }
    }
  }

  return Array.from(byId.values());
}

function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  return lower.startsWith('www.') ? lower.slice(4) : lower;
}

function extractUrlHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function matchSourceByUrl(sources: SourceRule[], url: string): SourceRule | null {
  const rawHost = extractUrlHost(url);
  if (!rawHost) {
    return null;
  }
  const bareTarget = normalizeHost(rawHost);

  for (const source of sources) {
    if (!source.enabled) {
      continue;
    }
    const candidateHosts: string[] = [];
    if (source.hosts && source.hosts.length > 0) {
      candidateHosts.push(...source.hosts);
    } else {
      const homepageHost = extractUrlHost(source.homepage);
      if (homepageHost) {
        candidateHosts.push(homepageHost);
      }
    }

    for (const host of candidateHosts) {
      const lower = host.trim().toLowerCase();
      if (lower === rawHost || normalizeHost(lower) === bareTarget) {
        return source;
      }
    }
  }

  return null;
}

export function getSourceById(sources: SourceRule[], id: string): SourceRule | null {
  return sources.find((s) => s.id === id) ?? null;
}

export function getSourceRateLimitKey(
  source: Pick<SourceRule, 'id' | 'rateLimitGroup'>,
): string {
  return source.rateLimitGroup ?? source.id;
}

export function toSourceInfo(source: SourceRule): SourceInfo {
  return {
    id: source.id,
    name: source.name,
    homepage: source.homepage,
    enabled: source.enabled,
    builtin: source.builtin,
    searchable: Boolean(source.search),
    proxyRequired: source.proxyRequired,
    concurrency: source.concurrency,
    delay: source.delay,
  };
}
