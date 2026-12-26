import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { asset, rcp } from './data-kit.mjs'

// The non-UI ArkTS files use erasable types. Link them in one scope so the
// same tests can run on Node 22+ without a JS build or an installed SDK.
const entry = new URL('../entry/src/main/ets/data/', import.meta.url)
const adapters = new URL('./data-kit.mjs', import.meta.url)
const modules = ['Rules', 'Transport', 'Storage', 'ChapterCache', 'ProgressStore', 'Folio', '../reader/Resume']
const source = modules.map(name => readFileSync(new URL(name + '.ets', entry), 'utf8')
  .replace(/^(import |export \{).*$/gm, '')).join('\n')
const js = "import { fs, hash, cryptoFramework, util, buffer, asset, rcp } from '" + adapters.href + "'\n" +
  stripTypeScriptTypes(source)
const { folio, Cancellation, resumeBook, ReadingPosition, bookPercent, normalizeBase, Session, ProgressStore, matchText, checkRevision, keyHash, Folio } =
  await import('data:text/javascript;base64,' + Buffer.from(js + '\nexport { Folio }').toString('base64'))

const server = 'https://reader.example'
const user = { id: 'reader' }
const bookId = 'c3b73208-978d-4743-a087-b848f62502e1'
const credentials = { userId: user.id, base: server, accessToken: 'initial', refreshToken: 'renew' }
function home(t) {
  const filesDir = mkdtempSync(join(tmpdir(), 'folio-data-'))
  t.after(() => rmSync(filesDir, { recursive: true, force: true }))
  asset.removeSync()
  return { filesDir }
}

test('normalize HTTPS origins and reject paths, userinfo, loose ports and insecure schemes', () => {
  assert.equal(normalizeBase(' HTTPS://Reader.Example:443/ '), server)
  assert.equal(normalizeBase(server + ':8090'), server + ':8090')
  for (const path of ['http://reader.example', server + '/test', server + '@other.example',
    server + '?next=1', server + '#secret', server + ':65536', server + '\\@another.example']) {
    assert.throws(() => normalizeBase(path))
  }
})

test('concurrent expired requests refresh once, replay once, and store the new credential', async () => {
  const session = new Session(credentials)
  let refreshed = 0
  rcp.respond = async req => {
    if (req.configuration.transfer.autoRedirect) throw new Error('Unexpected redirect')
    if (req.url === server + '/api/auth/refresh') {
      refreshed++
      return [200, { user, accessToken: 'next' }]
    }
    return req.headers.authorization === 'Bearer next' ? [200, 7] : [401, {}]
  }
  const both = await Promise.all([session.request('/api/a'), session.request('/api/b')])
  assert.deepEqual(both, [7, 7])
  assert.equal(asset.entries.length, 1)
  assert.equal(refreshed, 1)
})

test('refresh rejection and PAT rejection expire the session without credential loops', async () => {
  for (const token of ['initial', 'flo_fixture']) {
    const session = new Session({ ...credentials, accessToken: token })
    let calls = 0
    rcp.respond = async () => { calls++; return [401, {}] }
    await assert.rejects(session.request('/api/test'), { status: 401 })
    await assert.rejects(session.request('/api/test'), { status: 401 })
    assert.equal(session.expired, true)
    assert.equal(calls, token === 'initial' ? 2 : 1)
  }
})

test('verified offline chapter byte ranges survive a restart and failed update, isolated by origin and user', async t => {
  const context = home(t)
  const one = '月亮🌒\n', two = 'Peter 读 Peter Pan'
  const bytes = Buffer.from(one + two)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const book = { id: bookId, userId: user.id, contentSha256: digest, fileSizeBytes: bytes.length, chapterCount: 2 }
  const chapters = [
    { index: 0, title: '一', byteOffset: 0, byteLength: Buffer.byteLength(one) },
    { index: 1, title: '二', byteOffset: Buffer.byteLength(one), byteLength: Buffer.byteLength(two) }
  ]
  const toc = { bookId, total: 2, chapters }
  const online = async req => req.url.endsWith('/me') ? [200, user] :
    req.url.endsWith('/chapters') ? [200, toc] : [200, bytes]
  rcp.respond = online
  await folio.init(context)
  t.after(() => folio.logout())
  await folio.pat(server, 'flo_fixture')
  rcp.respond = async () => [200, { ...chapter(1), totalChapters: 2 }]
  await folio.chapter(book, 1)
  assert.equal(readdirSync(cacheFolder(context)).length, 1)
  rcp.respond = online
  await folio.download(book, () => {})
  assert.equal(readdirSync(cacheFolder(context)).length, 0)
  let fetches = 0
  rcp.respond = async () => { fetches++; throw new Error('offline') }
  folio.prefetchNeighbors(book, 0)
  assert.equal((await folio.chapter(book, 1)).content, two)
  assert.equal(fetches, 0)
  rcp.respond = online
  folio.write('translation-' + bookId + '-0', two)
  await assert.rejects(folio.download({ ...book, contentSha256: 'b'.repeat(64) }, () => {}), /校验/)
  assert.throws(() => checkRevision(book, { ...toc, chapters: [chapters[0], { ...chapters[1], byteOffset: 500 }] }))
  rcp.respond = async () => { throw new Error('offline') }
  const app = new Folio()
  assert.deepEqual(await app.init(context), user)
  assert.equal(app.offlineBooks().length, 1)
  assert.equal((await app.chapter(book, 1)).content, two)
  assert.equal((await app.search(book, 'peter'))[0].matchCount, 2)
  assert.equal(matchText(chapters[0], one, ''), null)
  await app.logout()
  rcp.respond = online
  await app.pat('https://other.example', 'flo_fixture')
  assert.equal(app.offlineBooks().length, 0)
  assert.equal(app.read('translation-' + bookId + '-0'), '')
  await app.logout()
  rcp.respond = async () => [200, { id: 'other' }]
  await app.pat(server, 'flo_other')
  assert.equal(app.offlineBooks().length, 0)
  assert.equal(app.read('translation-' + bookId + '-0'), '')
  await app.logout()
  rcp.respond = online
  await app.pat(server, 'flo_fixture')
  assert.equal(app.read('translation-' + bookId + '-0'), two)
  await app.clearTranslations(bookId)
  assert.equal(app.read('translation-' + bookId + '-0'), '')
  assert.equal(app.offlineBooks().length, 1)
  app.write('translation-' + bookId + '-0', two)
  await app.clear()
  assert.equal(app.offlineBooks().length, 0)
  assert.equal(app.read('translation-' + bookId + '-0'), '')
})

test('offline progress retry never overwrites a newer remote bookmark and preserves source coordinates', async t => {
  const { filesDir } = home(t)
  const local = { chapterIndex: 2, paragraphIndex: 8, paragraphOffset: 6, scrollRatio: 0.2,
    updatedAt: '2026-10-02T12:00:00Z' }
  const remote = { ...local, paragraphIndex: 12, updatedAt: '2026-10-02T13:00:00Z' }
  const offline = new ProgressStore(filesDir, { request: async () => { throw new Error('offline') } })
  await offline.save(bookId, local)
  const puts = []
  const serverSession = {
    request: async (_url, method, body) => {
      if (method === 'PUT') {
        puts.push(body)
        return { ...body, updatedAt: '2026-10-02T14:10:00Z' }
      }
      return { readingProgress: remote }
    }
  }
  const online = new ProgressStore(filesDir, serverSession)
  assert.deepEqual(online.merge({ id: bookId }).readingProgress, local)
  await online.sync()
  assert.deepEqual(online.merge({ id: bookId }).readingProgress, remote)
  assert.deepEqual(puts, [])
  await offline.save(bookId, { ...local, updatedAt: '2026-10-02T14:00:00Z' })
  const again = new ProgressStore(filesDir, serverSession)
  await again.sync()
  assert.deepEqual(puts, [{ chapterIndex: 2, scrollRatio: 0.2, paragraphIndex: 8, paragraphOffset: 6 }])
})

test('logout prevents an in-flight refresh from reviving an earlier user', async () => {
  const session = new Session(credentials)
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  rcp.respond = async req => {
    if (req.url.endsWith('/logout')) return [204, null]
    if (req.url.endsWith('/refresh')) {
      started.resolve()
      return finish.promise
    }
    return [401, {}]
  }
  const delayed = session.request('/api/books')
  await started.promise
  await session.close()
  finish.resolve([200, { user, accessToken: 'late' }])
  await assert.rejects(delayed, /账号已切换/)
  assert.equal(asset.entries.length, 0)
})

test('writes are ordered and intermediate scroll positions coalesce', async t => {
  const { filesDir } = home(t)
  const finish = Promise.withResolvers()
  const puts = []
  const session = {
    request: async (_url, _method, body) => {
      puts.push(body.paragraphIndex)
      if (puts.length === 1) await finish.promise
      return { ...body, updatedAt: '2026-10-02T13:00:00Z' }
    }
  }
  const queue = new ProgressStore(filesDir, session)
  const pending = [3, 4, 8].map(paragraphIndex => queue.save(bookId, {
    chapterIndex: 1, paragraphIndex, scrollRatio: 0, updatedAt: '2026-10-02T12:00:00Z'
  }))
  assert.deepEqual(puts, [3])
  finish.resolve()
  await Promise.all(pending)
  assert.deepEqual(puts, [3, 8])
  assert.equal(new ProgressStore(filesDir, session).merge({ id: bookId }).readingProgress.paragraphIndex, 8)
})

const volume = { id: bookId, userId: user.id, contentSha256: 'a'.repeat(64), chapterCount: 150 }
const chapter = index => ({
  bookId, index, title: '章 ' + index, content: '正文 ' + index, wordCount: 4,
  prevIndex: index ? index - 1 : null, nextIndex: index + 1 < volume.chapterCount ? index + 1 : null,
  totalChapters: volume.chapterCount
})

async function openShelf(context, base = server, account = user) {
  const app = new Folio()
  const restored = await app.init(context)
  if (!restored) {
    rcp.respond = async () => [200, account]
    await app.pat(base, 'flo_fixture')
  }
  return app
}

function cacheFolder(context) {
  return join(context.filesDir, 'folio', keyHash(server + '\n' + user.id), 'chapters')
}

test('prefetch only reads adjacent source chapters and shares ongoing work with the reader', async t => {
  const app = await openShelf(home(t))
  const gate = Promise.withResolvers()
  const seen = []
  rcp.respond = async req => {
    assert.equal(req.method, 'GET')
    assert.ok(req.url.startsWith(server + '/api/books/' + bookId + '/chapters/'))
    const index = Number(req.url.split('/').at(-1))
    seen.push(index)
    await gate.promise
    return [200, chapter(index)]
  }
  app.prefetchNeighbors(volume, 5)
  app.prefetchNeighbors(volume, 5)
  const active = [4, 6, 7].map(index => app.chapter(volume, index))
  gate.resolve()
  assert.deepEqual(await Promise.all(active), [4, 6, 7].map(chapter))
  assert.deepEqual(seen, [6, 7, 4])
  app.prefetchNeighbors(volume, 0)
  app.prefetchNeighbors(volume, 149)
  await Promise.all([1, 2, 148].map(index => app.chapter(volume, index)))
  assert.deepEqual(seen, [6, 7, 4, 1, 2, 148])
  assert.deepEqual(app.offlineBooks(), [])
})

test('single chapters persist across restart, isolated by revision, server and account', async t => {
  const context = home(t)
  const app = await openShelf(context)
  rcp.respond = async () => [200, chapter(1)]
  await app.chapter(volume, 1)
  const restored = await openShelf(context)
  const offline = async () => { throw new Error('offline') }
  rcp.respond = offline
  assert.deepEqual(await restored.chapter(volume, 1), chapter(1))
  await assert.rejects(restored.chapter({ ...volume, contentSha256: 'b'.repeat(64) }, 1), { status: 0 })
  await restored.logout()
  for (const [base, account] of [['https://other.example', user], [server, { id: 'another' }]]) {
    const separate = await openShelf(context, base, account)
    rcp.respond = offline
    await assert.rejects(separate.chapter({ ...volume, userId: account.id }, 1), { status: 0 })
    await separate.logout()
  }
  const same = await openShelf(context)
  rcp.respond = offline
  assert.deepEqual(await same.chapter(volume, 1), chapter(1))
  await same.remove(volume)
  await assert.rejects(same.chapter(volume, 1), { status: 0 })
  assert.deepEqual(readdirSync(cacheFolder(context)), [])
})

test('chapter cache bounds memory and disk, repairs invalid entries and skips oversized UTF-8', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const dir = cacheFolder(context)
  const online = async req => [200, chapter(Number(req.url.split('/').at(-1)))]
  const offline = async () => { throw new Error('offline') }
  rcp.respond = online
  for (let i = 0; i < 24; i++) await app.chapter(volume, i)
  await app.chapter(volume, 0)
  await app.chapter(volume, 24)
  const names = readdirSync(dir).sort()
  for (const entry of names.slice(0, 2)) writeFileSync(join(dir, entry), '{')
  rcp.respond = offline
  assert.deepEqual(await app.chapter(volume, 0), chapter(0))
  await assert.rejects(app.chapter(volume, 1), { status: 0 })
  rcp.respond = online
  const restored = await openShelf(context)
  assert.deepEqual(await restored.chapter(volume, 0), chapter(0))
  const reopened = await openShelf(context)
  rcp.respond = offline
  assert.deepEqual(await reopened.chapter(volume, 0), chapter(0))
  rcp.respond = online
  for (let i = 0; i < 130; i++) await reopened.chapter(volume, i)
  assert.equal(readdirSync(dir).length, 128)
  rcp.respond = async () => [200, { ...chapter(130), content: '书'.repeat(200000) }]
  assert.equal((await reopened.chapter(volume, 130)).content.length, 200000)
  rcp.respond = offline
  await assert.rejects(reopened.chapter(volume, 130), { status: 0 })
  const final = await openShelf(context)
  assert.deepEqual(await final.chapter(volume, 129), chapter(129))
  await final.clear()
  assert.equal(readdirSync(dir).length, 0)
  await assert.rejects(final.chapter(volume, 129), { status: 0 })
})

