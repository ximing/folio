import { common } from '@kit.AbilityKit'
import { Book, BookSourceLink } from '../data/Models'
import { folio } from '../data/Folio'
import { BookCover } from '../components/BookCover'
import { saveText } from '../components/ExportText'
import { bytes, CATEGORIES, fileDate, meta, percent, STATUSES, STATUS_NAMES } from '../components/Library'
import { Chooser, confirmRemoval } from '../features/FeatureUI'

interface BookPatch {
  title: string
  author: string
  description: string | null
  tags: string[]
  category: string | null
  serialStatus: string
}

interface MissingChapter {
  chapterIndex: number
  chapterTitle: string
  errorMessage: string
}

interface MissingList {
  items: MissingChapter[]
}

interface Job {
  bookId: string
  url: string
  repairMissing: boolean
  sourceId?: string
}

@Component
export struct BookDetail {
  @Require @Prop @Watch('changeBook') book: Book
  @Prop split: boolean = false
  @Link pane: string
  @Prop downloaded: number = -1
  @Prop cached: boolean = false
  onRead: (book: Book) => void = () => {}
  onCache: (book: Book) => void = () => {}
  onCharacters: (book: Book) => void = () => {}
  onUpdate: (book: Book | null) => void = () => {}
  @State title: string = ''
  @State author: string = ''
  @State description: string = ''
  @State category: number = 0
  @State status: number = 0
  @State tags: string = ''
  @State busy: boolean = false
  @State message: string = ''
  @State private data: Book | null = null
  @State private missing: MissingChapter[] = []
  @State private missingLimit: number = 5
  @State private expanded: boolean = false
  @State private metadataError: string = ''
  @State private metadataBusy: boolean = false
  @State private exporting: boolean = false
  private exportId: number = 0
  private requestId: number = 0
  private currentKey: string = ''
  private scroll: Scroller = new Scroller()

  aboutToAppear(): void {
    this.changeBook()
  }

  aboutToDisappear(): void {
    this.requestId++
    this.exportId++
  }

  private async loadDetails(): Promise<void> {
    const seq = ++this.requestId
    const book = this.book
    this.metadataBusy = true
    this.metadataError = ''
    const path = '/api/books/' + encodeURIComponent(book.id)
    try {
      const detail = await folio.request<Book>(path)
      if (seq !== this.requestId || detail.id !== book.id) return
      if (detail.contentSha256 !== book.contentSha256) {
        this.metadataError = '服务器有新版本，请刷新书架后查看'
        return
      }
      this.data = detail
      if (detail.missingChapterCount > 0) {
        const rows = await folio.request<MissingList>(path + '/missing-chapters')
        if (seq === this.requestId) this.missing = rows.items
      }
    } catch {
      if (seq === this.requestId) this.metadataError = this.data ? '缺章明细未能加载' : '未能更新书籍资料'
    } finally {
      if (seq === this.requestId) this.metadataBusy = false
    }
  }

  private changeBook(): void {
    const key = this.book.id + ':' + this.book.updatedAt + ':' + this.book.contentSha256
    if (this.currentKey === key) return
    if (this.currentKey && this.pane !== 'edit') this.scroll.scrollEdge(Edge.Top)
    this.currentKey = key
    this.exportId++
    this.exporting = false
    this.message = ''
    this.data = null
    this.missing = []
    this.missingLimit = 5
    this.expanded = false
    this.loadDetails()
  }

  private current(): Book {
    return this.data ?? this.book
  }

  private edit(): void {
    const latest = this.current()
    this.title = latest.title
    this.author = latest.author
    this.description = latest.description ?? ''
    this.tags = latest.tags.join('，')
    this.category = CATEGORIES.indexOf(latest.category ?? '') + 1
    this.status = STATUSES.indexOf(latest.serialStatus) - 1
    this.pane = 'edit'
    this.message = ''
    this.scroll.scrollEdge(Edge.Top)
  }

