import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { asset, rcp, request } from './data-kit.mjs'

// The non-UI ArkTS files use erasable types. Link them in one scope so the
// same tests can run on Node 22+ without a JS build or an installed SDK.
const entry = new URL('../entry/src/main/ets/data/', import.meta.url)
const adapters = new URL('./data-kit.mjs', import.meta.url)
const modules = ['Rules', 'Transport', 'AgentTransfer', 'Storage', 'ChapterCache', 'ProgressStore', 'Folio', '../reader/Resume']
const source = modules.map(name => readFileSync(new URL(name + '.ets', entry), 'utf8')
  .replace(/^(import |export \{).*$/gm, '')).join('\n')
const js = "import { fs, hash, cryptoFramework, util, buffer, asset, rcp, request } from '" + adapters.href + "'\n" +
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
  return { filesDir, cacheDir: filesDir }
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
  await folio.download(book)
  assert.equal(readdirSync(cacheFolder(context)).length, 0)
  let fetches = 0
  rcp.respond = async () => { fetches++; throw new Error('offline') }
  folio.prefetchNeighbors(book, 0)
  assert.equal((await folio.chapter(book, 1)).content, two)
  assert.equal(fetches, 0)
  rcp.respond = online
  folio.write('translation-' + bookId + '-0', two)
  await assert.rejects(folio.download({ ...book, contentSha256: 'b'.repeat(64) }), /校验/)
  assert.throws(() => checkRevision(book, { ...toc, chapters: [chapters[0], { ...chapters[1], byteOffset: 500 }] }))
  rcp.respond = async () => { throw new Error('offline') }
  const app = new Folio()
  assert.deepEqual(await app.init(context), user)
  assert.equal(app.offlineBooks().length, 1)
  assert.equal((await app.chapter(book, 1)).content, two)
  assert.equal((await app.search(book, 'peter')).matches[0].matchCount, 2)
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

function edition(number, count = 1) {
  const id = bookId.slice(0, -1) + number
  const text = '月色 AaAaA ' + number + '\n'
  const length = Buffer.byteLength(text)
  const bytes = Buffer.from(text.repeat(count))
  const book = {
    id, title: '书 ' + number, userId: user.id, chapterCount: count, fileSizeBytes: bytes.length,
    contentSha256: createHash('sha256').update(bytes).digest('hex')
  }
  const chapters = Array.from({ length: count }, (_, index) => ({
    index, title: '第' + (index + 1) + '章', byteOffset: index * length, byteLength: length, wordCount: 5
  }))
  return { book, bytes, toc: { bookId: id, total: count, chapters } }
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve))

