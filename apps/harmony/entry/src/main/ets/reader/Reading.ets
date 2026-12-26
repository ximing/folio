// Coordinates and translation boundaries must match packages/dto/src/translation.ts.
// All offsets count UTF-16 code units in the *original* paragraph.
export function paragraphs(content: string, title: string): string[] {
  const rows = content.split(/[\r\n]+/).map((row: string) => row.trim()).filter((row: string) => row.length > 0)
  return rows.length && rows[0].replace(/\s+/g, '') === title.replace(/\s+/g, '') ? rows.slice(1) : rows
}

export function fingerprint(rows: string[]): string {
  let a = 0x811c9dc5
  let b = 0x9e3779b9
  for (const row of rows) {
    for (let i = 0; i <= row.length; i++) {
      const n = i === row.length ? 10 : row.charCodeAt(i)
      a = Math.imul(a ^ n, 0x01000193)
      b = Math.imul(b ^ n, 0x5bd1e995)
      b ^= b >>> 13
    }
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}

export interface Segment {
  paragraph: number
  text: string
}

export function segments(rows: string[]): Segment[] {
  const result: Segment[] = []
  rows.forEach((line: string, paragraph: number) => {
    let offset = 0
    while (offset < line.length) {
      let end = Math.min(offset + 1800, line.length)
      if (end < line.length) {
        const tail = line.slice(end - 600, end)
        let stop = -1
        for (const boundary of ['。', '！', '？', '.', '!', '?', ' ']) {
          stop = Math.max(stop, tail.lastIndexOf(boundary))
        }
        if (stop >= 0) end -= tail.length - stop - 1
        if (/[\uD800-\uDBFF]/.test(line[end - 1])) end--
      }
      result.push({ paragraph: paragraph, text: line.slice(offset, end) })
      offset = end
    }
  })
  return result
}

export interface Batch {
  start: number
  paragraphs: string[]
}

// Skip cached gaps, including paragraphs already translated on another device.
// Never jump to a chapter or prefix the user has not opened.
export function nextBatch(parts: Segment[], lines: (string | null)[], partial: string[],
  first: number, last: number): Batch | null {
  const start = parts.findIndex((part: Segment, i: number) =>
    part.paragraph >= first && !lines[part.paragraph] && !partial[i])
  if (start < 0) return null
  const limit = parts[start].paragraph <= last ? last : lines.length - 1
  const texts: string[] = []
  let count = 0
  for (let i = start; i < parts.length && texts.length < 24; i++) {
    const p = parts[i]
    count += p.text.length
    if (p.paragraph > limit || lines[p.paragraph] || partial[i] || count > 1800) break
    texts.push(p.text)
  }
  return { start: start, paragraphs: texts }
}

export interface Anchor {
  paragraph: number
  offset: number
  parallel: boolean
}

export function anchor(index: number, offset: number = 0, parallel: boolean = false): Anchor {
  return { paragraph: index, offset: offset, parallel: parallel }
}

export function locate(rows: string[], index: number | undefined, offset: number, ratio: number): Anchor {
  if (!rows.length) return anchor(0)
  if (index === undefined) {
    const position = Math.max(0, Math.min(1, ratio)) * rows.length
    index = Math.min(rows.length - 1, Math.floor(position))
    offset = Math.floor((position - index) * rows[index].length)
  }
  const p = Math.min(rows.length - 1, Math.max(0, index))
  return anchor(p, Math.min(rows[p].length - 1, Math.max(0, offset)))
}

export interface Block {
  text: string
  at: Anchor
  end?: number
}

export interface Page {
  blocks: Block[]
  right?: Block[]
  turn?: number
}

// A spread is one Swiper item. Pagination, lookup and translation still
// use the original page blocks and source coordinates on either side.
export function facingPages(pages: Page[], columns: number): Page[] {
  if (columns === 1) return pages
  const result: Page[] = []
  for (let i = 0; i < pages.length; i += 2) {
    result.push({ blocks: pages[i].blocks, right: pages[i + 1]?.blocks })
  }
  return result
}

export function pageLabel(index: number, columns: number, total: number): string {
  const start = index * columns + 1
  const end = Math.min(total, start + columns - 1)
  return (start === end ? start.toString() : start + '–' + end) + ' / ' + total
}

export function pageColumns(width: number, font: number): number {
  return width >= Math.max(640, 26 * font + 33) ? 2 : 1
}

export function textWidth(width: number, columns: number): number {
  return columns === 2 ? Math.floor((width - 33) / 2) : width
}

// Limit long landscape lines independently of the size of the controls.
// The side margins are outside the measured text width.
export function readingWidth(paged: boolean, font: number, margin: number, landscape: boolean): number {
  const column = Math.max(420, Math.min(680, font * (landscape ? 29 : 34)))
  return (paged ? 2 * column + 33 : column) + 2 * margin
}

export function tabletop(height: number, top: number, bottom: number): boolean {
  return top >= 150 && bottom >= top && height - bottom >= 160
}

// The native Swiper handles distance, velocity and cancelled swipes. Only
// landing on one of these boundary pages requests a chapter change.
export function withBoundaries(pages: Page[], previous: boolean, next: boolean): Page[] {
  const result: Page[] = []
  if (previous) result.push({ blocks: [], turn: -1 })
  for (const page of pages) result.push(page)
  if (next) result.push({ blocks: [], turn: 1 })
  return result
}

export function blocks(rows: string[], lines: (string | null)[], mode: string): Block[] {
  const out: Block[] = []
  rows.forEach((line: string, i: number) => {
    const translated = mode === 'original' ? null : lines[i]
    out.push({ text: translated && mode === 'translated' ? translated : line, at: anchor(i) })
    if (translated && mode === 'bilingual') {
      out.push({ text: translated, at: anchor(i, 0, true) })
    }
  })
  return out
}

// One TXT paragraph can contain an entire novel chapter. Bound the number of
// word spans in a scrolling list item, without introducing new paragraph IDs.
export function scrollBlocks(items: Block[], rows: string[]): Block[] {
  const result: Block[] = []
  for (const item of items) {
    const text = item.text
    if (text.length <= 900) {
      result.push(item)
      continue
    }
    const paragraph = item.at.paragraph
    const scale = rows[paragraph].length / text.length
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + 900)
      if (end < text.length) {
        const space = text.lastIndexOf(' ', end - 1)
        if (space > end - 160) end = space + 1
        if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
      }
      result.push({ text: text.slice(start, end),
        at: anchor(paragraph, Math.floor(start * scale), item.at.parallel),
        end: end === text.length ? rows[paragraph].length : Math.floor(end * scale) })
      start = end
    }
  }
  return result
}

