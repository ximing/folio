import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'

const books = ['沿江的信', '新月船站', '北山以南', '烟雨入青瓦', '木刻年轮', '夏日远行', '海风的方向', '灯塔守望者', '无名车站', '冬日邮局', '落叶的声音', '石桥往事']
const chapters = ['来信', '往南的列车', '桥上的风', '陌生人', '最后一班轮渡', '船票', '橡树', '回声', '远方', '风铃', '重逢', '家书']
const text = [
  '江面上升起一层极薄的雾。小镇还没醒，只有对岸的报时钟响了六下。',
  '渡船靠岸的时候，柳真发现椅背后夹着一个信封。那信封的边缘沾了水，字迹却依旧清楚。',
  '她把信翻过来。没有邮票，没有地址，只有一行小字。',
  '“请在今天的最后一班船开走以前，把它交给码头上穿蓝衣服的人。”',
  '她往窗外看了一眼。天光初亮，江水显出青绿的底色。老船长刚把缆绳系好，弯腰拾起甲板上的一枚铜钱。',
  '“今天有几班船？”她问。',
  '“只有这一班。”船长说。',
  '信封里传来一声轻响。她连忙低下头，看见一个小小的金属物件正从开口处滑出来。',
  'It was a key, and it was still warm.',
  '河岸边，细长的柳枝垂到水里，几只白鹭沿着稻田边的小路飞过。'
].join('\n')
const user = { id: 'reader', email: 'reader@example.test', displayName: '柳真', createdAt: '2026-01-01' }
const items = books.map((title, i) => ({
  title, id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'), userId: user.id,
  author: ['叶青舟', '唐屿', '许遥', '陈墨'][i % 4], description: text.split('\n')[1], fileSizeBytes: 372803,
  serialStatus: 'completed', category: '传统文学', wordCount: 123000, chapterCount: chapters.length,
  contentSha256: 'a'.repeat(64), updatedAt: '2026-01-02', tags: ['故事', '旅行'],
  readingProgress: i ? null : { chapterIndex: 4, paragraphIndex: 2, scrollRatio: 0.2, updatedAt: '2026-01-02' }
}))
const updatedAt = '2026-01-02T12:30:00Z'
const sourceUrl = 'https://books.example.test/library/river'
Object.assign(items[0], {
  originalFilename: '沿江的信.txt', createdAt: '2026-01-01', sourceUrl, missingChapterCount: 1,
  sources: [{ id: 'source', isPrimary: true, sourceUrl, sourceName: '示例书库', lastChapterCount: 12, lastSyncedAt: updatedAt }]
})
const jobs = items.slice(0, 2).map((book, i) => ({
  id: 'job-' + i, title: book.title, author: book.author, sourceName: '示例书库', sourceUrl, updatedAt,
  bookId: i ? null : book.id, status: i ? 'running' : 'completed', totalChapters: 12,
  fetchedChapters: i ? 8 : 12, failedChapters: 0
}))
const downloads = items.slice(0, 2).map((book, index) => ({ bookId: book.id, title: book.title, percent: 14 + 50 * index, paused: index === 1 }))
const tags = ['旅行', '文学', '故事', '随笔', '海边', '短篇', '成长', '记忆'].map((name, i) => ({name, count: 12 - i}))
const summary = { year: 2026, month: 1, readingDays: 2, today: '2026-01-02', bookCount: 3,
  totalActiveSeconds: 4900, yearActiveSeconds: 4900, monthActiveSeconds: 4900, todayActiveSeconds: 1300 }
const year = { ...summary,
  months: Array.from({length:12}, (_, i) => ({ month: i + 1, activeSeconds: i ? 0 : 4900 })),
  books: items.slice(0, 3).map(({id, title, author}, i) => ({bookId:id, title, author,
    activeSeconds: [2900, 1600, 400][i], readingDays: 1, lastReadOn: summary.today}))
}
const chaptersList = chapters.map((title, index) => ({ title: '第' + (index + 1) + '章  ' + title, index, wordCount: 2400 }))

