import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const reader = new URL('../entry/src/main/ets/reader/', import.meta.url)
const source = ['Reading', 'Translation', 'Activity'].map(name =>
  readFileSync(new URL(name + '.ets', reader), 'utf8').replace(/^import .*$/gm, '')).join('\n')
const platform = [
  'export class Cancellation { cancelled = false; cancel() { this.cancelled = true } }',
  'export const folio = { user: {}, read: () => "", write: () => {} }',
  'const util = { generateRandomUUID: () => crypto.randomUUID() }',
  'const i18n = { getTimeZone: () => ({ getID: () => "UTC" }) }',
  'export const Date = class extends globalThis.Date { static now() { return this.time } }'
].join('\n')
const { paragraphs, segments, fingerprint, locate, anchor, blocks, pageFor, paginate, withBoundaries, nextBatch,
  words, scrollBlocks, scrollIndex, Translation, Cancellation, preferences, resetTranslations, localPreference, folio, Activity, flushSessions, Date: clock } =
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
  assert.deepEqual(locate(rows, undefined, 0, 0.5, ''), anchor(2))
  assert.deepEqual(locate(rows, 120, 120, 0, ''), anchor(3, 1))
  assert.deepEqual(locate(rows, undefined, 0, 0, 'ARTH'), anchor(1, 1))
  assert.deepEqual(locate([], undefined, 0, 1, ''), anchor(0))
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
  const translation = new Translation('book', 3, rows, pref, false, lines => { latest = lines })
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
  const queue = new Translation('book', 2, rows, pref, false, (lines, failure) => updates.push({ lines, failure }))
  queue.focus(1, 1)
  await new Promise(setImmediate)
  assert.deepEqual(calls, [1, 3])
  assert.deepEqual(updates.at(-1).lines, [null, 'EN第二', 'third', 'EN第四', 'EN第五'])
  queue.focus(0, 0)
  await new Promise(setImmediate)
  assert.deepEqual(calls, [1, 3, 0])
  const offline = new Translation('book', 2, rows, pref, true, (lines, failure) => updates.push({ lines, failure }))
  offline.focus(0, 1)
  assert.equal(updates.at(-1).lines[0], 'EN第一')
  assert.equal(updates.at(-1).failure, '')
  assert.deepEqual(calls, [1, 3, 0])
  const stale = new Translation('book', 2, rows, { ...pref, cacheKey: 'different' }, true,
    (lines, failure) => updates.push({ lines, failure }))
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
  const job = new Translation('book', 5, ['un', 'deux', 'trois'], profile, false, () => {})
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
    const end = locate(rows, undefined, 0, 1, '')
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