export function scrollIndex(items: Block[], point: Anchor): number {
  let found = 0
  for (let i = 0; i < items.length; i++) {
    const at = items[i].at
    if (at.paragraph > point.paragraph) break
    if (at.paragraph === point.paragraph) {
      if (at.parallel && !point.parallel) break
      if (at.offset > point.offset && at.parallel === point.parallel) break
    }
    found = i
  }
  return found
}

// Reflow the same source position identically with or without search marks.
// Translate source offsets into the displayed slice before measuring the
// line. A virtualized translation can have a different length from its source.
export function scrollDistance(item: Block, sourceLength: number, point: Anchor,
  starts: number[], lineHeight: number, viewportHeight: number): number {
  const length = Math.max(1, (item.end ?? sourceLength) - item.at.offset)
  const offset = Math.floor((point.offset - item.at.offset) * item.text.length / length)
  let line = 0
  while (line + 1 < starts.length && starts[line + 1] <= offset) line++
  const context = viewportHeight > 3 * lineHeight ? 1 : 0
  return Math.max(0, line - context) * lineHeight
}

// The preview host and some font fallback paths return no native line
// metrics. Budget conservative glyph widths instead of counting a whole
// paragraph as one line. A split offset must always start a code point.
export function estimatedLines(value: string, width: number, font: number): number[] {
  const limit = Math.max(1, Math.floor(width / Math.max(1, font)) - 1)
  const starts = [0]
  let used = 0
  let lastSpace = 0
  for (let i = 0; i < value.length;) {
    const code = value.charCodeAt(i)
    const step = code >= 0xD800 && code <= 0xDBFF && i + 1 < value.length ? 2 : 1
    const advance = code === 32 ? 0.4 : code < 128 && code >= 32 ? 0.7 : 1
    if (used > 0 && used + advance > limit) {
      const start = starts[starts.length - 1]
      if (lastSpace > start && lastSpace > i - limit / 2) i = lastSpace
      else if (i > start + 1 && /[，。、：！？；”’）]/.test(value[i])) {
        const previous = /[\uDC00-\uDFFF]/.test(value[i - 1]) ? i - 2 : i - 1
        if (previous > start) i = previous
      }
      starts.push(i)
      used = 0
      lastSpace = 0
      continue
    }
    used += advance
    i += step
    if (code === 32) lastSpace = i
  }
  return starts
}

// A measured line may be the start of a page. Keep its source anchor even in
// translated-only mode so folding a screen or changing paper size reflows safely.
export function paginate(items: Block[], source: string[], height: number, lineHeight: number, gap: number,
  measure: (value: string) => number[]): Page[] {
  const pages: Page[] = []
  let page: Page = { blocks: [] }
  let free = height
  for (const item of items) {
    const starts = measure(item.text)
    if (!starts.length) starts.push(0)
    for (let i = 0; i < starts.length;) {
      const space = page.blocks.length ? gap : 0
      const fit = Math.max(0, Math.floor((free - space) / lineHeight))
      if (!fit && page.blocks.length) {
        pages.push(page)
        page = { blocks: [] }
        free = height
        continue
      }
      const next = Math.min(starts.length, i + Math.max(1, fit))
      const p = item.at.paragraph
      const offset = Math.floor(starts[i] * source[p].length / item.text.length)
      const end = next === starts.length ? item.text.length : starts[next]
      page.blocks.push({ text: item.text.slice(starts[i], end), at: anchor(p, offset, item.at.parallel) })
      free -= (next - i) * lineHeight + space
      i = next
    }
  }
  if (page.blocks.length) pages.push(page)
  return pages
}

export function pageFor(pages: Page[], point: Anchor): number {
  let found = 0
  for (let i = 0; i < pages.length; i++) {
    const at = pages[i].blocks[0].at
    if (at.paragraph > point.paragraph) break
    if (at.paragraph === point.paragraph) {
      if (at.parallel && !point.parallel) break
      if (at.parallel === point.parallel && at.offset > point.offset) break
    }
    found = i
  }
  return found
}

export function words(line: string): string[] {
  return line.split(/([A-Za-z]+(?:['’\u2010\u2011-][A-Za-z]+)*)/).filter((part: string) => part.length > 0)
}