test('different books download concurrently and a retry is isolated from the cancelled transfer', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const a = edition(1), b = edition(2)
  const transfers = []
  let listings = 0
  rcp.respond = async req => {
    const item = req.url.includes(a.book.id) ? a : b
    if (req.url.endsWith('/chapters')) {
      listings++
      return [200, item.toc]
    }
    const gate = Promise.withResolvers()
    transfers.push({ file: req.destination.file, progress: req.configuration.tracing.httpEventsHandler.onDownloadProgress,
      finish: () => gate.resolve([200, item.bytes]) })
    return gate.promise
  }
  const events = []
  const changed = []
  const unsubscribe = app.subscribeDownloads((list, libraryChanged) => {
    events.push(list)
    changed.push(libraryChanged)
  })
  const first = app.download(a.book)
  const duplicate = app.download(a.book)
  const second = app.download(b.book)
  await nextTurn()
  assert.equal(listings, 2)
  assert.equal(transfers.length, 2)
  assert.deepEqual(events[0], [])
  assert.equal(changed[0], true)
  assert.deepEqual(events.at(-1).map(row => row.title), ['书 1', '书 2'])
  transfers[0].progress(a.bytes.length, a.bytes.length / 2)
  transfers[1].progress(b.bytes.length, b.bytes.length)
  assert.deepEqual(events.at(-1).map(row => row.percent), [50, 99])
  assert.equal(changed.at(-1), false)
  const late = []
  const detach = app.subscribeDownloads(list => late.push(list))
  assert.deepEqual(late[0], events.at(-1))
  detach()
  await assert.rejects(app.download({ ...a.book, contentSha256: 'b'.repeat(64) }), /版本/)
  const cancelled = Promise.all([assert.rejects(first, /取消/), assert.rejects(duplicate, /取消/)])
  app.cancelDownload(a.book.id)
  assert.deepEqual(events.at(-1).map(row => row.bookId), [b.book.id])
  const retry = app.download(a.book)
  await nextTurn()
  assert.notEqual(transfers[0].file, transfers[2].file)
  transfers[0].finish()
  await cancelled
  assert.deepEqual(events.at(-1).map(row => row.percent), [99, 0])
  transfers[1].finish()
  await second
  assert.equal(app.isOffline(b.book), true)
  assert.equal(changed.at(-1), true)
  assert.deepEqual(events.at(-1).map(row => row.bookId), [a.book.id])
  transfers[2].finish()
  await retry
  assert.deepEqual(events.at(-1), [])
  assert.equal(app.offlineBooks().length, 2)
  assert.equal(late.length, 1)
  await app.download(a.book)
  assert.equal(listings, 3)
  unsubscribe()
  const before = events.length
  await app.remove(a.book)
  assert.equal(events.length, before)
  assert.deepEqual(app.offlineBooks().map(book => book.id), [b.book.id])
})

test('clear and logout stop both index and body requests without leaving a partial book', async t => {
  const context = home(t)
  const a = edition(3), b = edition(4)
  for (const action of ['clear', 'logout']) {
    const app = await openShelf(context)
    const listing = Promise.withResolvers()
    const body = Promise.withResolvers()
    let bodyCount = 0
    rcp.respond = async req => {
      if (req.url.includes(a.book.id)) return listing.promise
      if (req.url.endsWith('/chapters')) return [200, b.toc]
      bodyCount++
      return body.promise
    }
    const states = []
    app.subscribeDownloads(rows => states.push(rows))
    const first = app.download(a.book)
    const second = app.download(b.book)
    await nextTurn()
    assert.equal(bodyCount, 1)
    await app[action]()
    assert.deepEqual(states.at(-1), [])
    const count = states.length
    listing.resolve([200, a.toc])
    body.resolve([200, b.bytes])
    await Promise.all([assert.rejects(first, /取消/), assert.rejects(second, /取消/)])
    assert.equal(states.length, count)
    assert.deepEqual(readdirSync(join(cacheFolder(context), '..', 'books')), [])
    assert.deepEqual(app.offlineBooks(), [])
  }
})

test('offline search counts all non-overlapping hits, caps displayed chapters, and can be cancelled', async t => {
  const app = await openShelf(home(t))
  const item = edition(5, 53)
  rcp.respond = async req => req.url.endsWith('/chapters') ? [200, item.toc] : [200, item.bytes]
  await app.download(item.book)
  const result = await app.search(item.book, ' aa ')
  assert.equal(result.bookId, item.book.id)
  assert.equal(result.query, 'aa')
  assert.equal(result.matches.length, 50)
  assert.equal(result.matches.at(-1).chapterIndex, 49)
  assert.equal(result.totalMatches, 106)
  assert.equal(result.truncated, true)
  assert.deepEqual(await app.search(item.book, 'x'), { bookId: item.book.id, query: 'x', matches: [], totalMatches: 0, truncated: false })
  const cancellation = new Cancellation()
  const pending = app.search(item.book, '月', cancellation)
  cancellation.cancel()
  await assert.rejects(pending, /取消/)
  await assert.rejects(app.search(item.book, 'a'.repeat(101)), /100/)
  const remote = { bookId, query: 'aa', matches: result.matches.slice(0, 1), totalMatches: 3, truncated: true }
  rcp.respond = async () => [200, remote]
  assert.deepEqual(await app.search(volume, ' aa '), remote)
})

