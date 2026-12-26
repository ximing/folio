import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { gunzipSync } from 'node:zlib'
import test from 'node:test'

const source = ['Library', 'Word'].map(name =>
  readFileSync(new URL('../entry/src/main/ets/components/' + name + '.ets', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '')).join('\n')
const { appendBooks, callbackCode, CATEGORIES, categoryLabels, columns, englishKey, fileDate,
  localCategories, localTags, lookup, matchTags, mergeTags, PAGE_SIZE, percent, recentBook, recentLabel,
  shelfRows, ShelfFilter, splitWidth } =
  await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'))

test('small phone, fold and large split layouts leave room for the shelf and fit whole tiles', () => {
  for (const vp of [280, 320, 360, 390, 560, 679, 680, 740, 820, 960, 1280, 1600, 820, 320]) {
    const detail = splitWidth(vp)
    assert.ok(vp < 680 ? !detail : detail >= 308 && detail <= 440)
    const left = vp - detail
    const count = columns(left)
    const tile = Math.floor((left - 20) / count)
    assert.ok(count >= 2 && count <= 8)
    assert.ok(tile >= 106 && tile * count <= left - 20)
  }
})

test('offline filtering, search escaping, paging and draft isolation', () => {
  const filter = new ShelfFilter()
  filter.q = '星 & 光'
  filter.category = '未分类'
  const draft = filter.copy()
  draft.category = 'uncategorized'
  draft.status = 'ongoing'
  draft.missing = true
  draft.tag = 'a+b'
  assert.equal(filter.category, '未分类')
  const params = new URL('https://folio.example' + draft.path(2)).searchParams
  assert.equal(params.get('q'), filter.q)
  assert.equal(params.get('tag'), 'a+b')
  assert.equal(params.get('offset'), '48')
  assert.equal(params.get('sort'), 'last_read_desc')
  assert.equal(params.get('hasMissingChapters'), 'true')
  const item = { title: '星 & 光', tags: ['a+b'], category: null, serialStatus: 'ongoing', missingChapterCount: 1 }
  assert.deepEqual(draft.local([item, { ...item, missingChapterCount: 0 }, { ...item, category: '其他' }]), [item])
  assert.equal(percent({chapterCount: 12, readingProgress: {chapterIndex: 4, scrollRatio: 0.2}}), 35)
  assert.equal(percent({chapterCount: 0}), 0)
})

test('only a single Folio exchange code is accepted on the mobile callback', () => {
  const prefix = 'folio://auth/callback?'
  const code = 'Aa-Z_0'.repeat(7)
  const url = prefix + 'code=' + code
  assert.equal(callbackCode(url), code)
  for (const uri of [url + '&code=duplicate', prefix + 'oidc_error=denied', prefix + 'code=bad',
    url.replace('auth', 'other'), url.replace('folio:', 'https:'), url + '#fragment']) {
    assert.equal(callbackCode(uri), '')
  }
})

test('bundled ECDICT supports normalized words and irregular lemmas', () => {
  const gz = readFileSync(new URL('../../../packages/api-client/dictionary/ecdict.tsv.gz', import.meta.url))
  const shards = Object.groupBy(gunzipSync(gz).toString('utf8').split('\n'), row => row[0])
  assert.equal(Object.keys(shards).length, 26)
  assert.equal(lookup(shards.w, englishKey('Went')).base, 'go')
  assert.match(lookup(shards.g, 'go').meaning, /去/)
  assert.equal(lookup(shards.c, 'children').base, 'child')
  assert.match(lookup(shards.i, englishKey('I’m')).meaning, /我是/)
  assert.match(lookup(shards.w, englishKey('well‑known')).meaning, /众所周知/)
  assert.equal(englishKey('../bad'), '')
  assert.equal(lookup(shards.z, 'zzzzzz'), null)
})

test('appending pages keeps the selected item, skips repeated ids and does not mutate earlier responses', () => {
  const initial = Array.from({ length: PAGE_SIZE }, (_, i) => ({ id: String(i), title: '第' + i + '本' }))
  const next = Array.from({ length: PAGE_SIZE }, (_, i) => ({ id: String(i + PAGE_SIZE - 1) }))
  const merged = appendBooks(initial, [...next, next[6]])
  assert.equal(merged.length, PAGE_SIZE * 2 - 1)
  assert.equal(merged[PAGE_SIZE - 1], initial[PAGE_SIZE - 1])
  assert.equal(merged.at(-1), next.at(-1))
  assert.equal(initial.length, PAGE_SIZE)
  assert.deepEqual(appendBooks(merged, []), merged)
  for (const width of [280, 320, 679, 680, 820, 1440, 360]) {
    const cols = columns(width - splitWidth(width))
    const rows = shelfRows(merged, cols)
    assert.equal(rows.length, Math.ceil(merged.length / cols))
    assert.deepEqual(rows.flat(), merged)
    assert.ok(rows.every(row => row.length > 0 && row.length <= cols))
  }
  assert.equal(shelfRows(merged, 1).length, merged.length)
})

test('tag search and category counts reflect offline books, including uncategorized titles', () => {
  const books = [
    { tags: ['English', '短篇'], category: '其他' },
    { tags: ['短篇', '散文'], category: null },
    { tags: ['短篇', 'english'], category: '其他' },
  ]
  const tags = localTags(books)
  assert.deepEqual(tags[0], { name: '短篇', count: 3 })
  assert.deepEqual(matchTags(tags, ' EnG '), [{ name: 'English', count: 2 }])
  assert.equal(matchTags(tags, '  ').length, 3)
  assert.equal(matchTags(tags, '无匹配').length, 0)
  const labels = categoryLabels(localCategories(books))
  assert.equal(labels[0], '全部分类')
  assert.equal(labels[CATEGORIES.indexOf('其他') + 1], '其他（2）')
  assert.equal(labels.at(-1), '未分类（1）')
  const filter = new ShelfFilter()
  filter.tag = 'ENGLISH'
  assert.deepEqual(filter.local(books), [books[0], books[2]])
  filter.tag = '短篇'
  filter.category = 'uncategorized'
  assert.deepEqual(filter.local(books), [books[1]])
  const query = new URL(filter.path(3), 'https://folio.example').searchParams
  assert.equal(query.get('offset'), String(3 * PAGE_SIZE))
  assert.equal(query.get('tag'), '短篇')
  assert.equal(query.get('category'), 'uncategorized')
})

test('file and synchronization times use local calendar fields and tolerate missing metadata', () => {
  assert.equal(fileDate('2026-12-26T09:06:08'), '2026-12-26 09:06')
  assert.equal(fileDate(null), '—')
  assert.equal(fileDate('bad date'), '—')
})

test('a default online shelf finds the newest progress even if local progress reorders the page', () => {
  const filter = new ShelfFilter()
  assert.equal(filter.filtered(), false)
  for (const [key, value] of Object.entries({ q: 'a', status: 'unknown', tag: 'a', missing: true, category: '其他' })) {
    const changed = filter.copy()
    changed[key] = value
    assert.equal(changed.filtered(), true)
  }
  const now = Date.parse('2026-12-27T00:00:00Z')
  const one = { readingProgress: { updatedAt: '2026-12-26T12:00:00Z' } }
  const two = { readingProgress: { updatedAt: '2026-12-26T23:57:00Z' } }
  const unread = { updatedAt: '2026-12-26T23:59:40Z' }
  assert.equal(recentBook([unread]), null)
  assert.equal(recentBook([unread, one, two]), two)
  assert.equal(recentLabel(unread, now), '刚刚')
  assert.equal(recentLabel(two, now), '3 分钟前')
  assert.equal(recentLabel(one, now), '12 小时前')
  assert.equal(recentLabel({ updatedAt: 'bad date' }, now), '')
})

test('editing tags preserves existing tags, normalizes new ones and enforces DTO limits', () => {
  const original = ['Source', 'A, B']
  assert.deepEqual(mergeTags(original, 'source，成长、星空; 星空；Light,light\nA'), ['Source', 'A, B', '成长', '星空', 'Light', 'A'])
  assert.deepEqual(original, ['Source', 'A, B'])
  assert.throws(() => mergeTags(original, '目'.repeat(33)), /32/)
  const full = Array.from({length: 20}, (_, n) => String(n))
  assert.deepEqual(mergeTags(full, '0'), full)
  assert.throws(() => mergeTags(full, 'extra'), /20/)
})
