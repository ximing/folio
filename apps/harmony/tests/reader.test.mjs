import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const reader = new URL('../entry/src/main/ets/reader/', import.meta.url)
const source = ['Reading', 'Search', 'Translation', 'Activity'].map(name =>
  readFileSync(new URL(name + '.ets', reader), 'utf8').replace(/^import .*$/gm, '')).join('\n')
const platform = [
  'export class Cancellation { cancelled = false; cancel() { this.cancelled = true } }',
  'export const folio = { user: {}, read: () => "", write: () => {} }',
  'const util = { generateRandomUUID: () => crypto.randomUUID() }',
  'const i18n = { getTimeZone: () => ({ getID: () => "UTC" }) }',
  'export const Date = class extends globalThis.Date { static now() { return this.time } }'
].join('\n')
const { estimatedLines, paragraphs, segments, fingerprint, locate, anchor, blocks, pageFor, paginate, withBoundaries, nextBatch,
  filterChapters, sourceTitle, findHits, hitPoint, nextHitChapter, markedRuns, snippetRuns, searchMode,
  words, scrollBlocks, scrollIndex, scrollDistance, Translation, Cancellation, preferences, resetTranslations, localPreference, folio, Activity, flushSessions, Date: clock } =
  await import('data:text/javascript;base64,' + Buffer.from(platform + '\n' + stripTypeScriptTypes(source)).toString('base64'))

test('source indices, UTF-16 fingerprint and segment boundaries match the Folio DTO', () => {
  const lines = paragraphs('第 1 章\r\n\n Hello 👋 world.\n  开始。 ', '第1章')
  assert.deepEqual(lines, ['Hello 👋 world.', '开始。'])
  assert.equal(fingerprint(lines), '0fe3b94c0f025c29')
  const long = ['好'.repeat(1799) + '👋!', '长'.repeat(1300) + '。' + '长'.repeat(600)]
  assert.deepEqual(segments(long).map(segment => segment.text.length), [1799, 3, 1301, 600])
  assert.deepEqual(words('她说 “Let’s re-read.”'), ['她说 “', 'Let’s', ' ', 're-read', '.”'])
})

test('legacy progress, stale offsets and in-book search resolve to bounded source anchors', () => {
  const rows = ['Hello', 'Earth', '世界', '末章']
  assert.deepEqual(locate(rows, undefined, 0, 0.5), anchor(2))
  assert.deepEqual(locate(rows, 120, 120, 0), anchor(3, 1))
  assert.deepEqual(hitPoint(findHits(rows, 'ARTH')[0]), anchor(1, 1))
  assert.deepEqual(locate([], undefined, 0, 1), anchor(0))
})

test('fold, unfold, compact split screen and font changes retain a visible anchor and all text', () => {
  const rows = ['甲'.repeat(350), '乙'.repeat(410), '丙']
  const point = anchor(1, 225)
  for (const [width, height, font] of [[340, 550, 16], [720, 600, 18], [246, 130, 24], [220, 16, 34]]) {
    const perLine = Math.floor(width / font)
    const pages = paginate(blocks(rows, [], 'original'), rows, height, font * 1.7, 10,
      text => Array.from({ length: Math.ceil(text.length / perLine) }, (_, i) => i * perLine))
    assert.equal(pages.flatMap(page => page.blocks.map(b => b.text)).join(''), rows.join(''))
    const current = pages[pageFor(pages, point)]
    assert.ok(current.blocks.some(b => b.at.paragraph === 1 &&
      b.at.offset <= point.offset && b.at.offset + b.text.length > point.offset))
  }
})

test('unbroken chapters are virtualized with bounded word spans and stable offsets', () => {
  const original = '甲'.repeat(899) + '👋' + '字'.repeat(100000)
  const rows = [original, '后续']
  const chunks = scrollBlocks(blocks(rows, ['Next page. '.repeat(18000), null], 'bilingual'), rows)
  assert.ok(chunks.every(block => block.text.length <= 900 && !/[\uD800-\uDBFF]$/.test(block.text)))
  assert.equal(chunks.filter(b => b.at.paragraph === 0 && !b.at.parallel).map(b => b.text).join(''), original)
  for (const parallel of [true, false]) {
    const selected = chunks[scrollIndex(chunks, anchor(0, 90000, parallel))]
    assert.equal(selected.at.parallel, parallel)
    assert.ok(selected.at.offset <= 90000 && selected.end > 90000)
  }
})