test('registration optionally sends a trimmed nickname and refresh preserves account identity', async t => {
  const context = home(t)
  const app = new Folio()
  await app.init(context)
  const submissions = []
  rcp.respond = async req => {
    submissions.push(JSON.parse(req.content))
    return [200, { user, accessToken: 'flo_fixture' }]
  }
  await app.login(server, 'reader@example.test', 'test-only', false, '忽略')
  await app.logout()
  await app.login(server, 'reader@example.test', 'test-only', true, '   ')
  await app.logout()
  const previous = await app.login(server, 'reader@example.test', 'test-only', true, ' 柳真 ')
  assert.deepEqual(submissions.map(entry => entry.displayName), [undefined, undefined, '柳真'])
  const updated = { ...user, displayName: '北山', email: 'new@example.test', createdAt: '2025-01-01' }
  rcp.respond = async () => [200, updated]
  assert.deepEqual(await app.refreshProfile(), updated)
  assert.equal(app.user, previous)
  assert.equal(previous.displayName, '北山')
  rcp.respond = async () => [200, { ...updated, id: 'someone-else', displayName: '其他人' }]
  await assert.rejects(app.refreshProfile(), /切换/)
  rcp.respond = async () => { throw new Error('offline') }
  await assert.rejects(app.refreshProfile(), { status: 0 })
  assert.deepEqual(await new Folio().init(context), updated)
})

test('cache clearing preserves the per-account reading queue and preferences, without leaking progress on switch', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const queue = JSON.stringify([{ bookId, clientEventId: 'pending', activeSeconds: 12 }])
  const mode = 'translation-mode-' + bookId
  const translated = 'translation-' + bookId + '-0-abc-en'
  const notebook = 'notebook:' + bookId + ':' + volume.contentSha256
  const stats = 'stats:/api/reading/summary'
  app.write('reading-queue', queue)
  app.write('reader-style', 'paper')
  app.write(mode, 'bilingual')
  for (const key of [translated, notebook, stats]) app.write(key, 'cached')
  await app.clearTranslations(bookId)
  assert.equal(app.read(translated), '')
  assert.equal(app.read(notebook), 'cached')
  await app.remove(volume)
  assert.equal(app.read(notebook), '')
  assert.equal(app.read(stats), 'cached')
  await app.clear()
  assert.equal(app.read(stats), '')
  assert.equal(app.read(mode), 'bilingual')
  assert.equal(app.read('reading-queue'), queue)
  assert.equal(app.read('reader-style'), 'paper')
  const progress = { chapterIndex: 3, scrollRatio: 0.5, updatedAt: '2026-12-07' }
  const stale = { ...volume, readingProgress: progress }
  app.withProgress(stale)
  await app.logout()
  const other = await openShelf(context, server, { id: 'other' })
  assert.equal(other.read('reading-queue'), '')
  other.withProgress(stale)
  const own = { ...volume, userId: 'other' }
  assert.equal(other.withProgress(own).readingProgress, undefined)
  await other.clear()
  await other.logout()
  const restored = await openShelf(context)
  assert.equal(restored.read('reading-queue'), queue)
  assert.deepEqual(restored.withProgress(volume).readingProgress, progress)
})

test('an offline search cannot return private text after the account changes', async t => {
  const app = await openShelf(home(t))
  const item = edition(7, 20)
  rcp.respond = async req => req.url.endsWith('/chapters') ? [200, item.toc] : [200, item.bytes]
  await app.download(item.book)
  const pending = app.search(item.book, '月色')
  await app.logout()
  await assert.rejects(pending, /切换/)
})

function importFile(context) {
  const path = join(context.cacheDir, 'folio-import-' + bookId + '.txt')
  writeFileSync(path, '沿江的信\n\n第一章\n有一封信。')
  return path
}

