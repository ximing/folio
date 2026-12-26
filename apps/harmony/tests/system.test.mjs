import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'

const root = new URL('../entry/src/main/ets/', import.meta.url)
const source = ['data/Rules','system/Folding','system/Launch','widget/Recent','widget/Binding','widget/Publisher']
  .map(name => readFileSync(new URL(name + '.ets', root), 'utf8').replace(/^import .*$/gm, '')).join('\n')
const platform = `
  export const display = { isFoldable: () => true, FoldStatus: { FOLD_STATUS_HALF_FOLDED: 3 } }
  export const systemShare = {}
  export const signals = [], cards = [], files = new Map(), requests = []
  const AppStorage = { setOrCreate: (name, seq) => signals.push([name, seq]) }
  const describeText = async uri => ({ uri })
  let sequence = 0
  const util = {generateRandomUUID: () => String(++sequence)}
  const fs = { readTextSync: path => files.get(path), accessSync: path => files.has(path) }
  const keyHash = text => text.split('').reduce((n,c) => ((n*31) + c.charCodeAt(0)) | 0,1).toString()
  const coverColor = () => '#235748'
  const discard = path => files.delete(path)
  const replaceText = (path, data) => files.set(path, data)
  const formInfo = {FormDimension: { Dimension_2_2: 2 }}
  const formBindingData = { createFormBindingData: data => data }
  const formProvider = {
    getPublishedRunningFormInfos: async () => [{formName:'FolioContinue',formId:'42',dimension:2},{formName:'other'}],
    updateForm: async (id, view) => cards.push({id,view})
  }
  const http = {HttpDataType:{}, createHttp: () => ({
    request: () => new Promise(resolve => requests.push(resolve)), destroy: () => {}
  })}
  const image = {
    createImageSource: () => ({createPixelMap: () => ({release(){}}),release(){}}),
    createImagePacker: () => ({packToData: () => new ArrayBuffer(20), release(){}})
  }
  fs.OpenMode = {}
  fs.openSync = path => ({fd:path})
  fs.writeSync = (path,data) => { files.set(path,data); return data.byteLength }
  fs.closeSync = () => {}
  fs.renameSync = (from,to) => { files.set(to, files.get(from)); files.delete(from) }
`
const { horizontalGap, Folding, display, sharedDocument, inbox, sharedText, systemShare, signals,
  Publisher, STATE, PICTURE, cards, files, requests } = await import('data:text/javascript;base64,' +
    Buffer.from(platform + stripTypeScriptTypes(source)).toString('base64'))

const screen = { width: 1640, height: 1560, rotation: 0 }
const view = { x: 0, y: 0, width: 820, height: 780, density: 2 }
const crease = { left: 0, top: 760, width: 1640, height: 40 }
const none = { top: 0, bottom: 0 }

test('hover avoids the horizontal hinge, translates window pixels and leaves room for controls', () => {
  assert.deepEqual(horizontalGap([crease], screen, view), {top:376, bottom:404})
  assert.deepEqual(horizontalGap([crease], screen, {...view,x:100,y:160,width:360,height:600}), {top:296,bottom:324})
  assert.deepEqual(horizontalGap([crease], screen, {...view,height:470}), none)
  assert.deepEqual(horizontalGap([crease], screen, {...view,y:560}), none)
  assert.deepEqual(horizontalGap([{...crease,width:920}], screen, view), none)
  const vertical = {left:710, top:0, width:24, height:1560}
  assert.deepEqual(horizontalGap([vertical], {...screen,rotation:1}, view), none)
  const rotated = {...vertical,height:1640}
  assert.deepEqual(horizontalGap([rotated], {...screen,rotation:1}, view), {top:351,bottom:371})
  assert.deepEqual(horizontalGap([rotated], {...screen,rotation:3}, view), {top:409,bottom:429})
})

test('fold events are scoped to the active window and half-folded display', () => {
  const calls = []
  display.on = key => calls.push('+' + key)
  display.off = key => calls.push('-' + key)
  display.getFoldStatus = () => 3
  display.getDisplayByIdSync = () => screen
  display.getCurrentFoldCreaseRegion = () => ({displayId:4, creaseRects:[crease]})
  const win = {on:display.on,off:display.off,getWindowProperties:() => ({displayId:4,windowRect:{left:0,top:50}})}
  const fold = new Folding()
  const locate = () => fold.locate({vp2px:v => v*2}, {globalPosition:{x:0,y:5},width:820,height:740})
  fold.start(win, () => {})
  assert.deepEqual(locate(),{top:346,bottom:374})
  display.getFoldStatus = () => 1
  assert.deepEqual(locate(),none)
  display.getFoldStatus = () => 3
  display.getCurrentFoldCreaseRegion = () => ({displayId:9,creaseRects:[crease]})
  assert.deepEqual(locate(),none)
  fold.stop()
  assert.deepEqual(locate(),none)
  assert.deepEqual(calls, ['+foldStatusChange','+change','+windowRectChange','-foldStatusChange','-change','-windowRectChange'])
})