  private async save(): Promise<void> {
    if (this.busy) return
    if (!this.title.trim()) {
      this.message = '书名不能为空'
      return
    }
    const body: BookPatch = {
      title: this.title.trim(), author: this.author.trim(), description: this.description.trim() || null,
      tags: this.tags.split(/[,，、;\n]+/).map((tag: string) => tag.trim()).filter((tag: string) => tag.length > 0),
      category: CATEGORIES[this.category - 1] ?? null, serialStatus: STATUSES[this.status + 1]
    }
    this.busy = true
    try {
      const result = await folio.request<Book>('/api/books/' + this.book.id, 'PATCH', body)
      result.readingProgress = this.book.readingProgress
      this.pane = 'detail'
      this.onUpdate(result)
    } catch (error) {
      this.message = (error as Error).message
    } finally {
      this.busy = false
    }
  }

  private async remove(): Promise<void> {
    if (this.busy) return
    this.busy = true
    const book = this.book
    try {
      await folio.request<void>('/api/books/' + book.id, 'DELETE')
      await folio.remove(book)
      this.onUpdate(null)
    } catch (error) {
      this.message = (error as Error).message
    } finally {
      this.busy = false
    }
  }

  private async sync(repair: boolean): Promise<void> {
    const book = this.current()
    if (this.busy || !book.sourceUrl) return
    this.busy = true
    try {
      const body: Job = { bookId: book.id, url: book.sourceUrl, repairMissing: repair }
      if (book.sourceId) body.sourceId = book.sourceId
      await folio.request<Object>('/api/sources/sync-jobs', 'POST', body)
      if (this.book.id === book.id) this.message = '已提交，请在「找书」的任务列表中查看进度'
    } catch (error) {
      if (this.book.id === book.id) this.message = (error as Error).message
    } finally {
      this.busy = false
    }
  }

  private offlineLabel(): string {
    if (this.downloaded >= 0) return '取消下载  ' + this.downloaded + '%'
    return this.cached ? '清理本书缓存  ·  ' + bytes(this.book.fileSizeBytes) : '离线缓存整本'
  }