test('TXT import uses a local multipart path on each attempt, including after a token refresh', async t => {
  const context = home(t)
  const path = importFile(context)
  const app = new Folio()
  await app.init(context)
  rcp.respond = async () => [200, { ...credentials, user }]
  await app.login(server, 'reader@example.test', 'test-only')
  const requests = []
  rcp.respond = async request => {
    requests.push(request)
    if (request.url.endsWith('/auth/refresh')) return [200, { user, accessToken: 'next' }]
    return requests.length === 1 ? [401, {}] : [201, volume]
  }
  const result = await app.uploadText(path, '沿江的信 1.TXT', ' 沿江的信 ', ' 柳真 ', new Cancellation())
  assert.deepEqual(result, volume)
  const [first, refresh, second] = requests
  assert.equal(requests.length, 3)
  assert.equal(first.headers.authorization, 'Bearer initial')
  assert.equal(second.headers.authorization, 'Bearer next')
  assert.equal(refresh.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(refresh.content), { refreshToken: 'renew' })
  assert.notEqual(first.content, second.content)
  for (const request of [first, second]) {
    assert.equal(request.url, server + '/api/books/upload')
    assert.equal(request.method, 'POST')
    assert.equal(request.configuration.transfer.autoRedirect, false)
    assert.equal(request.headers['content-type'], undefined)
    assert.ok(request.content instanceof rcp.MultipartForm)
    assert.deepEqual(request.content.fields, {
      file: { contentOrPath: path, contentType: 'text/plain', remoteFileName: '沿江的信 1.TXT' },
      title: '沿江的信', author: '柳真', onDuplicate: 'error'
    })
  }
})

test('TXT import rejects unsafe paths, symlinks, empty files and invalid metadata locally', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const path = importFile(context)
  let calls = 0
  rcp.respond = async () => { calls++; return [201, volume] }
  const upload = (file, name = '书.txt', title = '', author = '') =>
    app.uploadText(file, name, title, author, new Cancellation())
  for (const file of ['file://' + path, path + '.bak', context.cacheDir + '/other.txt',
    context.cacheDir + '/x/../folio-import-' + bookId + '.txt', path.replace('folio-import-', 'folio/')]) {
    await assert.rejects(upload(file), /路径/)
  }
  for (const name of ['book.epub', '../book.txt', 'book\\file.txt', 'bad".txt', 'bad\r\nheader.txt']) {
    await assert.rejects(upload(path, name), /TXT/)
  }
  await assert.rejects(upload(path, '书.txt', '书'.repeat(201)), /200/)
  await assert.rejects(upload(path, '书.txt', '', '名'.repeat(121)), /120/)
  writeFileSync(path, '')
  await assert.rejects(upload(path), /为空/)
  rmSync(path)
  await assert.rejects(upload(path), /不可用/)
  const other = join(context.cacheDir, 'other.txt')
  writeFileSync(other, 'private')
  symlinkSync(other, path)
  await assert.rejects(upload(path), /无效/)
  assert.equal(calls, 0)
})

test('TXT import leaves missing metadata for inference and never replaces a duplicate', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const path = importFile(context)
  const requests = []
  rcp.respond = async request => {
    requests.push(request)
    return [409, { error: { message: '重复的书籍' } }]
  }
  await assert.rejects(app.uploadText(path, '书.txt', '  ', '', new Cancellation()),
    { status: 409, message: '重复的书籍' })
  assert.equal(requests.length, 1)
  assert.deepEqual(Object.keys(requests[0].content.fields).sort(), ['file', 'onDuplicate'])
  assert.equal(requests[0].content.fields.onDuplicate, 'error')
})