test('clearing an in-flight chapter cannot refill the cache or replace a newer request', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const old = Promise.withResolvers()
  rcp.respond = async () => old.promise
  const pending = app.chapter(volume, 2)
  await app.clear()
  rcp.respond = async () => [200, chapter(2)]
  await app.chapter(volume, 2)
  old.resolve([200, { ...chapter(2), content: 'old' }])
  await pending
  rcp.respond = async () => { throw new Error('offline') }
  assert.deepEqual(await app.chapter(volume, 2), chapter(2))
  assert.deepEqual(await (await openShelf(context)).chapter(volume, 2), chapter(2))
})

test('opening the old shelf entry takes the latest device position and never writes it back on restore', async t => {
  await folio.init(home(t))
  rcp.respond = async () => [200, user]
  await folio.pat(server, 'flo_fixture')
  t.after(() => folio.logout())
  const shelf = { ...volume, readingProgress: { chapterIndex: 9, scrollRatio: 0.2, updatedAt: '2026-11-01' } }
  const remote = { chapterIndex: 11, paragraphIndex: 1, paragraphOffset: 2, scrollRatio: 0.75, updatedAt: '2026-11-02' }
  const requests = []
  rcp.respond = async request => {
    requests.push([request.method, request.url])
    return [200, { ...volume, readingProgress: remote }]
  }
  const current = await resumeBook(shelf, new Cancellation())
  assert.deepEqual(current.readingProgress, remote)
  const position = new ReadingPosition()
  const rows = ['甲', '乙丙丁戊']
  for (const offset of [2, 0, 2]) {
    assert.equal(position.mark(11, rows, { paragraph: 1, offset }, false), false)
    assert.equal(position.take(), null)
  }
  await folio.sync()
  assert.deepEqual(requests, [['GET', server + '/api/books/' + bookId]])
  rcp.respond = async () => { throw Error('offline') }
  assert.deepEqual((await resumeBook(shelf, new Cancellation())).readingProgress, remote)
  // A newer local bookmark can also be earlier in the book.
  const local = { ...remote, chapterIndex: 6, updatedAt: '2026-11-03' }
  await folio.saveProgress(shelf, local)
  rcp.respond = async () => [200, { ...volume, readingProgress: remote }]
  assert.deepEqual((await resumeBook(shelf, new Cancellation())).readingProgress, local)
})