test('bilingual pages keep original and parallel coordinates distinct', () => {
  const source = ['abcd', 'efgh']
  const items = blocks(source, ['12345678', null], 'bilingual')
  const pages = paginate(items, source, 25, 20, 4, line => line.length === 8 ? [0, 4] : [0])
  assert.equal(pageFor(pages, anchor(0, 2)), 0)
  assert.equal(pageFor(pages, anchor(0, 2, true)), 2)
  assert.deepEqual(blocks(source, ['12345678', null], 'translated').map(b => b.text), ['12345678', 'efgh'])
})

test('translation skips cached and earlier rows, honors size limits, and resumes a partial long line', () => {
  const rows = ['skip', 'a', 'b', 'cached', '长'.repeat(1900), 'next']
  const parts = segments(rows)
  const lines = [null, null, null, '已有', null, null]
  assert.deepEqual(nextBatch(parts, lines, [], 1, 1), { start: 1, paragraphs: ['a'] })
  assert.deepEqual(nextBatch(parts, lines, [], 1, 5), { start: 1, paragraphs: ['a', 'b'] })
  assert.deepEqual(nextBatch(parts, lines, [], 3, 5), { start: 4, paragraphs: ['长'.repeat(1800)] })
  const partial = []
  partial[4] = 'first'
  assert.deepEqual(nextBatch(parts, lines, partial, 3, 5), { start: 5, paragraphs: ['长'.repeat(100), 'next'] })
  assert.equal(nextBatch(segments(Array(30).fill('a')), Array(30).fill(null), [], 0, 29).paragraphs.length, 24)
})

test('leaving the chapter during a request stops subsequent model calls and local updates', async () => {
  const requests = []
  const pref = { mode: 'bilingual', sourceLanguage: 'zh', targetLanguage: 'en', cacheKey: 'key' }
  const rows = ['first', 'second', 'third']
  let release
  const pending = new Promise(resolve => { release = resolve })
  folio.request = async (path, method, body, signal) => {
    requests.push({ path, body, signal })
    if (path.endsWith('/translations')) return { cacheKey: 'key', lines: [null, null, null] }
    return pending
  }
  let latest
  const translation = new Translation('book', 3, rows, pref, false, lines => { latest = lines; return false })
  translation.focus(1, 1)
  await new Promise(setImmediate)
  assert.equal(requests[1].path, '/api/books/book/chapters/3/translate')
  assert.deepEqual(requests[1].body.paragraphs, ['second'])
  translation.cancel()
  assert.equal(requests[1].signal.cancelled, true)
  release({ translations: ['two'] })
  await new Promise(setImmediate)
  assert.equal(requests.length, 2)
  assert.deepEqual(latest, [null, null, null])
})

test('translation hydrates matching local rows, prioritizes visible gaps and backfills only on return', async () => {
  const pref = { mode: 'bilingual', sourceLanguage: 'zh', targetLanguage: 'en', cacheKey: 'key' }
  const rows = ['第一', '第二', '第三', '第四', '第五']
  let local
  const calls = []
  const updates = []
  folio.read = () => local ?? ''
  folio.write = (key, value) => { local = value; return true }
  folio.request = async (path, method, body) => {
    if (path.endsWith('/translations')) {
      return { cacheKey: 'key', lines: [null, null, 'third', null, null] }
    }
    calls.push(body.start)
    return { translations: body.paragraphs.map(value => 'EN' + value) }
  }
  const render = (lines, failure) => {
    updates.push({ lines, failure })
    return false
  }
  const queue = new Translation('book', 2, rows, pref, false, render)
  queue.focus(1, 1)
  await new Promise(setImmediate)
  assert.deepEqual(calls, [1, 3])
  assert.deepEqual(updates.at(-1).lines, [null, 'EN第二', 'third', 'EN第四', 'EN第五'])
  queue.focus(0, 0)
  await new Promise(setImmediate)
  assert.deepEqual(calls, [1, 3, 0])
  const offline = new Translation('book', 2, rows, pref, true, render)
  offline.focus(0, 1)
  assert.equal(updates.at(-1).lines[0], 'EN第一')
  assert.equal(updates.at(-1).failure, '')
  assert.deepEqual(calls, [1, 3, 0])
  const stale = new Translation('book', 2, rows, { ...pref, cacheKey: 'different' }, true,
    render)
  stale.focus(0, 1)
  assert.ok(updates.at(-1).lines.every(value => value === null))
})

