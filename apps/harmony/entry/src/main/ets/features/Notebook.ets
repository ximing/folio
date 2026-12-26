interface Position {
  chapterIndex: number
  paragraphIndex: number
}

interface View extends Position {
  fullChapter: boolean
  chapterTitle: string
}

export interface Quote extends Position {
  id: string
  text: string
}

export interface Person {
  id: string
  name: string
  aliases: string[]
  note: string
  excerpts: Quote[]
}

export interface Edge extends Position {
  id: string
  fromId: string
  toId: string
  fromName: string
  toName: string
  label: string
  note: string
}

interface ChapterLabel {
  index: number
  title: string
}

export interface Graph {
  chapters?: ChapterLabel[]
  bookId: string
  cacheKey: string
  view: View | null
  characters: Person[]
  relations: Edge[]
}

export interface CardFields {
  name: string
  note: string
  aliases: string[]
}

export interface QuoteFields extends Position {
  excerpt: string
}

export interface NewCard extends CardFields, QuoteFields {}

export interface LinkFields {
  fromId: string
  toId: string
  label: string
}

function visible(item: Position, at: Position): boolean {
  return item.chapterIndex < at.chapterIndex ||
    (item.chapterIndex === at.chapterIndex && item.paragraphIndex <= at.paragraphIndex)
}

// Reject a mismatched progress snapshot even if a stale local copy exists.
// The service may mark an earlier chapter as fully read when looking back.
export function safeView(graph: Graph, bookId: string, chapter: number, paragraph: number, cached: boolean,
  fullChapter: boolean = false): boolean {
  if (graph.bookId !== bookId) return false
  const view = graph.view
  if (!view) return !cached && !graph.characters.length && !graph.relations.length
  const key = bookId + ':' + view.chapterIndex + ':' + view.paragraphIndex + (view.fullChapter ? ':full' : ':part')
  if (key !== graph.cacheKey) return false
  if (cached && (view.chapterIndex !== chapter || view.fullChapter !== fullChapter ||
    view.paragraphIndex !== (fullChapter ? 2147483647 : paragraph))) return false
  if (chapter >= 0 && (view.chapterIndex > chapter ||
    (view.chapterIndex === chapter && !view.fullChapter && view.paragraphIndex > paragraph))) return false
  const ids = new Set<string>(graph.characters.map((person: Person) => person.id))
  return graph.characters.every((p: Person) => p.excerpts.length > 0 &&
    p.excerpts.every((quote: Quote) => visible(quote, view))) &&
    graph.relations.every((edge: Edge) => visible(edge, view) && ids.has(edge.fromId) &&
      ids.has(edge.toId) && edge.fromId !== edge.toId)
}

export function aliases(text: string): string[] {
  return text.split(/[,，、]/).map((item: string) => item.trim()).filter((item: string) => item.length > 0)
}

export function quoteFrom(text: string, draft: string): string {
  const quote = draft.trim()
  if (!quote || quote.length > 200 || !text.includes(quote)) throw new Error('请选取当前段落中连续的 1 至 200 个字符')
  return quote
}

export function quoteLocation(graph: Graph | null, quote: Quote): string {
  const title = graph?.chapters?.find((chapter: ChapterLabel) => chapter.index === quote.chapterIndex)?.title
  return (title || '第 ' + (quote.chapterIndex + 1) + ' 章') + '  ·  第 ' + (quote.paragraphIndex + 1) + ' 段'
}

// Existing installs stored a single graph instead of a list of progress snapshots.
function snapshots(raw: string): Graph[] {
  try {
    if (raw.startsWith('[')) return JSON.parse(raw) as Graph[]
    if (raw.startsWith('{')) return [JSON.parse(raw) as Graph]
  } catch {
    return []
  }
  return []
}

export function recallNotebook(raw: string, bookId: string, chapter: number, paragraph: number,
  fullChapter: boolean): Graph | null {
  for (const graph of snapshots(raw)) {
    try {
      if (safeView(graph, bookId, chapter, paragraph, true, fullChapter)) return graph
    } catch {
      // Ignore an incomplete record without discarding a good one at another position.
    }
  }
  return null
}