test('a user move survives a reflow, flushes once and reports a bounded whole-book percentage', () => {
  const position = new ReadingPosition()
  const rows = ['第一段', '第二段。']
  assert.equal(position.mark(2, rows, { paragraph: 1, offset: 2 }, true), true)
  assert.equal(position.mark(2, rows, { paragraph: 0, offset: 0 }, false), false)
  const saved = position.take()
  assert.equal(saved.paragraphIndex, 1)
  assert.equal(saved.paragraphOffset, 2)
  assert.equal(saved.scrollRatio, 0.75)
  assert.equal(position.take(), null)
  assert.equal(position.mark(3, [], { paragraph: 0, offset: 0 }, true), false)
  assert.equal(bookPercent(2, 5, saved.scrollRatio), 55)
  assert.equal(bookPercent(3, 5, 0), 60)
  assert.equal(bookPercent(0, 0, 1), 0)
  assert.equal(bookPercent(4, 5, 1), 100)
})

test('cancelling a translation aborts its transport and blocks authentication retries without affecting peers', async () => {
  const session = new Session(credentials)
  const operation = new Cancellation()
  const gate = Promise.withResolvers()
  const requestUrls = []
  rcp.respond = async req => {
    requestUrls.push(req.url)
    return req.url.endsWith('/translate') ? gate.promise : [200, 7]
  }
  const create = rcp.createSession
  let cancelled = 0
  rcp.createSession = () => ({ ...create(), cancel() { cancelled++ } })
  try {
    const pending = session.request('/api/translate', 'POST', {}, operation)
    const peer = session.request('/api/other')
    operation.cancel()
    gate.resolve([401, {}])
    await assert.rejects(pending, /已取消/)
    await assert.rejects(session.request('/api/translate', 'POST', {}, operation), /已取消/)
    assert.equal(await peer, 7)
    assert.equal(cancelled, 1)
    assert.deepEqual(requestUrls, [server + '/api/translate', server + '/api/other'])
  } finally {
    rcp.createSession = create
  }
})