test('idle and background periods are not counted, failed submissions retain event IDs', async () => {
  const send = []
  let stored = '[]'
  folio.read = () => stored
  folio.write = (_, value) => { stored = value }
  folio.request = async (_, method, body) => {
    send.push(body.sessions)
    if (send.length === 1) throw new Error('offline')
    return { acceptedIds: body.sessions.map(item => item.clientEventId), rejectedIds: [] }
  }
  const activity = new Activity()
  clock.time = 10000
  activity.touch('book', 0, 1)
  clock.time += 120000
  activity.tick()
  await new Promise(setImmediate)
  assert.equal(JSON.parse(stored)[0].activeSeconds, 45)
  await flushSessions()
  assert.deepEqual(send[0], send[1])
  assert.equal(stored, '[]')
  activity.touch('book', 2, 4)
  clock.time += 4100
  activity.tick(true)
  clock.time += 3600000
  activity.tick()
  assert.equal(send[2][0].activeSeconds, 4)
  assert.equal(send.length, 3)
})

test('new books inherit account languages without switching on translation or overwriting existing choices', async () => {
  const account = { sourceLanguage: 'ja', targetLanguage: 'fr', model: 'fixture', apiKeySet: true }
  const previous = { sourceLanguage: 'zh', targetLanguage: 'en', mode: 'translated', cacheKey: 'old' }
  const calls = []
  folio.request = async (path, method) => {
    calls.push([path, method])
    if (path === '/api/books/existing/translation') return previous
    if (path === '/api/me/translation') return account
    return null
  }
  assert.deepEqual(await preferences('new', new Cancellation()), {
    sourceLanguage: 'ja', targetLanguage: 'fr', mode: 'original', cacheKey: ''
  })
  assert.deepEqual(await preferences('existing', new Cancellation()), previous)
  assert.deepEqual(calls, [
    ['/api/books/new/translation', 'GET'], ['/api/me/translation', 'GET'], ['/api/books/existing/translation', 'GET']
  ])
  folio.request = async () => null
  assert.deepEqual(await preferences('plain', new Cancellation()), {
    sourceLanguage: 'zh', targetLanguage: 'en', mode: 'original', cacheKey: ''
  })
})

test('confirmed retranslation clears both copies and restores the original direction with a new key at the visible paragraph', async () => {
  const previous = { mode: 'translated', sourceLanguage: 'fr', targetLanguage: 'ja', cacheKey: 'old' }
  const io = []
  const local = new Map()
  folio.read = key => local.get(key) ?? ''
  folio.write = (key, value) => { local.set(key, value); return true }
  folio.clearTranslations = async book => { io.push(['local', book]) }
  folio.request = async (path, method, body) => {
    io.push([method, path, body])
    if (method === 'PUT') return { ...body, cacheKey: 'new' }
    if (method === 'DELETE') return
    if (path.endsWith('/translations')) return { lines: [null, null, null], cacheKey: 'new' }
    return { translations: ['三'] }
  }
  const profile = await resetTranslations('book', previous, () => true, new Cancellation())
  assert.deepEqual(profile, { ...previous, cacheKey: 'new' })
  assert.deepEqual(io, [
    ['DELETE', '/api/books/book/translations', undefined], ['local', 'book'],
    ['PUT', '/api/books/book/translation', { mode: 'translated', sourceLanguage: 'fr', targetLanguage: 'ja' }]
  ])
  const job = new Translation('book', 5, ['un', 'deux', 'trois'], profile, false, () => false)
  job.focus(2, 2)
  await new Promise(setImmediate)
  assert.equal(io.length, 5)
  assert.deepEqual(io[4], ['POST', '/api/books/book/chapters/5/translate', {
    start: 2, paragraphs: ['trois'], sourceLanguage: 'fr', targetLanguage: 'ja', cacheKey: 'new'
  }])
})

