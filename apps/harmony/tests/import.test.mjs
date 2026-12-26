import assert from 'node:assert/strict'
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync,
  writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const source = readFileSync(new URL('../entry/src/main/ets/features/ImportFile.ets', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '')
const platform = [
  "import { hash } from '" + new URL('./data-kit.mjs', import.meta.url).href + "'",
  'export const folio = {}, fs = { OpenMode: { READ_ONLY: "r" } }',
  'const util = {generateRandomUUID: () => crypto.randomUUID()}',
  'const fileUri = {FileUri: class { constructor(uri) { this.name = decodeURIComponent(uri.split("/").pop()) } }}',
  'export const picker = { DocumentSelectOptions: class {}, DocumentViewPicker: class {',
  '  select(options) { return picker.select(options) }',
  '} }'
].join('\n')
const { folio, fs, picker, chooseText, describeText, importText, suggestTitle } =
  await import('data:text/javascript;base64,' + Buffer.from(platform + '\n' + stripTypeScriptTypes(source)).toString('base64'))

const name = '《沿江的信》作者：叶青舟.txt'
const initial = Buffer.from('\uFEFF清晨\r\n江上🌕\n'.repeat(1500))
function device(t) {
  const dir = mkdtempSync(join(tmpdir(), 'folio-picker-'))
  const original = join(dir, name)
  writeFileSync(original, initial)
  const uri = pathToFileURL(original).href
  const opened = new Set()
  fs.open = async (input, mode) => {
    assert.equal(input, uri)
    assert.equal(mode, 'r')
    const fd = openSync(fileURLToPath(input), mode)
    opened.add(fd)
    return { fd }
  }
  fs.close = async ({fd}) => { closeSync(fd); opened.delete(fd) }
  fs.stat = async source => typeof source === 'string' ? statSync(source) : fstatSync(source)
  fs.copyFile = async (fd, path) => writeFileSync(path, readFileSync(fd))
  fs.unlink = async path => unlinkSync(path)
  picker.select = async options => {
    assert.equal(options.maxSelectNumber, 1)
    assert.deepEqual(options.fileSuffixFilters, ['文本文件|.txt'])
    return [uri]
  }
  folio.user = { id: 'reader' }
  folio.uploadText = async () => assert.fail('unexpected upload')
  const signal = { cancelled: false, ensureActive() { if (this.cancelled) throw new Error('已取消') } }
  t.after(() => {
    try {
      assert.equal(opened.size, 0)
      assert.deepEqual(readdirSync(dir), [name])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  return { dir, uri, original, signal }
}

test('TXT title and author suggestions match common filename formats', () => {
  for (const input of [name, '沿江的信 (作者: 叶青舟).TXT', '沿江的信 - 叶青舟.txt', '《沿江的信》by 叶青舟.txt']) {
    assert.deepEqual(suggestTitle(input), {title:'沿江的信', author:'叶青舟'})
  }
  assert.equal(suggestTitle('书'.repeat(199) + '🌕.txt').title, '书'.repeat(199))
  assert.deepEqual(suggestTitle(' 书名.txt'), {title:'书名', author:''})
})

test('a shared TXT supplies only metadata until the user explicitly submits a duplicate choice', async t => {
  const { dir, uri, signal } = device(t)
  await assert.rejects(describeText('https://example.test/private.txt'), /TXT/)
  const selected = await describeText(uri)
  assert.deepEqual(selected, { uri, filename: name, size: initial.length })
  assert.deepEqual(readdirSync(dir), [name])
  const policies = []
  folio.uploadText = async (path, filename, title, author, operation, policy) => {
    assert.equal(operation, signal)
    assert.deepEqual(readFileSync(path), initial)
    policies.push(policy)
    if (policy === 'error') throw Object.assign(Error('conflict'), { errorCode: 'DUPLICATE_BOOK' })
    return { title }
  }
  await assert.rejects(importText(dir, selected, '书名', '作者', signal), /conflict/)
  for (const policy of ['keep', 'replace']) {
    await importText(dir, selected, '书名', '作者', signal, policy)
  }
  assert.deepEqual(policies, ['error', 'keep', 'replace'])
  writeFileSync(fileURLToPath(uri), Buffer.alloc(initial.length))
  await assert.rejects(importText(dir, selected, '书名', '作者', signal, 'replace'), /内容已变化/)
  assert.equal(policies.length, 3)
})

test('choosing a file reads only its metadata and rejects invalid or empty documents', async t => {
  const { uri, original } = device(t)
  const select = picker.select
  fs.copyFile = async () => assert.fail('no copying before confirmation')
  for (const result of [[], [uri, uri], ['']]) {
    picker.select = async () => result
    assert.equal(await chooseText({}), null)
  }
  for (const suffix of ['.zip', '%0A.txt', '%2Fother.txt']) {
    picker.select = async () => [uri + suffix]
    await assert.rejects(chooseText({}), /TXT/)
  }
  picker.select = select
  writeFileSync(original, '')
  await assert.rejects(chooseText({}), /为空/)
})

test('confirmed import preserves raw bytes and removes the cache file on success and conflict', async t => {
  const { dir, original, signal } = device(t)
  const file = await chooseText({})
  const paths = new Set()
  folio.uploadText = async (path, filename, title, author, operation) => {
    assert.ok(path.startsWith(dir + '/folio-import-'))
    paths.add(path)
    assert.equal(operation, signal)
    assert.deepEqual([filename, title, author], [name, '新书名', '作者'])
    assert.deepEqual(readFileSync(path), initial)
    if (paths.size === 2) throw new Error('已存在')
    return { title }
  }
  const submit = () => importText(dir, file, '新书名', '作者', signal)
  assert.equal((await submit()).title, '新书名')
  await assert.rejects(submit(), /已存在/)
  assert.deepEqual(readFileSync(original), initial)
})

test('cancellation, account change, partial copy and changes since selection never start an upload', async t => {
  const { dir, original, signal } = device(t)
  const file = await chooseText({})
  const submit = () => importText(dir, file, '书名', '', signal)
  const copy = fs.copyFile
  fs.copyFile = async (...args) => { await copy(...args); signal.cancelled = true }
  await assert.rejects(submit(), /取消/)
  signal.cancelled = false
  fs.copyFile = async (...args) => { await copy(...args); folio.user = {id:'reader'} }
  await assert.rejects(submit(), /切换/)
  fs.copyFile = async (_, path) => writeFileSync(path, 'short')
  await assert.rejects(submit(), /重新选择/)
  fs.copyFile = copy
  writeFileSync(original, 'changed')
  await assert.rejects(submit(), /重新选择/)
})