export function cacheNotebook(raw: string, graph: Graph): string {
  if (!graph.view) return '[]'
  // Large books may have thousands of chapters. Keep the titles used by visible quotes only.
  const used = new Set<number>()
  graph.characters.forEach((person: Person) => {
    person.excerpts.forEach((quote: Quote) => { used.add(quote.chapterIndex) })
  })
  const snapshot: Graph = {
    bookId: graph.bookId, cacheKey: graph.cacheKey, view: graph.view, characters: graph.characters,
    relations: graph.relations, chapters: graph.chapters?.filter((chapter: ChapterLabel) => used.has(chapter.index))
  }
  const records = [JSON.stringify(snapshot)]
  let size = records[0].length
  for (const item of snapshots(raw)) {
    if (item?.bookId !== graph.bookId || item.cacheKey === graph.cacheKey) continue
    const encoded = JSON.stringify(item)
    size += encoded.length
    if (size > 1000000 || records.length >= 40) break
    records.push(encoded)
  }
  return '[' + records.join(',') + ']'
}

export function shownRelations(graph: Graph, selected: string, relatedOnly: boolean): Edge[] {
  if (!relatedOnly || !selected) return graph.relations
  return graph.relations.filter((edge: Edge) => edge.fromId === selected || edge.toId === selected)
}

export interface MapNode {
  id: string
  name: string
  x: number
  y: number
  selected: boolean
  linked: boolean
}

export interface MapSegment {
  from: Point
  to: Point
  active: boolean
}

export interface MapLine {
  segments: MapSegment[]
  from: MapNode
  to: MapNode
  active: boolean
}

export interface MapLabel {
  text: string
  x: number
  y: number
  width: number
  active: boolean
}

export interface CharacterMap {
  width: number
  height: number
  nodes: MapNode[]
  lines: MapLine[]
  labels: MapLabel[]
}

export const NODE_WIDTH = 78
export const NODE_HEIGHT = 42

interface Point {
  x: number
  y: number
}