test('a failed clear keeps cached reading available, while change of chapter, cancellation or failed restart never restores deleted translations', async () => {
  const old = { mode: 'bilingual', sourceLanguage: 'ko', targetLanguage: 'en', cacheKey: 'old' }
  let raw = JSON.stringify(old)
  let clears = 0
  folio.read = () => raw
  folio.write = (_, data) => { raw = data; return true }
  folio.clearTranslations = async () => { clears++ }
  folio.request = async () => { throw new Error('offline') }
  await assert.rejects(resetTranslations('book', old, () => true, new Cancellation()), /offline/)
  assert.equal(clears, 0)
  assert.deepEqual(localPreference('book'), old)
  let puts = 0
  folio.request = async (_, method) => {
    if (method === 'PUT') { puts++; throw new Error('offline') }
  }
  const cleared = await resetTranslations('book', old, () => false, new Cancellation())
  assert.deepEqual(cleared, { ...old, mode: 'original', cacheKey: '' })
  const signal = new Cancellation()
  folio.clearTranslations = async () => signal.cancel()
  assert.deepEqual(await resetTranslations('book', old, () => true, signal), cleared)
  assert.equal(puts, 0)
  await assert.rejects(resetTranslations('book', old, () => true, new Cancellation()), /译文已清空/)
  assert.equal(puts, 1)
  assert.deepEqual(localPreference('book'), cleared)
})

test('chapter turns are only reachable beyond real pages, including one-page chapters', () => {
  for (const rows of [['独页'], ['第一页', '第二页', '末页']]) {
    const pages = paginate(blocks(rows, [], 'original'), rows, 30, 20, 4, () => [0])
    const end = locate(rows, undefined, 0, 1)
    assert.equal(pageFor(pages, end), pages.length - 1)
    for (const previous of [true, false]) {
      for (const next of [true, false]) {
        const turns = withBoundaries(pages, previous, next)
        assert.equal(turns.length, pages.length + Number(previous) + Number(next))
        assert.equal(turns[0].turn, previous ? -1 : undefined)
        assert.equal(turns.at(-1).turn, next ? 1 : undefined)
        assert.deepEqual(turns.filter(page => !page.turn), pages)
        assert.equal(turns[pageFor(pages, end) + Number(previous)], pages.at(-1))
      }
    }
  }
})

test('chapter filtering and reversal keep the canonical directory and indices intact', () => {
  const items = [{ index: 0, title: '序' }, { index: 1, title: 'Dawn' }, { index: 2, title: 'dawn 光' }]
  assert.deepEqual(filterChapters(items, ' Dawn ', true), [items[2], items[1]])
  assert.deepEqual(filterChapters(items, '', true).map(row => row.index), [2, 1, 0])
  assert.deepEqual(filterChapters(items, '', false).map(row => row.index), [0, 1, 2])
  assert.deepEqual(filterChapters(items, 'not present', false), [])
})

test('only real source headings count, and non-overlapping hits address source UTF-16 offsets', () => {
  const content = '\n  第 1 章 Hello \r\nİ👋HELLO hello \nHELLO'
  const title = sourceTitle(content, '第1章Hello')
  assert.equal(title, '第 1 章 Hello')
  assert.equal(sourceTitle('HELLO', '第1章Hello'), '')
  const hits = findHits(paragraphs(content, title), '  hEllo ', title)
  assert.deepEqual(hits, [
    { paragraph: -1, start: 6, end: 11 },
    { paragraph: 0, start: 3, end: 8 },
    { paragraph: 0, start: 9, end: 14 },
    { paragraph: 1, start: 0, end: 5 }
  ])
  assert.deepEqual(hitPoint(hits[0]), anchor(0))
  assert.deepEqual(hitPoint(hits[2]), anchor(0, 9))
  assert.deepEqual(findHits(['aaaaa'], 'aa').map(hit => hit.start), [0, 2])
  assert.deepEqual(findHits(['a'], '  '), [])
})

