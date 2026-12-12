import type { Cheerio, CheerioAPI } from 'cheerio';
import type { SelectorSpec } from './rules.js';

export type CheerioNode = ReturnType<CheerioAPI>[number];

export interface SplitSelector {
  css: string;
  attr: string | null;
}

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

export function splitSelector(spec: string): SplitSelector {
  const trimmed = spec.trim();
  const idx = trimmed.lastIndexOf('@');
  if (idx === -1) {
    return { css: trimmed, attr: null };
  }
  const css = trimmed.slice(0, idx);
  const attr = trimmed.slice(idx + 1);
  if (
    !css.trim() ||
    attr.includes(' ') ||
    attr.includes('>') ||
    attr.includes(']') ||
    attr.includes(')')
  ) {
    return { css: trimmed, attr: null };
  }
  return { css: css.trim(), attr: attr.trim() || null };
}

function toSpecList(spec: SelectorSpec): string[] {
  return typeof spec === 'string' ? [spec] : spec;
}

function collapseInlineText(text: string): string {
  return text.replace(/[\s\u00a0]+/g, ' ').trim();
}

export function selectAll(
  $: CheerioAPI,
  context: Cheerio<CheerioNode>,
  spec: SelectorSpec,
): Cheerio<CheerioNode> {
  for (const item of toSpecList(spec)) {
    const { css } = splitSelector(item);
    if (!css) {
      continue;
    }
    const found = context.find(css);
    if (found.length > 0) {
      return found;
    }
  }
  return $([]);
}

export function selectOne(
  $: CheerioAPI,
  context: Cheerio<CheerioNode>,
  spec: SelectorSpec,
): Cheerio<CheerioNode> | null {
  const found = selectAll($, context, spec);
  if (found.length === 0) {
    return null;
  }
  return found.first();
}

export function readValue(
  $: CheerioAPI,
  context: Cheerio<CheerioNode>,
  spec: string,
): string {
  const { css, attr } = splitSelector(spec);
  let target: Cheerio<CheerioNode>;
  if (css === '' || css === '.') {
    target = context.first();
  } else {
    target = context.find(css).first();
  }
  if (target.length === 0) {
    return '';
  }
  if (attr) {
    return (target.attr(attr) ?? '').trim();
  }
  return collapseInlineText(target.text());
}

export function readFirst(
  $: CheerioAPI,
  context: Cheerio<CheerioNode>,
  spec?: SelectorSpec | null,
): string {
  if (!spec) {
    return '';
  }
  for (const item of toSpecList(spec)) {
    const value = readValue($, context, item);
    if (value) {
      return value;
    }
  }
  return '';
}

export function readLink(
  $: CheerioAPI,
  context: Cheerio<CheerioNode>,
  spec?: SelectorSpec | null,
): string {
  if (!spec) {
    return '';
  }
  for (const item of toSpecList(spec)) {
    const { css, attr } = splitSelector(item);
    const target =
      css === '' || css === '.' ? context.first() : context.find(css).first();
    if (target.length === 0) {
      continue;
    }
    const value = (target.attr(attr ?? 'href') ?? '').trim();
    if (value) {
      return value;
    }
  }
  return '';
}

function collectTextWithBreaks(nodes: CheerioNode[], parts: string[]): void {
  for (const node of nodes) {
    if (node.type === 'text' && 'data' in node) {
      parts.push(node.data.replace(/\u00a0/g, ' '));
      continue;
    }
    if (
      (node.type === 'tag' || node.type === 'script' || node.type === 'style') &&
      'name' in node &&
      'children' in node
    ) {
      const tag = node.name.toLowerCase();
      const children = node.children as CheerioNode[];
      if (tag === 'br') {
        parts.push('\n');
        continue;
      }
      if (BLOCK_TAGS.has(tag)) {
        parts.push('\n');
        if (children.length > 0) {
          collectTextWithBreaks(children, parts);
        }
        parts.push('\n');
        continue;
      }
      if (children.length > 0) {
        collectTextWithBreaks(children, parts);
      }
    }
  }
}

export function extractTextWithLineBreaks(container: Cheerio<CheerioNode>): string[] {
  const parts: string[] = [];
  const rootNodes = container.toArray();
  for (const root of rootNodes) {
    if ('children' in root && Array.isArray(root.children)) {
      collectTextWithBreaks(root.children as CheerioNode[], parts);
      parts.push('\n');
    } else if (root.type === 'text' && 'data' in root) {
      parts.push(root.data.replace(/\u00a0/g, ' '));
    }
  }

  return parts
    .join('')
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0);
}

export function extractParagraphLines(
  $: CheerioAPI,
  container: Cheerio<CheerioNode>,
  paragraphsSelector?: string,
): string[] {
  if (paragraphsSelector) {
    const paragraphs = container.find(paragraphsSelector);
    if (paragraphs.length > 0) {
      const lines: string[] = [];
      paragraphs.each((_idx, el) => {
        const extracted = extractTextWithLineBreaks($(el));
        lines.push(...extracted);
      });
      return lines;
    }
  }
  return extractTextWithLineBreaks(container);
}
