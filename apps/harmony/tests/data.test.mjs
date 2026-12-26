import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { asset, rcp } from './data-kit.mjs'

// The non-UI ArkTS files use erasable types. Link them in one scope so the
// same tests can run on Node 22+ without a JS build or an installed SDK.
const entry = new URL('../entry/src/main/ets/data/', import.meta.url)
const adapters = new URL('./data-kit.mjs', import.meta.url)
const modules = ['Rules', 'Transport', 'Storage', 'ProgressStore', 'Folio']
const source = modules.map(name => readFileSync(new URL(name + '.ets', entry), 'utf8')
  .replace(/^(import |export \{).*$/gm, '')).join('\n')
const js = "import { fs, hash, cryptoFramework, util, buffer, asset, rcp } from '" + adapters.href + "'\n" +
  stripTypeScriptTypes(source)
const { folio, normalizeBase, Session, ProgressStore, matchText, checkRevision, Folio } =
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
  await folio.pat(server, 'flo_fixture')
  await folio.download(book, () => {})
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