test('step across returned chapters in either direction and stop at the truncated boundary', () => {
  const chapters = [0, 3, 19]
  assert.equal(nextHitChapter(chapters, 0, 0, 1, -1), -1)
  assert.equal(nextHitChapter(chapters, 0, 0, 1, 1), 3)
  assert.equal(nextHitChapter(chapters, 3, 1, 3, -1), 3)
  assert.equal(nextHitChapter(chapters, 3, 0, 3, -1), 0)
  assert.equal(nextHitChapter(chapters, 3, 2, 3, 1), 19)
  assert.equal(nextHitChapter(chapters, 19, 2, 3, 1), -1)
  assert.equal(nextHitChapter(chapters, 3, -1, 0, 1), 19)
})

test('split words retain dictionary targets and all visible parts of cross-page hits stay marked', () => {
  const row = 'ABC re-read next word and re-read NEXT word'
  const hits = findHits([row], 'read next')
  const runs = markedRuns(row, 0, 0, hits)
  assert.deepEqual(runs.filter(run => run.word === 're-read').map(run => [run.text, run.hit]),
    [['re-', -1], ['read', 0], ['re-', -1], ['read', 1]])
  assert.equal(runs.map(run => run.text).join(''), row)
  for (const width of [5, 7, 12, 30]) {
    const pages = paginate(blocks([row], [], 'original'), [row], 20, 20, 0,
      text => Array.from({ length: Math.ceil(text.length / width) }, (_, i) => i * width))
    const slices = pages.flatMap(page => page.blocks.flatMap(block => markedRuns(block.text, 0, block.at.offset, hits)))
    assert.equal(slices.map(run => run.text).join(''), row)
    assert.equal(slices.filter(run => run.hit >= 0).map(run => run.text).join(''), 'read nextread NEXT')
    for (const hit of hits) {
      const visible = pages[pageFor(pages, hitPoint(hit))].blocks[0]
      assert.ok(visible.at.offset <= hit.start && visible.at.offset + visible.text.length > hit.start)
    }
  }
  assert.equal(snippetRuns('one two', 'one   two')[0].hit, 0)
  assert.deepEqual(snippetRuns('…目标，目标…', '目标').map(run => run.hit), [-1, 0, -1, 1, -1])
})

test('translation-only search previews source and cached translations without billable requests', async () => {
  assert.equal(searchMode('translated', true), 'bilingual')
  assert.equal(searchMode('translated', false), 'translated')
  assert.equal(searchMode('bilingual', true), 'bilingual')
  assert.equal(searchMode('original', true), 'original')
  const pref = { mode: 'translated', sourceLanguage: 'en', targetLanguage: 'zh', cacheKey: 'cached' }
  const calls = []
  const cache = { cacheKey: 'cached', lines: ['有译文', null] }
  folio.read = () => JSON.stringify(cache)
  folio.write = () => true
  folio.request = async path => { calls.push(path); return cache }
  for (const offline of [false, true]) {
    let latest
    const preview = new Translation('book', 3, ['cached', 'missing'], pref, offline,
      (lines, error) => { latest = { lines, error }; return false }, true)
    preview.focus(1, 1)
    await new Promise(setImmediate)
    preview.focus(0, 1)
    await new Promise(setImmediate)
    assert.deepEqual(latest, { lines: cache.lines, error: '' })
    preview.cancel()
  }
  assert.deepEqual(calls, ['/api/books/book/chapters/3/translations'])
})

