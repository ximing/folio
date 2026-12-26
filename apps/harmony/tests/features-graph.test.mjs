import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = readFileSync(new URL('../entry/src/main/ets/features/Notebook.ets', import.meta.url), 'utf8')
const { characterMap, shownRelations, cacheNotebook, recallNotebook, quoteLocation, NODE_WIDTH, NODE_HEIGHT } =
  await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'))

function graph(count = 5, paragraphIndex = 7) {
  return {
    bookId: 'story', cacheKey: 'story:2:' + paragraphIndex + ':part',
    view: { chapterIndex: 2, paragraphIndex, fullChapter: false, chapterTitle: '回家' },
    chapters: [{ index: 0, title: '初遇' }, { index: 1, title: '远方' }, { index: 2, title: '回家' }],
    characters: Array.from({ length: count }, (_, i) => ({
      id: String(i), name: '人物' + i, aliases: [], note: '',
      excerpts: [{ id: String(i), chapterIndex: 0, paragraphIndex: 0, text: '原文' + i }]
    })),
    relations: Array.from({ length: Math.max(0, count - 1) }, (_, i) => ({
      id: 'r' + i, label: '同窗', fromId: String(i), toId: String(i + 1), chapterIndex: 0, paragraphIndex: 0
    }))
  }
}

test('selecting a character highlights incident edges without moving nodes', () => {
  const input = graph()
  const chart = characterMap(input, '1', false, 320)
  assert.equal(chart.nodes.length, 5)
  assert.equal(chart.lines.filter(line => line.active).length, 2)
  assert.deepEqual(chart.nodes.filter(n => n.linked).map(n => n.id), ['0', '2'])
  const positions = data => data.nodes.map(({ id, x, y }) => [id, x, y])
  assert.deepEqual(positions(chart), positions(characterMap(input, '2', false, 320)))
  assert.deepEqual(input.characters.map(n => n.id), ['0', '1', '2', '3', '4'])
})

test('related-only mode filters in both directions, keeps disconnected people and preserves all labels', () => {
  const input = graph()
  input.relations.push({ ...input.relations[1], id: 'second', label: '邻居', fromId: '2', toId: '1' })
  const chart = characterMap(input, '1', true, 760)
  assert.equal(shownRelations(input, '1', true).length, 3)
  assert.equal(chart.nodes.length, 3)
  assert.equal(chart.lines.length, 2)
  assert.ok(chart.labels.some(label => label.text === '同窗、邻居'))
  input.relations = []
  assert.deepEqual(characterMap(input, '3', true, 300).nodes.map(n => n.id), ['3'])
})

test('names remain clickable on narrow, wide and resized screens', () => {
  for (const width of [200, 288, 328, 510, 688, 928]) {
    for (let count = 1; count <= 32; count++) {
      const chart = characterMap(graph(count), '0', false, width)
      assert.equal(chart.nodes.length, count)
      assert.ok(chart.width >= width)
      for (const n of chart.nodes) {
        assert.ok(n.x >= NODE_WIDTH / 2 && n.x <= chart.width - NODE_WIDTH / 2)
        assert.ok(n.y >= NODE_HEIGHT / 2 && n.y <= chart.height - NODE_HEIGHT / 2)
        for (const other of chart.nodes) {
          if (other === n) continue
          assert.ok(Math.abs(other.x - n.x) >= NODE_WIDTH || Math.abs(other.y - n.y) >= NODE_HEIGHT)
        }
        for (const label of chart.labels) {
          assert.ok(Math.abs(label.x - n.x) >= (NODE_WIDTH + label.width) / 2 ||
            Math.abs(label.y - n.y) >= NODE_HEIGHT / 2 + 11)
        }
      }
    }
  }
})

test('offline notebooks keep at most 40 exact snapshots and read the legacy one-graph format', () => {
  let raw = JSON.stringify(graph(5, 0))
  assert.ok(recallNotebook(raw, 'story', 2, 0, false))
  for (let i = 1; i <= 42; i++) raw = cacheNotebook(raw, graph(5, i))
  assert.equal(JSON.parse(raw).length, 40)
  assert.equal(recallNotebook(raw, 'story', 2, 2, false), null)
  const snapshot = recallNotebook(raw, 'story', 2, 3, false)
  assert.equal(snapshot.chapters.length, 1)
  assert.equal(quoteLocation(snapshot, snapshot.characters[0].excerpts[0]), '初遇  ·  第 1 段')
  assert.equal(recallNotebook(raw, 'story', 2, 43, false), null)
  assert.equal(recallNotebook(raw, 'other', 2, 3, false), null)
  assert.equal(recallNotebook('broken', 'story', 2, 3, false), null)
  assert.equal(recallNotebook(raw, 'story', 2, 3, true), null)
})

test('a whole chapter is safe only if the reader has already progressed beyond that chapter', () => {
  const value = graph(3, 2147483647)
  value.cacheKey = 'story:2:2147483647:full'
  value.view.fullChapter = true
  const raw = cacheNotebook('', value)
  assert.equal(recallNotebook(raw, 'story', 2, 1, false), null)
  assert.ok(recallNotebook(raw, 'story', 2, 1, true))
  value.relations[0].toId = 'hidden'
  assert.equal(recallNotebook(cacheNotebook('', value), 'story', 2, 1, true), null)
})

test('diagonals and long horizontal relations detour around unrelated buttons', () => {
  for (const count of [5, 6, 7, 8, 11, 20]) {
    const input = graph(count)
    input.relations = []
    for (let from = 0; from < count; from++) {
      for (let to = from + 1; to < count; to++) {
        input.relations.push({ fromId: String(from), toId: String(to), label: '同学' })
      }
    }
    for (const width of [224, 288, 390, 776]) {
      const chart = characterMap(input, '0', false, width)
      assert.ok(chart.lines.some(line => line.segments.length === 3))
      for (const line of chart.lines) {
        for (const step of line.segments) {
          const dx = step.to.x - step.from.x
          const dy = step.to.y - step.from.y
          const samples = Math.ceil(Math.hypot(dx, dy)) || 1
          for (const n of chart.nodes) {
            if (n.id === line.from.id || n.id === line.to.id) continue
            for (let i = 0; i <= samples; i++) {
              const x = step.from.x + (i / samples) * dx
              const y = step.from.y + (i / samples) * dy
              if (Math.abs(n.x - x) < NODE_WIDTH / 2 && Math.abs(n.y - y) < NODE_HEIGHT / 2) {
                assert.fail(JSON.stringify({ count, width, step, n }))
              }
            }
          }
        }
      }
    }
  }
})