  private async exportOriginal(): Promise<void> {
    if (this.exporting || this.busy) return
    const book = this.current()
    const seq = ++this.exportId
    // In split mode a default selection can be visible before the first tap.
    if (!this.pane) this.pane = 'detail'
    const pane = this.pane
    const current = (): boolean => seq === this.exportId && this.pane === pane
    this.message = ''
    this.exporting = true
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext
      const saved = await saveText(context, book, current)
      if (current() && saved) this.message = 'TXT 原文已保存到所选位置'
    } catch (error) {
      if (current()) this.message = (error as Error).message || '保存 TXT 失败，请重试'
    } finally {
      if (seq === this.exportId) this.exporting = false
    }
  }

  @Builder
  private action(label: string, run: () => void) {
    Button(label || this.offlineLabel()).width('100%').height(46).borderRadius(13).fontSize(16)
      .backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent')).onClick(run)
  }

  @Builder
  private editor() {
    TextInput({ text: this.title, placeholder: '书名' }).maxLength(200).onChange(v => this.title = v)
    TextInput({ text: this.author, placeholder: '作者' }).maxLength(120).onChange(v => this.author = v)
    TextArea({ text: this.description, placeholder: '简介' }).height(148).maxLength(4000)
      .onChange(v => this.description = v)
    TextInput({ text: this.tags, placeholder: '标签，逗号分隔' }).onChange(v => this.tags = v)
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
      Chooser({ options: ['未分类'].concat(CATEGORIES), index: this.category, onPick: i => this.category = i })
      Chooser({ options: STATUS_NAMES.slice(1), index: this.status, onPick: i => this.status = i })
    }
    this.action('保存修改', () => this.save())
  }

  @Builder
  private missingPanel() {
    Column({ space: 8 }) {
      Text('缺少 ' + this.current().missingChapterCount + ' 章').fontSize(15)
        .fontWeight(FontWeight.Medium).fontColor($r('app.color.danger'))
      ForEach(this.missing.slice(0, this.missingLimit), (row: MissingChapter) => {
        Text('第 ' + (row.chapterIndex + 1) + ' 章  ·  ' + row.chapterTitle)
          .fontSize(14).fontColor($r('app.color.ink')).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      })
      if (this.missing.length > this.missingLimit) {
        Button('查看更多  ·  还剩 ' + (this.missing.length - this.missingLimit) + ' 章')
          .fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft')).fontSize(14)
          .onClick(() => { this.missingLimit += 20 })
      }
      if (this.current().sourceUrl) {
        this.action('智能补章', () => this.sync(true))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
      .backgroundColor($r('app.color.canvas')).borderRadius(14)
  }

  @Builder
  private sources() {
    Column({ space: 10 }) {
      Text('关联书源').fontSize(17).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
      if (this.current().sources?.length) {
        ForEach(this.current().sources ?? [], (source: BookSourceLink) => {
          Row({ space: 10 }) {
            Text(source.sourceName || source.sourceId || '自定义书源').fontSize(15)
              .fontColor($r('app.color.ink')).layoutWeight(1)
            if (source.isPrimary) {
              Text('主书源').fontSize(12).fontColor($r('app.color.accent')).padding(5)
                .backgroundColor($r('app.color.soft')).borderRadius(7)
            }
          }.width('100%')
          Text(source.sourceUrl).fontSize(13).fontColor($r('app.color.muted')).copyOption(CopyOptions.LocalDevice)
          Text((source.lastChapterCount !== null ? '已抓取 ' + source.lastChapterCount + ' 章  ·  ' : '') +
            (source.lastSyncedAt ? '同步于 ' + fileDate(source.lastSyncedAt) : '关联于 ' + fileDate(source.createdAt)))
            .fontSize(13).fontColor($r('app.color.muted'))
        })
      } else if (this.current().sourceUrl) {
        Text(this.current().sourceUrl ?? '').fontSize(13).fontColor($r('app.color.muted')).copyOption(CopyOptions.LocalDevice)
        if (this.current().lastSyncedAt) {
          Text('同步于 ' + fileDate(this.current().lastSyncedAt)).fontSize(13).fontColor($r('app.color.muted'))
        }
      } else if (!this.metadataBusy) {
        Text('本地上传或尚未关联书源').fontSize(14).fontColor($r('app.color.muted'))
      }
      if (this.current().sourceUrl) {
        this.action('追更同步', () => this.sync(false))
      }
      if (this.metadataBusy) {
        Text('正在读取书籍资料…').fontSize(13).fontColor($r('app.color.muted'))
      } else if (this.metadataError) {
        Text(this.metadataError + '  ·  重试').fontSize(14).fontColor($r('app.color.accent')).padding({ top: 6, bottom: 6 })
          .onClick(() => this.loadDetails())
      }
    }.alignItems(HorizontalAlign.Start).width('100%')
  }

  @Builder
  private fileInfo() {
    Column({ space: 8 }) {
      Text('文件信息').fontSize(17).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
      if (this.current().originalFilename) {
        Text('原始文件名   ' + this.current().originalFilename).fontSize(14)
          .fontColor($r('app.color.ink')).copyOption(CopyOptions.LocalDevice)
      }
      Text('入库时间   ' + fileDate(this.current().createdAt)).fontSize(14).fontColor($r('app.color.muted'))
      Text('最近更新   ' + fileDate(this.current().updatedAt)).fontSize(14).fontColor($r('app.color.muted'))
      this.action('保存 TXT 原文', () => this.exportOriginal())
      if (!this.cached) {
        Text('将先下载并保留离线副本，再选择保存位置。').fontSize(13).fontColor($r('app.color.muted'))
      }
    }.alignItems(HorizontalAlign.Start).width('100%')
  }

  @Builder
  private details() {
    BookCover({ book: this.book, coverSize: 128 })
    Text(this.current().title).fontSize(24).fontWeight(FontWeight.Bold)
      .fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
    Text([this.current().author || '佚名', this.current().category || '未分类',
      STATUS_NAMES[STATUSES.indexOf(this.current().serialStatus)]].join('   ·   '))
      .fontSize(15).fontColor($r('app.color.muted')).textAlign(TextAlign.Center)
    Text(meta(this.book) + '   ·   ' + bytes(this.book.fileSizeBytes)).fontSize(13).fontColor($r('app.color.muted'))
    Button(this.book.readingProgress ? '继续阅读  ·  第 ' + (this.book.readingProgress.chapterIndex + 1) +
      ' 章  ·  ' + percent(this.book) + '%' : '开始阅读')
      .width('100%').height(50).borderRadius(14).fontColor($r('app.color.on_accent'))
      .backgroundColor($r('app.color.accent')).onClick(() => this.onRead(this.book))
    this.action('', () => this.onCache(this.current()))
    this.action('人物关系', () => this.onCharacters(this.book))
    if (this.current().missingChapterCount > 0) {
      this.missingPanel()
    }
    if (this.current().description) {
      Text(this.current().description ?? '').width('100%').lineHeight(26).fontSize(16).fontColor($r('app.color.ink'))
        .maxLines(this.expanded || (this.current().description?.length ?? 0) <= 100 ? 4000 : 4)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if ((this.current().description?.length ?? 0) > 100) {
        Button(this.expanded ? '收起简介' : '展开简介').height(36).fontSize(14)
          .fontColor($r('app.color.accent')).backgroundColor(Color.Transparent)
          .onClick(() => { this.expanded = !this.expanded })
      }
    }
    if (this.current().tags.length > 0) {
      Text('#' + this.current().tags.join('   #')).width('100%').fontColor($r('app.color.accent')).fontSize(14)
    }
    Divider().color($r('app.color.line'))
    this.sources()
    Divider().color($r('app.color.line'))
    this.fileInfo()
    Button('删除书籍').fontColor($r('app.color.danger')).backgroundColor(Color.Transparent)
      .enabled(this.downloaded < 0).onClick(() => {
        confirmRemoval(this.getUIContext(), '将从服务器和本机删除《' + this.book.title + '》，无法撤销。', () => this.remove())
      })
  }

  build() {
    Column() {
      Row() {
        if (!this.split || this.pane === 'edit') {
          Button(this.pane === 'edit' ? '取消' : '返回').fontColor($r('app.color.accent'))
            .backgroundColor($r('app.color.soft')).fontSize(14).onClick(() => {
              this.pane = this.pane === 'edit' ? 'detail' : ''
              this.message = ''
            })
        }
        Text(this.pane === 'edit' ? '编辑书籍' : '书籍详情').fontSize(18).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.ink')).margin({ left: 10 })
        Blank()
        if (this.pane !== 'edit') {
          Button('编辑').fontSize(15).fontColor($r('app.color.accent'))
            .backgroundColor(Color.Transparent).enabled(!this.exporting).onClick(() => this.edit())
        }
      }.width('100%').padding({ left: 12, right: 10 }).height(56).enabled(!this.busy)
      if (this.exporting) {
        Row({ space: 8 }) {
          Text(this.downloaded >= 0 ? '下载原文  ' + this.downloaded + '%' : '正在保存 TXT…')
            .layoutWeight(1).fontSize(14).fontColor($r('app.color.ink'))
          if (this.downloaded >= 0) {
            Button('取消下载').fontSize(14).fontColor($r('app.color.accent')).backgroundColor(Color.Transparent)
              .onClick(() => folio.cancelDownload(this.book.id))
          }
        }.width('100%').padding(10).backgroundColor($r('app.color.soft'))
      } else if (this.message) {
        Text(this.message).fontSize(14).fontColor($r('app.color.ink')).backgroundColor($r('app.color.soft'))
          .padding(12).width('100%').onClick(() => { this.message = '' })
      }
      Scroll(this.scroll) {
        Column({ space: 14 }) {
          if (this.pane === 'edit') {
            this.editor()
          } else {
            this.details()
          }
        }.width('100%').constraintSize({ maxWidth: 500 }).padding(20).enabled(!this.busy && !this.exporting)
      }.layoutWeight(1).width('100%')
    }.height('100%').width('100%').backgroundColor($r('app.color.card'))
  }
}
