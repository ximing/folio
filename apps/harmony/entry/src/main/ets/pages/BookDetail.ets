import { common } from '@kit.AbilityKit'
import { Book, BookSourceLink } from '../data/Models'
import { Cancellation, folio } from '../data/Folio'
import { BookCover } from '../components/BookCover'
import { choosePhoto, saveCover } from '../components/CoverPhoto'
import { saveText } from '../components/ExportText'
import { bytes, CATEGORIES, fileDate, mergeTags, meta, percent, STATUSES, STATUS_NAMES } from '../components/Library'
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
  @Prop paused: boolean = false
  @Prop offlineBook: Book | null = null
  onRead: (book: Book) => void = () => {}
  onCache: (book: Book) => void = () => {}
  onCharacters: (book: Book) => void = () => {}
  onUpdate: (book: Book | null) => void = () => {}
  @State title: string = ''
  @State author: string = ''
  @State description: string = ''
  @State category: number = 0
  @State status: number = 0
  @State tags: string[] = []
  @State private draftTag: string = ''
  @State private photo: string = ''
  @State private removePhoto: boolean = false
  @State private newer: Book | null = null
  private editing: Cancellation = new Cancellation()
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
    this.editing.cancel()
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
        this.newer = folio.withProgress(detail)
        return
      }
      this.newer = null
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
    this.newer = null
    this.exportId++
    this.exporting = false
    if (this.pane !== 'edit') this.message = ''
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
    this.editing.cancel()
    this.editing = new Cancellation()
    this.photo = ''
    this.removePhoto = false
    this.title = latest.title
    this.author = latest.author
    this.description = latest.description ?? ''
    this.tags = latest.tags.slice()
    this.draftTag = ''
    this.category = CATEGORIES.indexOf(latest.category ?? '') + 1
    this.status = STATUSES.indexOf(latest.serialStatus) - 1
    this.pane = 'edit'
    this.message = ''
    this.scroll.scrollEdge(Edge.Top)
  }

  private addTags(): boolean {
    try {
      this.tags = mergeTags(this.tags, this.draftTag)
      this.draftTag = ''
      this.message = ''
      return true
    } catch (error) {
      this.message = (error as Error).message
      return false
    }
  }

  private async pickPhoto(): Promise<void> {
    if (this.busy) return
    const operation = this.editing
    this.busy = true
    this.message = ''
    try {
      const uri = await choosePhoto()
      if (!operation.cancelled && uri) {
        this.photo = uri
        this.removePhoto = false
      }
    } catch (error) {
      if (!operation.cancelled) this.message = (error as Error).message
    } finally {
      if (!operation.cancelled) this.busy = false
    }
  }

  private async save(): Promise<void> {
    if (this.busy) return
    if (!this.title.trim()) {
      this.message = '书名不能为空'
      return
    }
    if (!this.addTags()) return
    const operation = this.editing
    const initial = this.current()
    const body: BookPatch = {
      title: this.title.trim(), author: this.author.trim(), description: this.description.trim() || null,
      tags: this.tags,
      category: CATEGORIES[this.category - 1] ?? null, serialStatus: STATUSES[this.status + 1]
    }
    const changed = body.title !== initial.title || body.author !== initial.author ||
      body.description !== initial.description || body.category !== initial.category ||
      body.serialStatus !== initial.serialStatus || JSON.stringify(body.tags) !== JSON.stringify(initial.tags)
    if (!changed && !this.photo && !this.removePhoto) {
      this.pane = 'detail'
      return
    }
    let updated: Book | null = null
    this.busy = true
    try {
      if (changed) {
        updated = await folio.request<Book>('/api/books/' + initial.id, 'PATCH', body, operation)
        if (operation.cancelled || initial.id !== this.book.id) return
        updated.readingProgress = this.book.readingProgress
        folio.updateOfflineMetadata(updated)
      }
      let result = updated ?? initial
      if (this.photo) {
        const context = this.getUIContext().getHostContext() as common.UIAbilityContext
        result = await saveCover(context.cacheDir, this.photo, result, operation)
      } else if (this.removePhoto) {
        result = await folio.removeCover(result)
      }
      if (operation.cancelled || initial.id !== this.book.id) return
      result.readingProgress = this.book.readingProgress
      this.pane = 'detail'
      this.onUpdate(result)
    } catch (error) {
      if (operation.cancelled || initial.id !== this.book.id) return
      if (updated) this.onUpdate(updated)
      this.message = (updated ? '书籍资料已保存，封面更新失败。' : '') + (error as Error).message
    } finally {
      if (!operation.cancelled) this.busy = false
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
    if (this.cached && !this.newer) return '清理本书缓存  ·  ' + bytes(this.book.fileSizeBytes)
    const target = this.newer ?? this.current()
    const partial = folio.partialPercent(target)
    if (partial >= 0) return '继续下载  ·  ' + partial + '%'
    return this.offlineBook ? '更新离线版本  ·  ' + bytes(target.fileSizeBytes) : '离线缓存整本'
  }

  private async togglePause(): Promise<void> {
    const id = this.book.id
    try {
      if (this.paused) await folio.resumeDownload(id)
      else await folio.pauseDownload(id)
    } catch (error) {
      if (id === this.book.id) this.message = (error as Error).message
    }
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
    Row({ space: 16 }) {
      if (this.photo) {
        Image(this.photo).width(76).height(108).objectFit(ImageFit.Cover).borderRadius(6)
      } else {
        BookCover({ book: this.current(), coverSize: 76, hideImage: this.removePhoto })
      }
      Column({ space: 4 }) {
        Button(this.photo || this.current().coverKey ? '更换封面' : '选择封面').width('100%')
          .fontSize(14).height(40).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
          .onClick(() => this.pickPhoto())
        if (this.photo || this.removePhoto) {
          Button('撤销封面修改').width('100%').fontSize(14).height(38).fontColor($r('app.color.muted'))
            .backgroundColor(Color.Transparent).onClick(() => {
              this.photo = ''
              this.removePhoto = false
            })
        } else if (this.current().coverKey || this.current().coverUrl) {
          Button('移除封面').width('100%').fontSize(14).height(38).fontColor($r('app.color.danger'))
            .backgroundColor(Color.Transparent).onClick(() => { this.removePhoto = true })
        }
      }.layoutWeight(1)
    }.width('100%')
    if (this.photo || this.removePhoto) {
      Text(this.photo ? '保存修改时会上传处理后的封面。' : '保存修改后将恢复默认封面。')
        .fontSize(13).fontColor($r('app.color.muted')).width('100%')
    }
    TextInput({ text: this.title, placeholder: '书名' }).maxLength(200).onChange(v => this.title = v)
    TextInput({ text: this.author, placeholder: '作者' }).maxLength(120).onChange(v => this.author = v)
    TextArea({ text: this.description, placeholder: '简介' }).height(148).maxLength(4000)
      .onChange(v => this.description = v)
    Text('标签  ·  ' + this.tags.length + ' / 20').width('100%').fontSize(14).fontColor($r('app.color.muted'))
    if (this.tags.length) {
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.tags, (tag: string) => {
          Button(tag + '   ×').fontSize(14).height(36).padding({ left: 12, right: 12 })
            .constraintSize({ maxWidth: '96%' }).margin({ right: 6, bottom: 6 })
            .fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
            .accessibilityText('移除标签' + tag)
            .onClick(() => { this.tags = this.tags.filter((item: string) => item !== tag) })
        }, (tag: string) => tag)
      }.width('100%')
    }
    Row({ space: 8 }) {
      TextInput({ text: this.draftTag, placeholder: '标签，逗号分隔' }).layoutWeight(1)
        .onChange(v => this.draftTag = v).onSubmit(() => { this.addTags() })
      Button('添加').height(40).fontSize(14).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
        .enabled(!!this.draftTag.trim()).onClick(() => { this.addTags() })
    }.width('100%')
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
  private offlineActions() {
    if (this.offlineBook && (this.newer || !this.cached)) {
      Column({ space: 7 }) {
        Text('离线版本可更新').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
        Text('本机 ' + this.offlineBook.chapterCount + ' 章  ·  云端 ' + (this.newer ?? this.book).chapterCount +
          ' 章。更新完成前仍可阅读本机版本。').fontSize(14).lineHeight(21).fontColor($r('app.color.muted'))
        if (!this.cached) {
          Button('阅读本机版本').fontSize(14).fontColor($r('app.color.accent')).backgroundColor(Color.Transparent)
            .onClick(() => { if (this.offlineBook) this.onRead(this.offlineBook) })
        }
      }.alignItems(HorizontalAlign.Start).width('100%').padding(14).borderRadius(14).backgroundColor($r('app.color.canvas'))
    }
    if (this.downloaded >= 0) {
      Row({ space: 8 }) {
        Button((this.paused ? '继续' : '暂停') + '  ' + this.downloaded + '%').layoutWeight(1).height(44)
          .fontSize(15).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
          .onClick(() => this.togglePause())
        Button('取消下载').fontSize(14).height(44).backgroundColor($r('app.color.canvas'))
          .fontColor($r('app.color.danger')).onClick(() => folio.cancelDownload(this.book.id))
      }.width('100%')
    } else if (this.newer && !this.offlineBook) {
      this.action('查看云端新版本', () => { if (this.newer) this.onUpdate(this.newer) })
    } else {
      this.action('', () => this.onCache(this.newer ?? this.current()))
      if (this.offlineBook && (this.newer || !this.cached)) {
        Button('清理旧版本').fontSize(14).fontColor($r('app.color.muted')).backgroundColor(Color.Transparent)
          .onClick(() => { if (this.offlineBook) this.onCache(this.offlineBook) })
      }
    }
  }

  @Builder
  private details() {
    BookCover({ book: this.current(), coverSize: 128 })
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
    this.offlineActions()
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
            if (this.paused) {
              Button('继续').fontSize(14).fontColor($r('app.color.accent')).backgroundColor(Color.Transparent)
                .onClick(() => this.togglePause())
            }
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