test('TXT import aborts on explicit cancellation and logout and never replays late responses', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const path = importFile(context)
  let attempts = 0
  for (const logout of [false, true]) {
    const gate = Promise.withResolvers()
    rcp.respond = async () => { attempts++; return gate.promise }
    const operation = new Cancellation()
    const pending = app.uploadText(path, '书.txt', '', '', operation)
    if (logout) await app.logout()
    else operation.cancel()
    assert.equal(operation.cancelled, true)
    gate.resolve(logout ? [201, volume] : [401, {}])
    await assert.rejects(pending, /取消|切换/)
    assert.equal(app.expired, false)
    await assert.rejects(app.uploadText(path, '书.txt', '', '', operation), /取消/)
  }
  assert.equal(attempts, 2)
})

test('TXT import refuses empty and mismatched success responses', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const path = importFile(context)
  for (const [response, error] of [[null, /刷新书架/], [{ ...volume, userId: 'other' }, /账号/],
    [{ ...volume, id: '../bad' }, /编号/]]) {
    rcp.respond = async () => [201, response]
    await assert.rejects(app.uploadText(path, '书.txt', '', '', new Cancellation()), error)
  }
})

function bookFiles(context) {
  return join(cacheFolder(context), '..', 'books')
}

test('system background download pauses, resumes and reconciles a missed completion callback', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const item = edition(6, 3)
  const gate = Promise.withResolvers()
  let task
  rcp.respond = async req => {
    if (!req.agent) return [200, item.toc]
    task = req.task
    return gate.promise
  }
  const events = []
  app.subscribeDownloads(list => events.push(list))
  const result = app.download(item.book)
  await nextTurn()
  assert.equal(task.config.mode, request.agent.Mode.BACKGROUND)
  assert.equal(task.config.action, request.agent.Action.DOWNLOAD)
  assert.equal(task.config.redirect, false)
  assert.equal(task.config.retry, true)
  assert.equal(task.config.headers['Accept-Encoding'], 'identity')
  assert.equal(task.config.headers.Authorization, 'Bearer flo_fixture')
  assert.ok(task.config.saveas.startsWith(bookFiles(context) + '/'))
  await app.pauseDownload(item.book.id)
  assert.equal(events.at(-1)[0].paused, true)
  await app.resumeDownload(item.book.id)
  assert.equal(events.at(-1)[0].paused, false)
  task.off('completed')
  gate.resolve([200, item.bytes])
  await nextTurn()
  assert.equal(app.isOffline(item.book), false)
  app.checkDownloads()
  await result
  assert.equal(app.isOffline(item.book), true)
  assert.equal(events.at(-1).length, 0)
  await assert.rejects(request.agent.show(task.tid), { code: 21900006 })
})

test('partial UTF-8 bytes survive relaunch and an expired token never overwrites the verified prefix', async t => {
  const context = home(t)
  const app = new Folio()
  await app.init(context)
  rcp.respond = async () => [200, { ...credentials, user }]
  await app.login(server, 'reader@example.test', 'test-only')
  const item = edition(1, 10)
  const partial = item.bytes.subarray(0, 17)
  const attempts = []
  let refreshed = 0
  rcp.respond = async req => {
    if (req.url.endsWith('/chapters')) return [200, item.toc]
    if (req.url.endsWith('/refresh')) {
      refreshed++
      return [200, { user, accessToken: 'next' }]
    }
    attempts.push(req.agent)
    if (attempts.length === 1) return [200, partial, false]
    if (attempts.length === 2) return [401, Buffer.from('expired')]
    return [206, item.bytes.subarray(partial.length)]
  }
  await assert.rejects(app.download(item.book), /中断/)
  assert.equal(app.isOffline(item.book), false)
  assert.equal(app.partialPercent(item.book), Math.floor(100 * partial.length / item.bytes.length))
  const restored = await openShelf(context)
  assert.equal(restored.partialPercent(item.book), app.partialPercent(item.book))
  await restored.download(item.book)
  assert.equal(attempts.length, 3)
  assert.equal(refreshed, 1)
  assert.equal(attempts[1].headers.Authorization, 'Bearer initial')
  assert.equal(attempts[2].headers.Authorization, 'Bearer next')
  for (const attempt of attempts.slice(1)) {
    assert.equal(attempt.begins, partial.length)
    assert.equal(attempt.headers['If-Range'], '"' + item.book.contentSha256 + '"')
  }
  assert.notEqual(attempts[1].saveas, attempts[2].saveas)
  assert.equal(restored.isOffline(item.book), true)
  assert.equal(restored.partialPercent(item.book), -1)
  assert.equal((await restored.chapter(item.book, 1)).content, item.bytes.toString().split('\n')[1] + '\n')
})

