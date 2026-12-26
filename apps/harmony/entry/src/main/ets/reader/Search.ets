import { ChapterSummary } from '../data/Models'
import { Anchor, anchor, words } from './Reading'

export function filterChapters(items: ChapterSummary[], filter: string, descending: boolean): ChapterSummary[] {
  const needle = filter.trim().toLowerCase()
  const rows = needle ? items.filter((item: ChapterSummary) => item.title.toLowerCase().includes(needle)) : items.slice()
  return descending ? rows.reverse() : rows
}

// Title hits use paragraph -1, never a negative reading position. Only include
// the title when it was actually in the TXT version that the server searched.
export function sourceTitle(content: string, title: string): string {
  const first = content.trimStart().split(/[\r\n]/, 1)[0].trim()
  return first.replace(/\s+/g, '') === title.replace(/\s+/g, '') ? first : ''
}

export interface Hit {
  paragraph: number
  start: number
  end: number
}

export function findHits(rows: string[], query: string, title: string = ''): Hit[] {
  const hits: Hit[] = []
  const needle = query.trim().toLowerCase()
  if (!needle) return hits
  for (let p = title ? -1 : 0; p < rows.length; p++) {
    const row = p === -1 ? title : rows[p]
    const lower = row.toLowerCase()
    let pos = lower.indexOf(needle)
    if (pos < 0) continue
    // A Unicode lowercase mapping can expand, e.g. İ -> i + combining dot.
    // Keep search offsets in source UTF-16 units like progress and paging.
    const mapping: number[] = []
    if (lower.length !== row.length) {
      for (let j = 0; j < row.length; j++) {
        const length = row.charAt(j).toLowerCase().length
        for (let k = 0; k < length; k++) mapping.push(j)
      }
    }
    while (pos >= 0) {
      const end = pos + needle.length
      hits.push({ paragraph: p, start: mapping[pos] ?? pos, end: mapping.length ? mapping[end - 1] + 1 : end })
      pos = lower.indexOf(needle, end)
    }
  }
  return hits
}

export function hitPoint(hit?: Hit): Anchor {
  return hit && hit.paragraph >= 0 ? anchor(hit.paragraph, hit.start) : anchor(0)
}

// Only navigate the chapters actually returned by the current search. At a
// chapter boundary the reader chooses the first or last hit after loading it.
export function nextHitChapter(chapters: number[], chapter: number, selected: number, count: number, delta: number): number {
  const target = selected + delta
  if (target >= 0 && target < count) return chapter
  const index = chapters.indexOf(chapter)
  return index >= 0 ? (chapters[index + delta] ?? -1) : -1
}

export function searchMode(mode: string, preview: boolean): string {
  return preview && mode === 'translated' ? 'bilingual' : mode
}

export interface MarkedRun {
  text: string
  word: string
  hit: number
}

// Intersect complete chapter hits with one visible slice. Do not re-search a
// page in isolation: a phrase may straddle two pages or multiple English words.
export function markedRuns(text: string, paragraph: number, offset: number, hits: Hit[],
  lookup: boolean = true): MarkedRun[] {
  const result: MarkedRun[] = []
  let low = 0
  let high = hits.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const hit = hits[mid]
    if (hit.paragraph < paragraph || (hit.paragraph === paragraph && hit.end <= offset)) low = mid + 1
    else high = mid
  }
  let cursor = offset
  for (const token of lookup ? words(text) : [text]) {
    const word = lookup && /^[A-Za-z]/.test(token) && token.length <= 48 ? token : ''
    const end = cursor + token.length
    while (cursor < end) {
      const hit = hits[low]
      let stop = end
      let index = -1
      if (hit && hit.paragraph === paragraph && hit.start < end) {
        if (hit.end <= cursor) {
          low++
          continue
        }
        if (hit.start > cursor) stop = hit.start
        else {
          index = low
          stop = Math.min(end, hit.end)
          if (stop === hit.end) low++
        }
      }
      result.push({ text: text.slice(cursor - offset, stop - offset), word: word, hit: index })
      cursor = stop
    }
  }
  return result
}

export function snippetRuns(text: string, query: string): MarkedRun[] {
  // Excerpts normalize whitespace, while chapter text keeps it verbatim.
  return markedRuns(text, 0, 0, findHits([text], query.replace(/\s+/g, ' ')), false)
}