const action = 'ohos.want.action.sendData'
const viewAction = 'ohos.want.action.viewData'
const doc = 'file://docs/storage/Users/currentUser/Documents/%E4%BF%A1.TXT'
test('external file intents only accept a single granted TXT, never private paths or URLs', async () => {
  assert.equal(sharedDocument(doc), true)
  assert.equal(sharedDocument('file://other.provider/data/storage/el2/base/files/Book.txt'), true)
  for (const uri of ['file:///data/storage/el2/base/files/b.txt','file://plus.aimo.folio/data/a.txt',
    'file://docs/%2E%2e/secret.txt','file://docs/..%2fsecret.txt','file://docs/a.txt#z','file://docs/a?b.txt',
    'file://docs/bad%00name.txt','file://docs/%G1.txt','https://example.com/a.txt','file://docs/cover.jpg']) {
    assert.equal(sharedDocument(uri),false)
  }
  assert.deepEqual(await sharedText({action:viewAction,uri:doc}), {uri:doc})
  systemShare.getSharedData = async () => ({getRecords:() => [{uri:doc},{uri:doc}]})
  await assert.rejects(sharedText({action,uri:doc}),/一个 TXT/)
  systemShare.getSharedData = async () => ({getRecords:() => [{uri:doc}]})
  assert.deepEqual(await sharedText({action,uri:'file:///secret.txt'}),{uri:doc})
})

test('cold and warm launches are one-shot, stale grants cannot overwrite a card tap or outlive logout', async () => {
  let release
  systemShare.getSharedData = () => new Promise(resolve => { release = () => resolve({getRecords:() => [{uri:doc}]}) })
  const old = inbox.receive({action})
  await inbox.receive({parameters:{folioContinue:'opaque'}})
  release()
  await old
  assert.equal(inbox.take().ticket, 'opaque')
  assert.equal(inbox.take(),null)
  const pending = inbox.receive({action})
  inbox.clear()
  release()
  await pending
  assert.equal(inbox.take(),null)
  await inbox.receive({action:viewAction,uri:doc})
  assert.equal(inbox.take().file.uri,doc)
  await inbox.receive({action:viewAction,uri:'file://docs/book.exe'})
  assert.ok(inbox.take().error)
  assert.deepEqual(signals.map(s => s[0]), ['folioInbox','folioInbox','folioInbox'])
})

const point = {chapterIndex:3, scrollRatio:0.5,updatedAt:'2026-12-01T00:00:00Z'}
const book = {id:'deadbeef-aaaa-bbbb-cccc-1234567890ab',userId:'alice',chapterCount:10,title:'书名',
  author:'作者',readingProgress:point,coverUrl:'https://img.example/a?secret=test'}
const dir = '/private'
test('widget resumes a validated book for the same site and account, never exposes the URL or book ID', async () => {
  const pub = new Publisher()
  pub.bind(dir,'site','alice')
  pub.recent(book)
  await setImmediate()
  const {id,view} = cards.at(-1)
  assert.equal(id,'42')
  assert.equal(view.mini,true)
  assert.equal(view.amount,35)
  assert.equal(view.place,'第 4 章')
  assert.equal(pub.target(view.resumeKey),book.id)
  assert.equal(pub.target(book.id),'')
  assert.doesNotMatch(JSON.stringify(view),/deadbeef|alice|secret|example/)
  assert.doesNotMatch(files.get(dir+STATE),/alice|secret|example/)
  pub.recent({...book,title:'较旧',readingProgress:{...point,updatedAt:'2026-01-01'}})
  assert.equal(JSON.parse(files.get(dir+STATE)).title,book.title)
  pub.recent({...book,userId:'bob'},point)
  pub.recent(book,{...point,chapterIndex:5})
  assert.equal(JSON.parse(files.get(dir+STATE)).ticket,view.resumeKey)
  assert.equal(requests.length,1)
  pub.bind(dir,'another-site','alice')
  assert.equal(pub.target(view.resumeKey),'')
  requests.shift()({responseCode:200,result:new ArrayBuffer(32)})
  await setImmediate()
  assert.equal(files.size,0)
  assert.equal(cards.at(-1).view.resumeKey,'')
})

test('widget stores only a thumbnail, clears it on logout and throttles failed image retrieval', async () => {
  const pub = new Publisher()
  pub.bind(dir,'site','alice')
  pub.recent(book)
  requests.shift()({responseCode:404})
  await setImmediate()
  pub.recent(book,point)
  assert.equal(requests.length,0)
  pub.recent({...book,coverKey:'changed'},point)
  requests.shift()({responseCode:200,result:new ArrayBuffer(260)})
  await setImmediate()
  assert.equal(files.get(dir+PICTURE).byteLength,20)
  assert.match(cards.at(-1).view.coverImage,/^cover/)
  const ticket = cards.at(-1).view.resumeKey
  pub.logout()
  await setImmediate()
  assert.equal(files.size,0)
  assert.equal(pub.target(ticket),'')
  assert.equal(cards.at(-1).view.heading,'从书架开始')
})

test('entry ability respects the system rotation lock switch', () => {
  const manifest = JSON.parse(readFileSync(new URL('../entry/src/main/module.json5', import.meta.url), 'utf8')).module
  const ability = manifest.abilities.find(a => a.name === manifest.mainElement)
  assert.equal(ability.orientation, 'auto_rotation_restricted')
})
