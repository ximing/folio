import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

async function feature(name) {
  const source = readFileSync(new URL('../entry/src/main/ets/features/' + name + '.ets', import.meta.url), 'utf8')
  return import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'))
}

const { monthGrid, duration } = await feature('Calendar')
const { safeView, aliases, quoteFrom } = await feature('Notebook')
const { validLink, jobPercent, hasWork } = await feature('Discovery')
const { modelInput } = await feature('ModelForm')

test('month calendar starts on Sunday and includes empty days without imputing time', () => {
  const month = monthGrid({ year: 2024, month: 2, days: [{ date: '2024-02-29', activeSeconds: 3700 }] })
  assert.equal(month.length, 33)
  assert.equal(month[3].day, 0)
  assert.equal(month[4].date, '2024-02-01')
  assert.equal(month[4].activeSeconds, 0)
  assert.equal(month.at(-1).activeSeconds, 3700)
  assert.equal(duration(3700), '1 小时 1 分')
  assert.equal(duration(0), '0 秒')
  assert.equal(monthGrid({ year: 2026, month: 2, days: [] }).length, 28)
})

test('only accept a graph for the exact offline position, never a later fact', () => {
  const graph = {
    bookId: 'volume', cacheKey: 'volume:2:7:part',
    view: { chapterIndex: 2, paragraphIndex: 7, fullChapter: false },
    characters: [{ excerpts: [{ chapterIndex: 2, paragraphIndex: 7 }] }],
    relations: []
  }
  assert.ok(safeView(graph, 'volume', 2, 7, true))
  assert.ok(!safeView(graph, 'volume', 2, 6, false))
  assert.ok(!safeView(graph, 'volume', 2, 8, true))
  assert.ok(!safeView(graph, 'other', 2, 7, false))
  graph.relations.push({ chapterIndex: 2, paragraphIndex: 8 })
  assert.ok(!safeView(graph, 'volume', 2, 7, true))
  graph.relations.length = 0
  graph.characters[0].excerpts[0].chapterIndex = 3
  assert.ok(!safeView(graph, 'volume', 2, 7, false))
})

test('character quotes must be contiguous original text, up to 200 units', () => {
  assert.equal(quoteFrom('第一场雨。', ' 第一场 '), '第一场')
  assert.throws(() => quoteFrom('第一场雨。', '第一雨'))
  assert.throws(() => quoteFrom('甲'.repeat(201), '甲'.repeat(201)))
  assert.deepEqual(aliases('甲、乙， 丙, '), ['甲', '乙', '丙'])
})

test('job links allow HTTP(S) only and progress handles zero or updated chapter counts', () => {
  assert.ok(validLink('https://books.example/1?q=a'))
  assert.ok(!validLink('https:///title'))
  assert.ok(!validLink('file://books.example'))
  assert.ok(!validLink('https://books.example/a b'))
  assert.equal(jobPercent({ status: 'completed', totalChapters: 0, fetchedChapters: 0 }), 100)
  assert.equal(jobPercent({ status: 'pending', totalChapters: 0, fetchedChapters: 0 }), 0)
  assert.equal(jobPercent({ totalChapters: 10, fetchedChapters: 11 }), 100)
  assert.ok(hasWork({ status: 'running' }))
  assert.ok(!hasWork({ status: 'partial_completed' }))
})

test('translation keys may only be reused with an identical provider and endpoint', () => {
  const url = 'https://models.example/v1'
  const saved = { providerId: 'custom', apiKeySet: true, baseUrl: url }
  const submit = (provider, endpoint, target = 'en', params = '') =>
    modelInput(saved, provider, 'model-v1', endpoint, '', 'zh', target, params)
  const input = submit('custom', url, 'en', '{"temperature":0.2}')
  assert.equal(input.baseUrl, url)
  assert.deepEqual(input.parameters, { temperature: 0.2 })
  assert.ok(!('apiKey' in input))
  assert.throws(() => submit('openai', ''))
  assert.throws(() => submit('custom', 'https://other.example/v1'))
  assert.throws(() => submit('custom', url, 'zh'))
  assert.throws(() => submit('custom', url, 'en', '[]'))
  assert.throws(() => submit('custom', url, 'en', '{'))
})