const matches = [4, 7].map(i => ({
  chapterIndex: i, chapterTitle: chaptersList[i].title, matchCount: text.split('信').length * 4 - 4,
  snippet: text.split('\n').slice(1, 3).join(' ') + '…'
}))
const characters = ['柳真', '老船长', '江宁', '沈岸', '林清'].map((name, i) => ({
  id: String(i), name, aliases: [], note: i ? '' : '在渡船上捡到信封的女孩',
  excerpts: [{ id: 'e' + i, chapterIndex: i % 4, paragraphIndex: i, text: text.split('\n')[i + 1] }]
}))
const relations = [[0, 1, '同行'], [0, 2, '同学'], [2, 3, '表亲'], [1, 4, '师徒']].map(([a, b, label], i) => ({
  id: 'r' + i, fromId: String(a), toId: String(b), fromName: characters[a].name, toName: characters[b].name,
  label, note: '', chapterIndex: 3, paragraphIndex: 1
}))
const graph = {
  bookId: items[0].id, cacheKey: items[0].id + ':4:2:part',
  view: { chapterIndex: 4, paragraphIndex: 2, fullChapter: false, chapterTitle: chaptersList[4].title },
  characters, relations, chapters: chaptersList.slice(0, 5)
}

// Change only the disposable copy. The preview service has no network or credential access.
export function inject(app, screen) {
  const file = name => join(app, 'entry/src/main/ets', name + '.ets')
  const edit = (name, transform) => writeFileSync(file(name), transform(readFileSync(file(name), 'utf8')))
  const literal = value => JSON.stringify(JSON.stringify(value))
  edit('data/Folio', source => source
    .replace(/    if \(this.user\) return this.user[^]*?return this.open\(auth, user, false\)/,
      ['login', 'register'].includes(screen) ? '    return null' : '    this.user = JSON.parse(' + literal(user) + ') as User\n    return this.user')
    .replace(/    return send<OidcStatus>.*$/m, '    return Promise.resolve({enabled: true, registrationEnabled: true} as OidcStatus)')
    .replace('    if (!this.files) return false', '    if (!this.files) return true')
    .replace('    return this.connection().request<T>(path, method, body, operation)', [
      '    if (path.includes("/search?q=")) return JSON.parse(' + literal({matches, totalMatches:matches.reduce((count, item) => count + item.matchCount, 0), truncated:false}) + ') as T',
      '    if (path === "/api/books/tags") return JSON.parse(' + literal({tags}) + ') as T',
      '    if (path === "/api/books/categories") return JSON.parse(' + literal({items:[{category:"传统文学",count:12}]}) + ') as T',
      '    if (path.startsWith("/api/sources/sync-jobs")) return JSON.parse(' + literal({items:jobs,total:jobs.length}) + ') as T',
      '    if (path.startsWith("/api/reading/summary")) return JSON.parse(' + literal(summary) + ') as T',
      '    if (path.startsWith("/api/reading/years/")) return JSON.parse(' + literal(year) + ') as T',
      '    if (path.endsWith("/missing-chapters")) return JSON.parse(' +
        literal({items:[{chapterIndex:1, chapterTitle:chaptersList[1].title, errorMessage:'暂未取得正文'}]}) + ') as T',
      '    if (path.endsWith("/characters")) return JSON.parse(' + literal(graph) + ') as T',
      '    if (path === "/api/books/' + items[0].id + '") return JSON.parse(' + literal(items[0]) + ') as T',
      '    if (path.startsWith("/api/books?")) return JSON.parse(' + literal({items, total: items.length}) + ') as T',
      '    if (path.endsWith("/chapters")) return JSON.parse(' + literal({chapters:chaptersList}) + ') as T',
      '    if (path.includes("/chapters/")) {',
      '      const chapter = JSON.parse(' + literal({content:(text+'\n').repeat(4)}) + ') as Chapter',
      '      chapter.title = (JSON.parse(' + literal(chaptersList) + ') as ChapterSummary[])[Number(path.split("/").pop())].title',
      '      return JSON.parse(JSON.stringify(chapter)) as T',
      '    }',
      '    if (path.endsWith("/translation")) return JSON.parse("null") as T',
      '    throw new Error("预览模式")'
    ].join('\n'))
    .replace('https://folio.aimo.plus', 'https://folio.example.test')
    .replace('    try {\n      return this.files ?', (['paged','turns','spread'].includes(screen) ? '    if (key === "reader-style") return ' +
      literal({paper:screen === 'spread' ? 1 : 2,font:19,leading:1.7,margin:22,gap:12,paged:true,awake:false}) + '\n' : '') +
      '    try {\n      return this.files ?'))
  if (screen === 'list') edit('pages/Shelf', source => source
    .replace("this.grid = folio.read('shelf-layout') !== 'list'", 'this.grid = false'))
  if (screen === 'format') edit('reader/Reader', source => source
    .replace('    this.open()', '    this.open()\n    setTimeout(() => this.toggle("排版"), 450)'))
  if (screen === 'card') {
    // Render the very same card component with fixture data. The desktop's
    // LocalStorage and router are not present in the window preview host.
    const card = readFileSync(join(app, 'entry/src/main/ets/widget/ContinueCard.ets'), 'utf8')
      .replace(/^[^]*?@Component/, '@Component')
      .replace(/@LocalStorageProp\('[^']+'\)/g, '@Prop')
    edit('pages/Index', () => [
      card.replace("struct ContinueCard", "struct PreviewCard"),
      '@Entry', '@Component', 'struct Index {',
      '  build() {',
      '    Column({space: 18}) {',
      '      Column() {',
      '        PreviewCard({heading: "沿江的信", writer: "叶青舟", amount: 34, place: "第 5 章", resumeKey: "preview"})',
      '      }.width(320).height(160).clip(true).borderRadius(22)',
      '      Column() {',
      '        PreviewCard({mini:true, heading: "沿江的信", writer: "叶青舟", amount: 34, place: "第 5 章", resumeKey: "preview"})',
      '      }.width(154).height(154).clip(true).borderRadius(22)',
      "    }.width('100%').height('100%').backgroundColor('#294F46').justifyContent(FlexAlign.Center)",
      '  }', '}'
    ].join('\n'))
    return
  }
  if (screen === 'register') edit('pages/Login', source => source.replace('    this.check()', '    this.mode = 2\n    this.check()'))
  if (screen === 'filters') edit('pages/Shelf', source => source.replace('    this.reload()',
    '    this.reload()\n    setTimeout(() => this.showFilters(), 500)'))
  if (screen === 'downloads') edit('data/Folio', source => source
    .replace('accountDirectory, DownloadListener,', 'accountDirectory, DownloadListener, DownloadState,')
    .replace('    listener([], true)',
    '    listener(JSON.parse(' + literal(downloads) + ') as DownloadState[], true)'))
  if (screen === 'tasks') edit('features/Discover', source => source.replace('  private visibilityChanged()',
    '  aboutToAppear(): void { setTimeout(() => this.switchTo(2), 250) }\n  private visibilityChanged()'))
  if (screen === 'statistics') edit('features/Statistics', source => source.replace('    this.load()', '    this.annual = true\n    this.load()'))
  if (screen === 'word') {
    // Previewer stubs both raw-file access and TextDecoder. Exercise the same lookup
    // with real dictionary rows embedded only into the disposable build.
    const rows = gunzipSync(readFileSync(join(app, '../../packages/api-client/dictionary/ecdict.tsv.gz')))
      .toString('utf8').split('\n').filter(row => row.startsWith('warm'))
    if (!rows.some(row => row.startsWith('warm\t'))) throw Error('Dictionary sample missing')
    edit('components/ReaderTools', source => source.replace(/      const manager = [^]*?return lookup\([^\n]+/,
      () => '      return lookup(JSON.parse(' + literal(rows) + ') as string[], key)'))
  }
  if (screen === 'upload' || screen === 'duplicate') edit('features/TextImport', source => source
    .replace('    this.fillInitial()', '    this.fillInitial()' + (screen === 'duplicate' ?
      '\n    setTimeout(() => { this.existing = "《沿江的信》 · 叶青舟"; this.duplicate = true }, 350)' : ''))
    .replace("filename: string = ''", "filename: string = '《沿江的信》作者：叶青舟.txt'")
    .replace('fileSize: number = 0', 'fileSize: number = 372803')
    .replace("title: string = ''", "title: string = '沿江的信'")
    .replace("author: string = ''", "author: string = '叶青舟'"))
  if (screen === 'word' || screen === 'search') {
    const action = screen === 'word' ? 'this.tools(8, "warm")' : [
      'this.finder.draft = "信"',
      'this.finder.query = "信"',
      'this.panel = "搜索"',
      'setTimeout(() => this.chooseResult(4, "信"), 400)'
    ].join('\n      ')
    edit('reader/Reader', source => source.replace('    this.open()',
      '    this.open()\n    setTimeout(() => {\n      ' + action + '\n    }, 350)'))
  }
  if (screen === 'turns') {
    // Drive the native Swiper through both boundary items, then commit a slider jump.
    edit('reader/Surface', source => source
      .replace('export class Article', 'let turns = 0\nexport class Article')
      .replace('        this.didPage(this.page, true)', [
        '        this.didPage(this.page, true)',
        '        if (turns < 2 && this.article.chapter === 4 - turns) {',
        '          const step = turns++',
        '          setTimeout(() => {',
        '            this.userTurn = true',
        '            if (step === 0) this.swiper.showPrevious()',
        '            else this.swiper.showNext()',
        '          }, step ? 2200 : 2400)',
        '        }'
      ].join('\n')))
    edit('reader/Reader', source => source.replace('    this.open()',
      '    this.open()\n    setTimeout(() => this.scrub(8, SliderChangeMode.End), 7400)'))
  }
  if (screen === 'scrub' || screen === 'translation') {
    const action = screen === 'scrub'
      ? '{ this.chrome = true; this.scrub(8, SliderChangeMode.Moving) }'
      : 'this.toggle("翻译")'
    edit('reader/Reader', source => source.replace('    this.open()', '    this.open()\n    setTimeout(() => ' + action + ', 700)'))
  }
  edit('pages/Index', source => {
    const reader = ['reader','resize','paged','turns','scrub','translation','word','search','hover','format','spread'].includes(screen)
    // Open an old shelf snapshot. The fresh detail above must win.
    const snapshot = { ...items[0], readingProgress: { chapterIndex: 0, scrollRatio: 0, updatedAt: '2026-01-01' } }
    let page = source.replace(/if \(user\) \{\s*this\.enter\(user\)\s*this\.refreshProfile\(user\)\s*\}/, [
      'if (user) this.user = user', reader ? '      this.opened = JSON.parse(' + literal(snapshot) + ') as Book' : '',
      screen === 'share' ? '      this.shared = {uri:"file://docs/river.txt",filename:"《沿江的信》作者：叶青舟.txt",size:372803} as SelectedText' : '',
      ['upload','duplicate'].includes(screen) ? '      this.tab = 1; this.panel = "upload"' : '',
      screen === 'tasks' ? '      this.tab = 1' : '',
      screen === 'downloads' ? '      this.tab = 2' : '',
      screen === 'statistics' ? '      this.tab = 2; this.panel = "stats"' : '',
      screen === 'characters' ? '      this.characters = JSON.parse(' + literal(items[0]) + ') as Book' : '',
      screen === 'detail' ? '      this.pane = "detail"' : '',
      screen === 'resize' ? '      setTimeout(() => {this.viewport = 820}, 2400)\n      setTimeout(() => {this.viewport = 320}, 4900)' : ''
    ].join('\n'))
    if (page === source) throw Error('Preview entry did not match Index boot')
    if (screen === 'hover') page = page.replace('hingeTop: this.hingeTop, hingeBottom: this.hingeBottom',
      'hingeTop: 370, hingeBottom: 400')
    if (screen === 'resize') page = page.replace('struct Index {', 'struct Index {\n  @State viewport: number = 360')
      .replace("}.width('100%').height('100%').backgroundColor(\u0024r('app.color.canvas'))", "}.width(this.viewport).height('100%').backgroundColor(\u0024r('app.color.canvas'))")
    return page
  })
}