test('a completed system transfer publishes on restart with no HTTP or stored credentials in the checkpoint', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const item = edition(7, 6)
  const gate = Promise.withResolvers()
  let task
  rcp.respond = async req => {
    if (!req.agent) return [200, item.toc]
    task = req.task
    return gate.promise
  }
  // The old process disappears. Its Promise and callbacks no longer run.
  app.download(item.book).catch(() => {})
  await nextTurn()
  const manifest = readFileSync(join(bookFiles(context), item.book.id + '.pending'), 'utf8')
  assert.equal(JSON.parse(manifest).tid, task.tid)
  assert.doesNotMatch(manifest, /Authorization|Bearer|flo_fixture/)
  task.handlers.clear()
  gate.resolve([200, item.bytes])
  await nextTurn()
  let calls = 0
  rcp.respond = async () => { calls++; throw new Error('offline') }
  const resumed = await openShelf(context)
  await nextTurn()
  assert.equal(resumed.isOffline(item.book), true)
  assert.equal(calls, 0)
  assert.ok(readdirSync(bookFiles(context)).every(name => /\.(txt|json|toc)$/.test(name)))
})

test('stale updates preserve the old offline book and a legacy 200 or 416 cannot duplicate bytes', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const old = edition(2, 1)
  const next = edition(2, 5)
  rcp.respond = async req => req.agent ? [200, old.bytes] : [200, old.toc]
  await app.download(old.book)
  assert.equal(app.hasOfflineUpdate(next.book), true)
  assert.deepEqual(app.offlineVersion(next.book), old.book)
  rcp.respond = async req => req.agent ? [200, Buffer.alloc(next.bytes.length)] : [200, next.toc]
  await assert.rejects(app.download(next.book), /校验/)
  assert.equal(app.isOffline(old.book), true)
  assert.equal(app.partialPercent(next.book), -1)
  assert.equal((await app.chapter(old.book, 0)).content, old.bytes.toString())
  for (const status of [200, 416]) {
    const offsets = []
    rcp.respond = async req => {
      if (!req.agent) return [200, next.toc]
      offsets.push(req.agent.begins)
      if (offsets.length === 1) return [200, next.bytes.subarray(0, 9), false]
      if (status === 416 && offsets.length === 2) return [416, Buffer.from('invalid range')]
      return [200, next.bytes]
    }
    await assert.rejects(app.download(next.book), /中断/)
    assert.equal(app.hasOfflineUpdate(next.book), status === 200)
    await app.download(next.book)
    assert.deepEqual(offsets, status === 200 ? [undefined, 9] : [undefined, 9, undefined])
    assert.equal(app.hasOfflineUpdate(next.book), false)
    assert.equal(app.isOffline(next.book), true)
    assert.equal(app.isOffline(old.book), false)
    assert.equal(readdirSync(bookFiles(context)).length, 3)
    await app.remove(next.book)
  }
})