// Stable positions in the full graph, so choosing a person does not move the other buttons.
// In the filtered view the selected person anchors the centre of the graph.
function positions(count: number, width: number, height: number): Point[] {
  const cx = width / 2
  const cy = height / 2
  if (count === 0) return []
  if (count === 1) return [{ x: cx, y: cy }]
  const left = Math.max(50, cx - 250)
  const right = width - left
  const top = 32
  const bottom = height - top
  if (count === 2) return [{ x: left, y: cy }, { x: right, y: cy }]
  if (count === 3) return [{ x: cx, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
  const points: Point[] = []
  if (count >= 5) points.push({ x: cx, y: cy })
  if (count <= 7) {
    points.push({ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom })
    if (count >= 6) points.push({ x: cx, y: top })
    if (count >= 7) points.push({ x: cx, y: bottom })
  } else {
    // Expand horizontally for larger casts. Keep every node within the same vertical viewport.
    const columns = Math.ceil((count - 1) / 2)
    for (let i = 0; i < count - 1; i++) {
      const col = Math.floor(i / 2)
      const x = 50 + col * (width - 100) / (columns - 1)
      const offset = 24 * Math.abs(x - cx) / cx
      points.push({ x: x, y: i % 2 === 0 ? top + offset : bottom - offset })
    }
  }
  return points
}

// The segment intersects a button if the x and y intervals overlap for some
// common fraction along the segment. Include a small gutter around the button.
function intersects(from: MapNode, to: MapNode, node: MapNode): boolean {
  if (node.id === from.id || node.id === to.id) return false
  const dx = to.x - from.x
  const dy = to.y - from.y
  const x = node.x - from.x
  const y = node.y - from.y
  const halfW = NODE_WIDTH / 2 + 3
  const halfH = NODE_HEIGHT / 2 + 3
  if ((!dx && Math.abs(x) > halfW) || (!dy && Math.abs(y) > halfH)) return false
  const tx = dx ? x / dx : 0
  const ty = dy ? y / dy : 0
  const rx = dx ? halfW / Math.abs(dx) : 1
  const ry = dy ? halfH / Math.abs(dy) : 1
  return Math.max(0, tx - rx, ty - ry) <= Math.min(1, tx + rx, ty + ry)
}

function connect(map: CharacterMap, from: MapNode, to: MapNode): MapLine {
  const active = from.selected || to.selected
  const a: Point = { x: from.x, y: from.y }
  const b: Point = { x: to.x, y: to.y }
  const segments: MapSegment[] = []
  if (!map.nodes.some((node: MapNode) => intersects(from, to, node))) {
    segments.push({ from: a, to: b, active: active })
  } else {
    // Pass through the lane between the centre and the outer rows. The two
    // middle nodes sharing a column need a vertical detour beside the centre.
    const cx = map.width / 2
    const cy = map.height / 2
    const nearA = Math.abs(a.x - cx) < NODE_WIDTH / 2 + 4
    const nearB = Math.abs(b.x - cx) < NODE_WIDTH / 2 + 4
    const row = nearA && a.y !== cy ? a.y : b.y
    const lane = cy + (row < cy ? -43 : 43)
    const p: Point = { x: a.x, y: lane }
    const q: Point = { x: b.x, y: lane }
    if (nearA && nearB) {
      p.x = cx + 46
      q.x = p.x
      p.y = a.y
      q.y = b.y
    }
    segments.push({ from: a, to: p, active: active }, { from: p, to: q, active: active },
      { from: q, to: b, active: active })
  }
  return { from: from, to: to, active: active, segments: segments }
}

function placeLabel(map: CharacterMap, line: MapSegment, text: string): void {
  const width = Math.min(80, 14 + text.length * 13)
  for (const fraction of [0.5, 0.36, 0.64, 0.24, 0.76]) {
    const x = line.from.x + fraction * (line.to.x - line.from.x)
    const y = line.from.y + fraction * (line.to.y - line.from.y)
    if (map.nodes.some((n: MapNode) =>
      Math.abs(n.x - x) < (width + NODE_WIDTH) / 2 + 3 && Math.abs(n.y - y) < NODE_HEIGHT / 2 + 14)) continue
    if (map.labels.some((l: MapLabel) =>
      Math.abs(l.x - x) < (width + l.width) / 2 + 3 && Math.abs(l.y - y) < 26)) continue
    map.labels.push({ text: text, x: x, y: y, width: width, active: line.active })
    return
  }
  // The full text of every relationship remains available in the list under the chart.
}

export function characterMap(graph: Graph, selected: string, relatedOnly: boolean, viewport: number): CharacterMap {
  const relations = shownRelations(graph, selected, relatedOnly)
  const linked = new Set<string>()
  const degree = new Map<string, number>()
  for (const edge of relations) {
    if (edge.fromId === selected) linked.add(edge.toId)
    if (edge.toId === selected) linked.add(edge.fromId)
    degree.set(edge.fromId, (degree.get(edge.fromId) ?? 0) + 1)
    degree.set(edge.toId, (degree.get(edge.toId) ?? 0) + 1)
  }
  const people = graph.characters.filter((person: Person) =>
    !relatedOnly || !selected || person.id === selected || linked.has(person.id))
  const count = people.length
  let anchor = 0
  for (let i = 1; i < count; i++) {
    if (relatedOnly && selected ? people[i].id === selected :
      (degree.get(people[i].id) ?? 0) > (degree.get(people[anchor].id) ?? 0)) anchor = i
  }
  if (anchor) people.unshift(people.splice(anchor, 1)[0])
  const width = Math.max(viewport, count > 7 ? 100 + (Math.ceil((count - 1) / 2) - 1) * 114 : count >= 6 ? 282 : 216)
  const height = count <= 2 ? 100 : count <= 4 ? 190 : count <= 7 ? 248 : 284
  const points = positions(count, width, height)
  const map: CharacterMap = { width: width, height: height, nodes: [], lines: [], labels: [] }
  const byId = new Map<string, MapNode>()
  people.forEach((person: Person, index: number) => {
    const node: MapNode = { id: person.id, name: person.name, x: points[index].x, y: points[index].y,
      selected: person.id === selected, linked: linked.has(person.id) }
    map.nodes.push(node)
    byId.set(node.id, node)
  })
  const grouped = new Map<string, string[]>()
  for (const edge of relations) {
    const from = byId.get(edge.fromId)
    const to = byId.get(edge.toId)
    if (!from || !to || from.id === to.id) continue
    const pair = [from.id, to.id].sort().join(':')
    const existing = grouped.get(pair)
    if (existing) {
      existing.push(edge.label)
      continue
    }
    grouped.set(pair, [edge.label])
    map.lines.push(connect(map, from, to))
  }
  map.lines.sort((a: MapLine, b: MapLine) => Number(a.active) - Number(b.active))
  for (let i = map.lines.length - 1; i >= 0; i--) {
    const line = map.lines[i]
    const labels = grouped.get([line.from.id, line.to.id].sort().join(':'))
    if (labels) placeLabel(map, line.segments[1] ?? line.segments[0], labels.join('、'))
  }
  return map
}
