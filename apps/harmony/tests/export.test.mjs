import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const entry = new URL('../entry/src/main/ets/', import.meta.url)
const source = ['data/Rules', 'data/Storage', 'components/ExportText'].map(name =>
  readFileSync(new URL(name + '.ets', entry), 'utf8').replace(/^import .*$/gm, '')).join('\n')
const platform = [
  'export const folio = {}, fs = { OpenMode: {} }, hash = {}, AppStorage = new Map()',
  'export const picker = { DocumentSaveOptions: class {}, DocumentViewPicker: class {',
  '  save(options) { return picker.save(options) }',
  '} }'
].join('\n')
const { folio, fs, hash, picker, AppStorage, Storage, revision, saveText, textFilename } =
  await import('data:text/javascript;base64,' + Buffer.from(platform + '\n' + stripTypeScriptTypes(source)).toString('base64'))

const book = { id: 'c3b73208-978d-4743-a087-b848f62502e1', userId: 'reader', title: '海边 / 夏日.txt',
  contentSha256: 'a'.repeat(64), fileSizeBytes: 12 }
const uri = 'file://docs/storage/example/My%20Book.txt'
const active = () => true

test('TXT suggestions remove paths, controls and duplicate suffixes and fit the filename byte limit', () => {
  assert.equal(textFilename(book.title), '海边 夏日.txt')
  assert.equal(textFilename('../\0 : *.TXT'), 'Folio.txt')
  assert.ok(Buffer.byteLength(textFilename('🌕'.repeat(100))) <= 255)
})

test('save uses the verified download and exactly one file selected by the current reader', async () => {
  let calls = []
  folio.user = { id: book.userId }
  folio.download = async input => calls.push(['download', input])
  folio.exportText = async (input, target) => calls.push(['save', input, target])
  picker.save = async options => {
    calls.push(['pick', options.newFileNames])
    return [uri]
  }
  assert.equal(await saveText({}, book, active), true)
  assert.deepEqual(calls, [['download', book], ['pick', ['海边 夏日.txt']], ['save', book, uri]])
  calls = []
  for (const result of [[], [uri, uri], ['']]) {
    picker.save = async () => result
    assert.equal(await saveText({}, book, active), false)
  }
  picker.save = async () => { folio.user = { id: book.userId }; return [uri] }
  assert.equal(await saveText({}, book, active), false)
  let current = true
  picker.save = async () => { current = false; return [uri] }
  assert.equal(await saveText({}, book, () => current), false)
  picker.save = async () => { throw new Error('picker unavailable') }
  await assert.rejects(saveText({}, book, active), /保存位置/)
  AppStorage.set('active', false)
  assert.equal(await saveText({}, book, active), false)
  AppStorage.clear()
  folio.download = async () => { throw new Error('请求已取消') }
  await assert.rejects(saveText({}, book, active), /取消/)
  assert.ok(calls.every(([step]) => step === 'download'))
})

test('export checks the cache and account before copying original bytes and closes even on failure', async () => {
  const selected = { fd: 44 }
  const events = []
  fs.mkdirSync = () => {}
  fs.listFileSync = () => [book.id + '.json']
  fs.readTextSync = () => JSON.stringify(book)
  fs.accessSync = () => true
  fs.statSync = () => ({size: book.fileSizeBytes})
  fs.open = async target => { events.push(target); return selected }
  fs.close = async file => events.push(file)
  fs.copyFile = async (source, fd) => events.push([source, fd])
  fs.stat = async () => fs.statSync()
  hash.hash = async () => book.contentSha256
  const storage = new Storage('/sandbox')
  await storage.exportText(book, uri, active)
  assert.deepEqual(events.splice(0), [uri, ['/sandbox/books/' + revision(book) + '.txt', selected.fd], selected])
  await assert.rejects(storage.exportText(book, '/other/file', active), /位置/)
  await assert.rejects(storage.exportText({ ...book, userId: 'another reader' }, uri, active), /版本/)
  hash.hash = async () => 'b'.repeat(64)
  await assert.rejects(storage.exportText(book, uri, active), /校验/)
  assert.deepEqual(events, [])
  hash.hash = async () => book.contentSha256
  await assert.rejects(storage.exportText(book, uri, () => events.length === 0), /版本/)
  assert.deepEqual(events.splice(0), [uri, selected])
  fs.copyFile = async () => { throw { code: 13900025 } }
  await assert.rejects(storage.exportText(book, uri, active), /空间/)
  assert.deepEqual(events, [uri, selected])
})
