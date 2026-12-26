import { Book } from '../data/Models'
import { folio } from '../data/Folio'
import { BookCover } from '../components/BookCover'
import { bytes, CATEGORIES, meta, percent, STATUSES, STATUS_NAMES } from '../components/Library'
import { Chooser, confirmRemoval } from '../features/FeatureUI'

interface BookPatch {
  title: string
  author: string
  description: string | null
  tags: string[]
  category: string | null
  serialStatus: string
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
  @Link downloading: string
  @Prop downloaded: number = 0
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
  private scroll: Scroller = new Scroller()

  private changeBook(): void {
    this.message = ''
    if (this.pane !== 'edit') this.scroll.scrollEdge(Edge.Top)
  }

  private edit(): void {
    this.title = this.book.title
    this.author = this.book.author
    this.description = this.book.description ?? ''
    this.tags = this.book.tags.join('，')
    this.category = CATEGORIES.indexOf(this.book.category ?? '') + 1
    this.status = STATUSES.indexOf(this.book.serialStatus) - 1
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
    if (this.busy || !this.book.sourceUrl) return
    this.busy = true
    try {
      const body: Job = { bookId: this.book.id, url: this.book.sourceUrl, repairMissing: repair }
      if (this.book.sourceId) body.sourceId = this.book.sourceId
      await folio.request<Object>('/api/sources/sync-jobs', 'POST', body)
      this.message = '已提交，请在「找书」的任务列表中查看进度'
    } catch (error) {
      this.message = (error as Error).message
    } finally {
      this.busy = false
    }
  }

  private offlineLabel(): string {
    if (this.downloading === this.book.id) return '取消下载  ' + this.downloaded + '%'
    return this.cached ? '清理本书缓存' : '离线缓存整本'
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
  private details() {
    BookCover({ book: this.book, coverSize: 128 })
    Text(this.book.title).fontSize(24).fontWeight(FontWeight.Bold)
      .fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
    Text([this.book.author || '佚名', this.book.category || '未分类',
      STATUS_NAMES[STATUSES.indexOf(this.book.serialStatus)]].join('   ·   '))
      .fontSize(15).fontColor($r('app.color.muted')).textAlign(TextAlign.Center)
    Text(meta(this.book) + '   ·   ' + bytes(this.book.fileSizeBytes)).fontSize(13).fontColor($r('app.color.muted'))
    if (this.book.missingChapterCount > 0) {
      Text('缺少 ' + this.book.missingChapterCount + ' 章').fontColor($r('app.color.danger')).fontSize(14)
    }
    Button(this.book.readingProgress ? '继续阅读   ·   ' + percent(this.book) + '%' : '开始阅读')
      .width('100%').height(50).borderRadius(14).fontColor($r('app.color.on_accent'))
      .backgroundColor($r('app.color.accent')).onClick(() => this.onRead(this.book))
    this.action('', () => this.onCache(this.book))
    this.action('人物关系', () => this.onCharacters(this.book))
    if (this.book.description) {
      Text(this.book.description).width('100%').lineHeight(26).fontSize(16).fontColor($r('app.color.ink'))
    }
    if (this.book.tags.length > 0) {
      Text('#' + this.book.tags.join('   #')).width('100%').fontColor($r('app.color.accent')).fontSize(14)
    }
    if (this.book.sourceUrl) {
      this.action('追更同步', () => this.sync(false))
      if (this.book.missingChapterCount > 0) {
        this.action('智能补章', () => this.sync(true))
      }
    }
    Button('删除书籍').fontColor($r('app.color.danger')).backgroundColor(Color.Transparent)
      .enabled(!this.downloading).onClick(() => {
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
            .backgroundColor(Color.Transparent).onClick(() => this.edit())
        }
      }.width('100%').padding({ left: 12, right: 10 }).height(56).enabled(!this.busy)
      if (this.message) {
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
        }.width('100%').constraintSize({ maxWidth: 500 }).padding(20).enabled(!this.busy)
      }.layoutWeight(1).width('100%')
    }.height('100%').width('100%').backgroundColor($r('app.color.card'))
  }
}
