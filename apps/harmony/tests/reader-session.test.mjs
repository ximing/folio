import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

const dir = new URL('../entry/src/main/ets/reader/', import.meta.url)
const source = name => readFileSync(new URL(name + '.ets', dir), 'utf8').replace(/^import .*$/gm, '')
// Exercise the real commands, pagination and lifecycle with only native widgets
// and the network stubbed. The UI builders are covered by DevEco Previewer.
function controller(name) {
  return source(name).split('  @Builder')[0]
    .replace(/@[A-Za-z]+(?:\('[^']+'\))? */g, '')
    .replace('export struct ' + name, 'export class ' + name) + '\n}\n'
}
const stubs = [
  'class Cancellation { cancelled = false; cancel() { this.cancelled = true } }',
  'class ListScroller {}',
  'class SwiperController {}',
  'class Activity { tick() {} touch() {} }',
  'class Finder {}',
  'function notify(context, message) { context.push(message) }',
  'export const folio = { read: () => "", write: () => true, prefetchNeighbors: () => {} }'
].join('\n')
const code = [stubs, ...['Reading', 'Paper', 'Resume', 'Search', 'Translation'].map(source),
  controller('Surface'), controller('Reader')].join('\n')
const { Reader, Surface, anchor, folio, pageColumns, textWidth, readingWidth, tabletop,
  blocks, paginate, pageFor, facingPages, withBoundaries,
  Typesetting, readTypesetting, matchingPreset, withPreset, withPaper, withNightToggle, isNightPaper } = await import(
  'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(code)).toString('base64'))

async function open() {
  const reader = new Reader()
  const saved = []
  const widgets = []
  reader.book = { id: 'book', chapterCount: 3 }
  reader.latest = { chapterIndex: 0, paragraphIndex: 1, paragraphOffset: 2, scrollRatio: 0.3 }
  reader.finder.result = { matches: [0, 1, 2].map(chapterIndex => ({ chapterIndex })) }
  reader.onPosition = (book, point) => widgets.push([book.id, point.chapterIndex, point.paragraphIndex, point.paragraphOffset])
  folio.saveProgress = async (_, point) => saved.push(point)
  folio.chapter = async (_, index) => ({ title: 'chapter ' + index, content: 'abc xyz\nsentence\nabc abc' })
  reader.initialized = true
  await reader.load(0, '', true)
  return { reader, saved, widgets }
}

test('temporary search preserves one original position even across chapter turns and backgrounding', async () => {
  const { reader, saved, widgets } = await open()
  const original = anchor(1, 3, true)
  reader.move(original, 2, '', true)
  reader.chooseResult(0, 'abc')
  assert.equal(reader.cacheOnly, true)
  assert.deepEqual(reader.point, anchor(0))
  reader.step(1)
  reader.step(1)
  reader.step(1)
  await wait(0)
  assert.equal(reader.chapter, 1)
  assert.equal(reader.article.selected, 0)
  reader.step(-1)
  await wait(0)
  assert.deepEqual(reader.point, anchor(2, 4))
  reader.chooseResult(2, 'sentence')
  await wait(0)
  reader.move(anchor(2, 2), 2, '', true)
  await reader.load(1)
  assert.equal(reader.cacheOnly, true)
  reader.active = false
  reader.foreground()
  reader.back()
  assert.equal(reader.origin, null)
  assert.equal(reader.cacheOnly, false)
  assert.equal(reader.chapter, 0)
  assert.equal(reader.heading, 'chapter 0')
  assert.deepEqual(reader.point, original)
  assert.deepEqual(reader.article.point, original)
  reader.stop()
  assert.equal(saved.length, 1)
  assert.deepEqual(widgets, [['book', 0, 1, 3]])
})

test('return works offline, an outstanding result cannot replace it and closing a preview never writes', async () => {
  const { reader, saved, widgets } = await open()
  let release
  folio.chapter = () => new Promise(resolve => { release = resolve })
  reader.chooseResult(1, 'abc')
  assert.equal(reader.loading, true)
  reader.returnToReading()
  release({ title: 'stale', content: 'abc' })
  await wait(0)
  assert.equal(reader.chapter, 0)
  assert.deepEqual(reader.point, anchor(1, 2))
  folio.chapter = async () => { throw new Error('offline') }
  reader.chooseResult(2, 'abc')
  await wait(0)
  assert.equal(reader.failure, 'offline')
  reader.continueHere()
  assert.ok(reader.origin)
  reader.returnToReading()
  assert.equal(reader.failure, '')
  assert.deepEqual(reader.point, anchor(1, 2))
  reader.chooseResult(0, 'abc')
  reader.step(1)
  reader.exit()
  assert.deepEqual(saved, [])
  assert.deepEqual(widgets, [])
})

test('continuing from a result commits the final cursor once and does not authorize paid translation', async () => {
  const { reader, saved, widgets } = await open()
  reader.preference.mode = 'translated'
  reader.chooseResult(1, 'abc')
  await wait(0)
  reader.step(1)
  reader.move(anchor(2, 6), 2, '', true)
  assert.deepEqual(saved, [])
  reader.continueHere()
  assert.equal(reader.origin, null)
  assert.equal(reader.searchText, '')
  assert.equal(reader.article.selected, -1)
  assert.deepEqual(reader.article.point, anchor(2, 6))
  assert.equal(reader.cacheOnly, true)
  reader.stop()
  assert.equal(saved.length, 1)
  assert.deepEqual(widgets, [['book', 1, 2, 6]])
})

test('a queued translation reflows at the final drag position or is discarded on chapter change', async () => {
  const { reader } = await open()
  const surface = new Surface()
  surface.onGesture = active => reader.holdTranslations(active)
  reader.preference.mode = 'bilingual'
  reader.firstVisible = 0
  const ranges = []
  reader.translator = { focus: (...range) => ranges.push(range), cancel() {} }
  surface.touching = true
  surface.hold()
  assert.equal(reader.display(['一', null, null], ''), true)
  reader.move(anchor(2, 3), 2, '', true, 2)
  surface.releaseSoon(1)
  await wait(5)
  assert.equal(reader.article.mode, 'original')
  assert.deepEqual(ranges, [])
  surface.touching = false
  surface.releaseSoon(25)
  surface.hold()
  await wait(35)
  assert.equal(reader.article.mode, 'original')
  surface.releaseSoon(1)
  await wait(5)
  assert.equal(reader.article.mode, 'bilingual')
  assert.deepEqual(reader.article.point, anchor(2, 3))
  reader.move(reader.article.point, 2, '', false, 2)
  assert.deepEqual(ranges, [[2, 2]])
  surface.hold()
  reader.display(['late', null, null], '')
  await reader.load(1)
  surface.aboutToDisappear()
  assert.deepEqual(reader.article.lines, [])
  reader.stop()
})

test('a spread turns atomically, reports both visible pages and retains a right-side anchor after folding', () => {
  const rows = Array.from({ length: 25 }, (_, i) => 'paragraph ' + i)
  const leaves = paginate(blocks(rows, [], 'original'), rows, 100, 20, 0, () => [0])
  const spreads = facingPages(leaves, 2)
  assert.deepEqual(spreads.flatMap(page => [ ...page.blocks, ...(page.right ?? []) ]).map(block => block.text), rows)
  assert.equal(spreads.length, 3)
  assert.equal(spreads[2].right, undefined)
  const cursor = anchor(8, 4)
  assert.equal(pageFor(spreads, cursor), 0)
  assert.equal(pageFor(facingPages(leaves, 1), cursor), 1)
  const surface = new Surface()
  surface.previous = true
  surface.next = true
  surface.columns = 2
  surface.leaves = leaves.length
  surface.cursor = cursor
  surface.pages.replace(withBoundaries(spreads, true, true))
  const moves = []
  const turns = []
  surface.onMove = (...args) => moves.push(args)
  surface.onTurn = (...args) => turns.push(args)
  surface.didPage(1, true)
  surface.userTurn = true
  surface.didPage(2, false)
  surface.userTurn = true
  surface.didPage(3, false)
  surface.userTurn = true
  surface.didPage(4, false)
  assert.deepEqual(moves, [
    [cursor, 9, '1–2 / 5', false, 0],
    [anchor(10), 19, '3–4 / 5', true, 10],
    [anchor(20), 24, '5 / 5', true, 20]
  ])
  assert.deepEqual(turns, [[1, false]])
})

test('posture changes preserve compact layouts and send lower-screen paging to the existing surface', () => {
  assert.equal(pageColumns(639, 19), 1)
  assert.equal(pageColumns(640, 19), 2)
  assert.equal(pageColumns(640, 34), 1)
  assert.equal(textWidth(800, 2), 383)
  assert.ok(readingWidth(false, 19, 22, true) < readingWidth(false, 19, 22, false))
  assert.equal(tabletop(780, 370, 400), true)
  assert.equal(tabletop(520, 370, 400), false)
  assert.equal(tabletop(780, 0, 0), false)
  const reader = new Reader()
  reader.initialized = true
  reader.viewportWidth = 820
  reader.viewportHeight = 780
  assert.equal(reader.currentPanel(), '目录')
  reader.settings.paged = true
  assert.equal(reader.currentPanel(), '')
  reader.viewportWidth = 1160
  assert.equal(reader.currentPanel(), '目录')
  reader.hingeTop = 370
  reader.hingeBottom = 400
  assert.equal(reader.split(), false)
  assert.equal(reader.currentPanel(), '')
  const surface = new Surface()
  surface.heightVp = 305
  surface.style = { paged: true }
  const turns = []
  surface.turnPage = delta => turns.push(delta)
  for (const signal of [1, 2, -3]) {
    surface.turnSignal = signal
    surface.turnFromControls()
  }
  assert.deepEqual(turns, [1, 1, -1])
})

test('preview never saves a character mark, but lookup still works and continuing permits a real mark', async () => {
  const { reader, saved, widgets } = await open()
  const messages = []
  reader.getUIContext = () => messages
  reader.chooseResult(2, 'abc')
  await wait(0)
  await reader.tools(2, '')
  assert.equal(reader.toolIndex, -1)
  assert.equal(reader.openingMark, false)
  assert.match(messages[0], /从这里继续/)
  await reader.tools(0, 'abc')
  assert.equal(reader.toolIndex, 0)
  reader.back()
  assert.ok(reader.origin)
  assert.deepEqual(widgets, [])
  assert.deepEqual(saved, [])
  reader.continueHere()
  await reader.tools(2, '')
  assert.equal(reader.toolIndex, 2)
  assert.deepEqual(widgets.map(([, chapter, paragraph]) => [chapter, paragraph]), [[2, 0], [2, 2]])
  reader.stop()
})

test('page gestures in search cannot write progress when the user returns to the original page', async () => {
  const { reader, saved, widgets } = await open()
  reader.viewportWidth = 820
  reader.viewportHeight = 780
  reader.panel = '搜索'
  reader.chooseResult(0, 'abc')
  const surface = new Surface()
  const rows = reader.article.rows
  surface.pages.replace(paginate(blocks(rows, [], 'original'), rows, 20, 20, 0, () => [0]))
  surface.leaves = 3
  surface.onMove = (...args) => reader.move(...args)
  surface.userTurn = true
  surface.didPage(2, false)
  assert.deepEqual(reader.point, anchor(2))
  reader.back()
  assert.equal(reader.origin, null)
  assert.deepEqual(reader.point, anchor(1, 2))
  reader.stop()
  assert.deepEqual(saved, [])
  assert.deepEqual(widgets, [])
})

test('entering and leaving search both cancel in-flight translations and discard their late responses', async () => {
  const { reader, saved } = await open()
  reader.ready = true
  reader.preference = { mode: 'translated', sourceLanguage: 'en', targetLanguage: 'zh', cacheKey: 'stable' }
  reader.article.mode = 'translated'
  reader.article.lines = [null, null, null]
  const requests = []
  folio.request = (path, method, body, signal) => new Promise(resolve => {
    requests.push({ path, signal, resolve })
  })
  reader.move(reader.point, 2, '', false, 1)
  assert.equal(requests.length, 1)
  reader.chooseResult(0, 'abc')
  assert.equal(requests[0].signal.cancelled, true)
  assert.equal(reader.article.mode, 'bilingual')
  reader.move(reader.point, 1, '', false, 0)
  assert.equal(requests.length, 2)
  reader.returnToReading()
  assert.equal(requests[1].signal.cancelled, true)
  for (const request of requests) {
    assert.match(request.path, /\/translations$/)
    request.resolve({ cacheKey: 'stable', lines: ['迟到', null, null] })
  }
  await wait(0)
  assert.equal(reader.article.mode, 'translated')
  assert.deepEqual(reader.article.lines, [null, null, null])
  assert.deepEqual(reader.point, anchor(1, 2))
  assert.equal(requests.length, 2)
  reader.stop()
  assert.deepEqual(saved, [])
})

test('a slow native animation keeps the pending turn until the chapter boundary is reached', async () => {
  const surface = new Surface()
  const turns = []
  const gestures = []
  surface.pages.replace(withBoundaries([{blocks:[{at:anchor(0),text:'正文'}]}], true, true))
  surface.page = 1
  surface.onGesture = active => gestures.push(active)
  surface.onTurn = (...args) => turns.push(args)
  surface.userTurn = true
  surface.hold()
  surface.releaseSoon(1)
  surface.startAnimation()
  surface.releaseSoon(1)
  await wait(10)
  assert.deepEqual(gestures, [true])
  surface.finishAnimation(0)
  surface.didPage(0, false)
  assert.deepEqual(turns, [[-1,true]])
  await wait(45)
  assert.deepEqual(gestures, [true,false])
  surface.userTurn = true
  surface.startAnimation()
  surface.finishAnimation(1)
  assert.deepEqual(turns, [[-1,true]])
  surface.aboutToDisappear()
})

test('typesetting presets, saved migration and day-night memory stay consistent', () => {
  const legacy = readTypesetting('{"paper":1,"font":22,"leading":1.7,"margin":22,"gap":12,"paged":true}')
  assert.equal(legacy.paper, 1)
  assert.equal(legacy.dayPaper, 1)
  assert.equal(matchingPreset(legacy), 1)
  assert.equal(isNightPaper(legacy), false)

  const night = withNightToggle(legacy)
  assert.equal(isNightPaper(night), true)
  assert.equal(night.dayPaper, 1)

  const restored = withNightToggle(night)
  assert.equal(restored.paper, 1)
  assert.equal(isNightPaper(restored), false)

  const compact = withPreset(restored, 0)
  assert.equal(matchingPreset(compact), 0)
  assert.equal(compact.leading, 1.5)
  assert.equal(compact.gap, 6)
  assert.equal(compact.margin, 16)

  compact.margin = 24
  assert.equal(matchingPreset(compact), -1)

  const white = withPaper(night, 0)
  assert.equal(white.paper, 0)
  assert.equal(white.dayPaper, 0)
  assert.equal(readTypesetting('invalid').font, new Typesetting().font)
})

test('floating HUD starts hidden, dismisses on gesture or sheet open and follows back priority', async () => {
  const { reader } = await open()
  reader.viewportWidth = 390
  reader.viewportHeight = 844
  let exited = false
  reader.onExit = () => { exited = true }

  assert.equal(reader.chrome, false)
  assert.equal(reader.panel, '')

  reader.toggleChrome()
  assert.equal(reader.chrome, true)

  reader.move(anchor(1, 0), 2, '', true)
  assert.equal(reader.chrome, false)

  reader.toggleChrome()
  assert.equal(reader.chrome, true)
  reader.toggle('排版')
  assert.equal(reader.panel, '排版')
  assert.equal(reader.chrome, false)

  reader.toggleChrome()
  assert.equal(reader.panel, '')
  assert.equal(reader.chrome, false)

  reader.toggleChrome()
  reader.toggle('翻译')
  assert.equal(reader.panel, '翻译')
  reader.back()
  assert.equal(reader.panel, '')
  assert.equal(exited, false)

  reader.toggleChrome()
  assert.equal(reader.chrome, true)
  reader.back()
  assert.equal(reader.chrome, false)
  assert.equal(exited, false)

  reader.toggleNight()
  assert.equal(isNightPaper(reader.settings), true)
  reader.toggleNight()
  assert.equal(isNightPaper(reader.settings), false)

  reader.back()
  assert.equal(exited, true)
})