test('clearing a search and folding restore the measured source line, independent of paragraph padding', () => {
  const row = '渡船靠岸的时候，柳真发现椅背后夹着一个信封。那信封的边缘沾了水，字迹却依旧清楚。'
  const selected = hitPoint(findHits([row], '信')[0])
  const restored = locate([row], selected.paragraph, selected.offset, 0)
  const block = blocks([row], [], 'original')[0]
  // Offset 19 is still on line one at 820 vp. A character/height ratio
  // would scroll past the word once the selection and hit bar disappear.
  assert.equal(selected.offset, 19)
  assert.ok(selected.offset / row.length * (64 + 12) > 32)
  for (const point of [selected, restored]) {
    assert.equal(scrollDistance(block, row.length, point, [0, 25], 32, 500), 0)
    assert.equal(scrollDistance(block, row.length, point, [0, 14, 28], 32, 400), 0)
    assert.equal(scrollDistance(block, row.length, point, [0, 7, 14, 21, 28, 35], 32, 400), 32)
    assert.equal(scrollDistance(block, row.length, point, [0, 7, 14, 21, 28, 35], 32, 64), 64)
  }
  const rows = ['文'.repeat(900)]
  const chunks = scrollBlocks(blocks(rows, ['x'.repeat(1800)], 'bilingual'), rows)
  const parallel = anchor(0, 600, true)
  const slice = chunks[scrollIndex(chunks, parallel)]
  assert.equal(slice.at.offset, 450)
  assert.equal(scrollDistance(slice, rows[0].length, parallel, [0, 100, 200, 300, 400], 32, 500), 64)
})

test('billing waits for the page containing a saved anchor after local or remote cache reflow', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => 'p' + i)
  const point = anchor(9)
  const range = lines => {
    const pages = paginate(blocks(rows, lines, 'bilingual'), rows, 200, 20, 0, () => [0])
    const page = pages[pageFor(pages, point)]
    return [page.blocks[0].at.paragraph, page.blocks.at(-1).at.paragraph]
  }
  const pref = { mode: 'bilingual', cacheKey: 'key', sourceLanguage: 'en', targetLanguage: 'zh' }
  const cache = { cacheKey: 'key', lines: rows.map((_, i) => i >= 1 && i <= 8 ? '已译' : null) }
  assert.deepEqual(range([]), [0, 9])
  assert.deepEqual(range(cache.lines), [5, 11])
  for (const local of [false, true]) {
    const paid = []
    let displayed = rows.map(() => null)
    folio.read = () => local ? JSON.stringify(cache) : ''
    folio.write = () => true
    folio.request = async (path, method, input) => {
      if (path.endsWith('/translations')) return structuredClone(cache)
      paid.push(input)
      return { translations: input.paragraphs.map(() => '新译') }
    }
    const queue = new Translation('book', 7, rows, pref, false, lines => {
      const changed = lines.some((line, i) => displayed[i] !== line)
      displayed = lines
      return changed
    })
    queue.focus(...range([]))
    await new Promise(setImmediate)
    assert.deepEqual(displayed, cache.lines)
    assert.deepEqual(paid, [])
    queue.focus(...range(displayed))
    await new Promise(setImmediate)
    assert.deepEqual(paid.map(batch => batch.start), [9])
    assert.deepEqual(paid[0].paragraphs, ['p9', 'p10', 'p11'])
    queue.cancel()
    queue.focus(...range(displayed))
    await new Promise(setImmediate)
    assert.equal(paid.length, 1)
  }
})

test('empty native line metrics still paginate long paragraphs without hidden text or split emoji', () => {
  const rows = ['一个完整的段落。'.repeat(18) + '👋，再见！', 'Words and spaces. '.repeat(7)]
  const lines = text => estimatedLines(text, 275, 19)
  const pages = paginate(blocks(rows, [], 'original'), rows, 158, 32, 12, lines)
  assert.ok(pages.length >= 4)
  assert.equal(pages.flatMap(page => page.blocks.map(block => block.text)).join(''), rows.join(''))
  for (const width of [1, 38, 120, 320]) {
    const text = '👋，你好！🪷，🚀。'.repeat(23)
    const starts = estimatedLines(text, width, 19)
    assert.equal(starts[0],0)
    for (let i = 1; i < starts.length; i++) {
      assert.ok(starts[i] > starts[i-1] && starts[i] < text.length)
      assert.doesNotMatch(text[starts[i]], /[\uDC00-\uDFFF]/)
    }
  }
})
