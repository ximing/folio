import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const root = new URL('../entry/src/main/ets/', import.meta.url)
const read = path => readFileSync(new URL(path + '.ets', root), 'utf8')
  .replace(/^import [^]*? from '[^']+'$/gm, '')
function component(path) {
  return read(path).split('  @Builder')[0].split('  build()')[0]
    .replace(/@[A-Za-z]+(?:\('[^']+'\))? */g, '')
    .replace('export struct ', 'export class ') + '\n}\n'
}
const platform = [
  'class Cancellation {cancelled = false; cancel(){this.cancelled = true} ensureActive(){if(this.cancelled) throw Error("取消")}}',
  'class Scroller {scrollEdge(){}}',
  'const Edge = {Top:0}, $r = key => key, notify = () => {}, util = {generateRandomUUID: () => "photo"}',
  'export const folio = {offlineBooks:()=>[], withProgress: book=>book}, fs = {OpenMode:{}}, image = {}',
  'export const photoAccessHelper = { PhotoSelectOptions: class {}, PhotoViewMIMETypes: {IMAGE_TYPE:"image/*"} }',
  'export const inputs = []; async function importText(...args){inputs.push(args);return folio.uploadText(...args)}',
  'function suggestTitle(filename){return {title:filename.slice(0,-4),author:""}}'
].join('\n')
const code = [platform, ...['components/Library', 'components/CoverPhoto', 'features/Discovery'].map(read),
  ...['pages/Shelf', 'pages/BookDetail', 'features/TextImport', 'features/Discover'].map(component)].join('\n')
const { folio, fs, image, photoAccessHelper, choosePhoto, coverSize, saveCover, Shelf, BookDetail, TextImport, inputs,
  Discover } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(code)).toString('base64'))

const context = () => ({ getHostContext: () => ({cacheDir:'/cache'}) })
const tick = () => new Promise(setImmediate)

test('submissions for separate books run in parallel and only one operation may touch each URL or job', async () => {
  const page = new Discover()
  page.getUIContext = context
  const requests = []
  folio.request = (path, method, body) => {
    const deferred = Promise.withResolvers()
    requests.push({path, body, ...deferred})
    return deferred.promise
  }
  page.hits = ['a','b'].map(id => ({title:id, url:'https://books.test/' + id}))
  for (const hit of [page.hits[0], page.hits[1], page.hits[0]]) page.importBook(hit)
  assert.equal(requests.length, 2)
  requests[1].resolve({})
  await tick()
  assert.deepEqual(page.pending, [page.hits[0].url])
  assert.deepEqual(page.submitted, [page.hits[1].url])
  requests[0].reject(Error('offline'))
  await tick()
  assert.deepEqual(page.pending, [])
  page.importBook(page.hits[0])
  page.retry({id:'one'}, 'resume')
  page.retry({id:'one'}, 'failed_chapters_only')
  page.retry({id:'two'}, 'failed_chapters_only')
  assert.equal(requests.length, 5)
  assert.equal(requests[4].body.mode, 'failed_chapters_only')
  page.switchTo(1)
  page.draft = 'https://books.test/next'
  for (const request of requests.slice(2)) request.resolve({})
  await tick()
  assert.equal(page.draft, 'https://books.test/next')
  assert.equal(page.tab, 1)
  assert.deepEqual(page.pending, [])
})

test('only a successful unfiltered first page updates the home screen card', async () => {
  const page = new Shelf()
  const updates = []
  page.onRecent = book => updates.push(book)
  const item = {id:'a', readingProgress:{updatedAt:'2026-12-26'}}
  folio.request = async () => ({items:[item], total:50})
  await page.load()
  await page.load(1, true)
  page.filters.tag = '文学'
  await page.load()
  page.offline = true
  page.filters.tag = ''
  await page.load()
  page.offline = false
  folio.request = async () => { throw Error('offline') }
  await page.load()
  assert.deepEqual(updates, [item])
  folio.request = async () => ({ items:[], total:0 })
  await page.load()
  assert.deepEqual(updates, [item, null])
})

test('an older offline edition stays readable until the user asks for the new one', async () => {
  const page = new BookDetail()
  page.book = {id:'existing', contentSha256:'old'}
  page.offlineBook = page.book
  page.cached = true
  const current = { ...page.book, contentSha256:'new', fileSizeBytes:500 }
  folio.request = async () => current
  folio.partialPercent = () => -1
  await page.loadDetails()
  assert.equal(page.current().contentSha256, 'old')
  assert.equal(page.newer.contentSha256, 'new')
  assert.match(page.offlineLabel(), /更新离线/)
  folio.partialPercent = () => 67
  assert.match(page.offlineLabel(), /67%/)
})

test('incoming shares never upload automatically and a replacement waits for separate confirmation', async () => {
  const page = new TextImport()
  let confirm
  page.getUIContext = () => ({...context(), showAlertDialog: dialog => { confirm = dialog.secondaryButton.action }})
  page.initial = {uri:'file://docs/1',filename:'春日.txt',size:4}
  page.aboutToAppear()
  assert.equal(page.title, '春日')
  assert.equal(inputs.length, 0)
  folio.uploadText = async () => { throw Object.assign(Error('duplicate'), {status:409,errorCode:'DUPLICATE_BOOK'}) }
  await page.submit()
  assert.equal(page.duplicate, true)
  assert.equal(inputs[0].at(-1), 'error')
  page.replace()
  assert.equal(inputs.length, 1)
  page.initial = {uri:'file://docs/2',filename:'夏日.txt',size:9}
  page.fillInitial()
  confirm()
  assert.equal(inputs.length, 1)
  assert.equal(page.duplicate, false)
  assert.equal(page.title, '夏日')
})

test('cover selection and encoding preserve orientation, strip properties and release resources on failure', async () => {
  assert.deepEqual(coverSize(200,300), {width:200,height:300})
  assert.deepEqual(coverSize(3000,4000), {width:1080,height:1440})
  const uri = 'file://media/Photo/1'
  photoAccessHelper.PhotoViewPicker = class {
    async select(options) {
      assert.equal(options.maxSelectNumber, 1)
      assert.equal(options.MIMEType, 'image/*')
      return {photoUris:[uri]}
    }
  }
  assert.equal(await choosePhoto(), uri)
  const path = '/cache/folio-cover-photo.jpg'
  const events = []
  fs.open = async location => ({fd:location})
  fs.close = async file => events.push(file.fd)
  fs.unlink = async file => events.push('unlink:' + file)
  image.PropertyKey = {ORIENTATION:'Orientation'}
  image.createImageSource = () => ({
    getImageInfo:async () => ({size:{width:200,height:300}}),
    getImageProperty:async () => 'Right-top',
    createPixelMap:async () => ({rotate:async angle => events.push(angle),release:async () => events.push('pixels')}),
    release:async () => events.push('source')
  })
  image.createImagePacker = () => ({
    packToFile:async (_, fd, settings) => events.push(settings.needsPackProperties),
    release:async () => events.push('packer')
  })
  folio.user = {id:'owner'}
  folio.uploadCover = async (book, target, name) => { events.push([target,name]); throw Error('offline') }
  await assert.rejects(saveCover('/cache', uri, {userId:'owner'}, {ensureActive(){}}), /offline/)
  assert.deepEqual(events, [90,false,'packer','pixels',path,'source',uri,[path,'cover.jpg'],'unlink:' + path])
})