test('abort, clear and version changes discard partial data without crossing servers or accounts', async t => {
  const context = home(t)
  const first = await openShelf(context)
  const a = edition(3, 6), b = edition(3, 9)
  const interrupt = async app => {
    rcp.respond = async req => req.agent ? [200, a.bytes.subarray(0, 5), false] : [200, a.toc]
    await assert.rejects(app.download(a.book), /中断/)
    assert.ok(app.partialPercent(a.book) >= 0)
  }
  await interrupt(first)
  const folder = bookFiles(context)
  first.cancelDownload(a.book.id)
  assert.deepEqual(readdirSync(folder), [])
  await interrupt(first)
  await first.logout()
  for (const [host, identity] of [['https://other.example', user], [server, { id: 'bob' }]]) {
    const other = await openShelf(context, host, identity)
    assert.equal(other.partialPercent(a.book), -1)
    assert.equal(other.offlineVersion(a.book), null)
    await other.logout()
  }
  const app = await openShelf(context)
  assert.ok(app.partialPercent(a.book) >= 0)
  await app.clear()
  assert.equal(app.partialPercent(a.book), -1)
  assert.deepEqual(readdirSync(folder), [])
  await interrupt(app)
  let start
  rcp.respond = async req => {
    if (!req.agent) return [200, b.toc]
    start = req.agent.begins ?? 0
    return [200, b.bytes]
  }
  await app.download(b.book)
  assert.equal(start, 0)
  assert.equal(app.partialPercent(a.book), -1)
  assert.equal(readdirSync(folder).length, 3)
})

test('cover changes update same-revision offline metadata and reject unrelated uploads and accounts', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const item = edition(4)
  rcp.respond = async req => req.agent ? [200, item.bytes] : [200, item.toc]
  await app.download(item.book)
  const path = join(context.cacheDir, 'folio-cover-' + bookId + '.jpg')
  writeFileSync(path, 'opaque-image-content')
  const add = (file = path, name = '封面.jpeg') => app.uploadCover(item.book, file, name, new Cancellation())
  const requests = []
  rcp.respond = async req => {
    requests.push(req)
    return [200, { ...item.book, coverKey: req.method === 'DELETE' ? null : 'cover-key' }]
  }
  await assert.rejects(add(importFile(context)), /路径/)
  await assert.rejects(add(path, 'book.webp'), /封面/)
  await assert.rejects(add(path, '../file.jpg'), /封面/)
  await assert.rejects(app.removeCover({ ...item.book, userId: 'not-owner' }), /账号/)
  const covered = await add()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, server + '/api/books/' + item.book.id + '/cover')
  assert.equal(requests[0].method, 'POST')
  assert.deepEqual(requests[0].content.fields.cover,
    { remoteFileName: '封面.jpeg', contentType: 'image/jpeg', contentOrPath: path })
  assert.equal(app.offlineVersion(item.book).coverKey, 'cover-key')
  assert.equal((await app.removeCover(covered)).coverKey, null)
  assert.equal(requests[1].method, 'DELETE')
  app.updateOfflineMetadata({ ...item.book, title: '新版', updatedAt: '2026-02-01' })
  app.updateOfflineMetadata({ ...item.book, title: '旧版', updatedAt: '2026-01-01' })
  app.updateOfflineMetadata({ ...item.book, title: '另一个版本', contentSha256: '1'.repeat(64) })
  const reopened = await openShelf(context)
  assert.equal(reopened.offlineVersion(item.book).title, '新版')
})

test('duplicate resolution is explicit and returns the prior book id for user confirmation', async t => {
  const context = home(t)
  const app = await openShelf(context)
  const path = importFile(context)
  const policies = []
  const upload = policy => app.uploadText(path, '文字.txt', '', '', new Cancellation(), policy)
  rcp.respond = async req => {
    const policy = req.content.fields.onDuplicate
    policies.push(policy)
    if (policy === 'error') return [409, { error: { code: 'DUPLICATE_BOOK', message: '重复书籍',
      details: { existingBookId: volume.id } } }]
    return [201, volume]
  }
  await assert.rejects(upload('reject'), /处理方式/)
  await assert.rejects(upload(), { status: 409, errorCode: 'DUPLICATE_BOOK', existingBookId: volume.id })
  await upload('keep')
  await upload('replace')
  assert.deepEqual(policies, ['error', 'keep', 'replace'])
})
