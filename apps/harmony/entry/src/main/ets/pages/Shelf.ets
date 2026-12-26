import { notify } from '../components/Feedback'
import { Book, BookList, TagCount, CategoryCount } from '../data/Models'
import { folio } from '../data/Folio'
import { BookCover } from '../components/BookCover'
import { columns, meta, percent, ShelfFilter, SORT_NAMES, splitWidth, STATUSES, STATUS_NAMES } from '../components/Library'
import { Chooser, confirmRemoval } from '../features/FeatureUI'
import { BookDetail } from './BookDetail'

interface Tags {
  tags: TagCount[]
}

interface Categories {
  items: CategoryCount[]
}

@Component
export struct Shelf {
  @Link pane: string
  @Prop @Watch('reload') revision: number = 0
  @Prop @Watch('readFinished') finished: Book | null = null
  onRead: (book: Book) => void = () => {}
  onCharacters: (book: Book) => void = () => {}
  onLogout: () => void = () => {}
  @State books: Book[] = []
  @State selection: Book | null = null
  @State total: number = 0
  @State page: number = 0
  @State grid: boolean = true
  @State offline: boolean = false
  @State draft: string = ''
  @State filters: ShelfFilter = new ShelfFilter()
  @State pending: ShelfFilter = new ShelfFilter()
  @State categories: string[] = []
  @State tags: string[] = []
  @State loading: boolean = false
  @State refreshing: boolean = false
  @State error: string = ''
  @State widthVp: number = 360
  @State downloading: string = ''
  @State downloaded: number = 0
  @State cacheIds: string[] = []
  private scroll: Scroller = new Scroller()
  private requestId: number = 0

  aboutToAppear(): void {
    this.grid = folio.read('shelf-layout') !== 'list'
    this.reload()
  }

  aboutToDisappear(): void {
    this.requestId++
  }

  private reload(): void {
    this.refreshCache()
    this.load(this.page)
    folio.sync().catch(() => {})
  }

  private refreshCache(): void {
    this.cacheIds = folio.offlineBooks().map((b: Book) => b.id + b.contentSha256)
  }

  private readFinished(): void {
    const book = this.finished
    if (book) this.replace(book)
  }

  private replace(book: Book): void {
    const list = this.books.map((item: Book) => item.id === book.id ? book : item)
    if (this.filters.sort === 0) {
      list.sort((a: Book, b: Book) => (b.readingProgress?.updatedAt ?? '').localeCompare(a.readingProgress?.updatedAt ?? ''))
    }
    this.books = list
    if (this.selection?.id === book.id) this.selection = book
  }

  private async load(page: number = 0): Promise<void> {
    const seq = ++this.requestId
    this.loading = true
    this.error = ''
    const offline = this.offline
    this.filters.q = this.draft.trim()
    try {
      let books: Book[]
      let total: number
      if (offline) {
        const list = this.filters.local(folio.offlineBooks())
        books = list.slice(page * 24, (page + 1) * 24)
        total = list.length
      } else {
        const response = await folio.request<BookList>(this.filters.path(page))
        if (seq !== this.requestId) return
        books = response.items.map((book: Book) => folio.withProgress(book))
        total = response.total
      }
      if (page > 0 && books.length === 0) {
        this.load(Math.max(0, Math.ceil(total / 24) - 1))
        return
      }
      this.books = books
      this.total = total
      this.page = page
      this.selection = books.find((item: Book) => item.id === this.selection?.id) ?? books[0] ?? null
      if (!this.selection && this.pane !== 'filters') this.pane = ''
      if (this.books.length && this.pane !== 'filters') this.scroll.scrollEdge(Edge.Top)
    } catch (error) {
      if (seq !== this.requestId) return
      this.error = folio.expired ? '登录已过期，仍可阅读本地缓存' : (error as Error).message
      if (!this.books.length && !offline && this.cacheIds.length) {
        const local = this.filters.local(folio.offlineBooks())
        this.total = local.length
        this.page = 0
        this.books = local.slice(0, 24)
        this.selection = this.books[0] ?? null
        this.error += '，暂时显示离线书籍'
      }
    } finally {
      if (seq === this.requestId) {
        this.loading = false
        this.refreshing = false
      }
    }
  }

  private async showFilters(): Promise<void> {
    this.pending = this.filters.copy()
    this.pane = 'filters'
    const local = folio.offlineBooks()
    this.categories = Array.from(new Set(local.map((item: Book) => item.category ?? 'uncategorized')))
    const names: string[] = []
    local.forEach((item: Book) => item.tags.forEach((tag: string) => names.push(tag)))
    this.tags = Array.from(new Set(names))
    if (this.offline) return
    try {
      const categories = await folio.request<Categories>('/api/books/categories')
      if (this.pane !== 'filters') return
      this.categories = categories.items.map((item: CategoryCount) => item.category)
      const tags = await folio.request<Tags>('/api/books/tags')
      this.tags = tags.tags.map((item: TagCount) => item.name)
    } catch {
      // Offline facets remain available if the server is unreachable.
    }
  }

  private async cache(book: Book): Promise<void> {
    if (this.downloading === book.id) {
      folio.cancelDownload()
      return
    }
    if (this.downloading) {
      notify(this.getUIContext(), '请等待当前下载完成')
      return
    }
    if (folio.isOffline(book)) {
      confirmRemoval(this.getUIContext(), '仅清理《' + book.title + '》的本机缓存，书库中的原书会保留。', () => {
        folio.remove(book).then(() => {
          this.refreshCache()
          if (this.offline) this.load(this.page)
        }).catch(() => notify(this.getUIContext(), '清理缓存失败'))
      })
      return
    }
    this.downloading = book.id
    this.downloaded = 0
    try {
      await folio.download(book, (done: number, total: number) => {
        this.downloaded = total > 0 ? Math.floor(done / total * 100) : 0
      })
      this.refreshCache()
      notify(this.getUIContext(), '已缓存《' + book.title + '》')
    } catch (error) {
      notify(this.getUIContext(), (error as Error).message)
    } finally {
      this.downloading = ''
    }
  }

  private select(book: Book): void {
    this.selection = book
    this.pane = 'detail'
  }

  private shelfWidth(): number {
    return this.widthVp - (this.selection ? splitWidth(this.widthVp) : 0)
  }

  private tileWidth(): number {
    const width = this.shelfWidth()
    return Math.floor((width - 20) / columns(width)) - 12
  }

  private cached(book: Book): boolean {
    return this.cacheIds.includes(book.id + book.contentSha256)
  }

  @Builder
  private thumbnail(book: Book) {
    Stack({ alignContent: Alignment.BottomEnd }) {
      BookCover({ book: book, coverSize: this.grid ? this.tileWidth() : 62 })
      if (this.cached(book)) {
        Text('离线').fontSize(11).fontColor(Color.White).backgroundColor('#CC203630').padding(4).borderRadius(4)
      }
    }
    .onClick(() => this.onRead(book))
    .gesture(LongPressGesture().onAction(() => this.select(book)))
  }

  @Builder
  private tile(book: Book) {
    if (this.grid) {
      Column({ space: 5 }) {
        this.thumbnail(book)
        Text(book.title).fontWeight(FontWeight.Medium).fontSize(15).fontColor($r('app.color.ink'))
          .width('100%').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).margin({ top: 4 })
        Text(book.author || '佚名').fontSize(12).fontColor($r('app.color.muted'))
          .width('100%').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Progress({ value: percent(book), total: 100 }).width('100%').color($r('app.color.accent'))
          .backgroundColor($r('app.color.line')).style({ strokeWidth: 2 })
      }.width(this.tileWidth() + 12).padding(6).borderRadius(10).margin({ bottom: 12 })
        .backgroundColor(this.widthVp >= 680 && this.selection?.id === book.id ? $r('app.color.soft') : Color.Transparent)
        .onClick(() => this.select(book))
    } else {
      Row({ space: 14 }) {
        this.thumbnail(book)
        Column({ space: 6 }) {
          Text(book.title).fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(book.author || '佚名').fontSize(14).fontColor($r('app.color.muted')).maxLines(1)
          Text(meta(book) + (book.readingProgress ? '   ·   ' + percent(book) + '%' : ''))
            .fontSize(13).fontColor($r('app.color.muted')).maxLines(1)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Text('›').fontSize(22).fontColor($r('app.color.muted'))
      }.width('100%').padding(10).borderRadius(12).margin({ bottom: 8 })
        .backgroundColor(this.widthVp >= 680 && this.selection?.id === book.id ? $r('app.color.soft') : $r('app.color.card'))
        .onClick(() => this.select(book))
    }
  }

  @Builder
  private resumeCard(book: Book) {
    Stack() {
      Image($r('app.media.river')).objectFit(ImageFit.Cover).width('100%').height(132).opacity(0.32)
      Row({ space: 14 }) {
        BookCover({ book, coverSize: 68 })
        Column({ space: 7 }) {
          Text('继续阅读    →').fontColor($r('app.color.accent')).fontSize(14).fontWeight(FontWeight.Medium)
          Text(book.title).fontSize(19).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
          Text('第 ' + ((book.readingProgress?.chapterIndex ?? 0) + 1) + ' 章    ·    ' + percent(book) + '%')
            .fontSize(13).fontColor($r('app.color.muted'))
          Progress({ value: percent(book), total: 100 }).color($r('app.color.accent')).width('100%')
            .backgroundColor($r('app.color.line')).style({ strokeWidth: 4 })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').padding(16)
    }.width('100%').height(132).borderRadius(18).backgroundColor($r('app.color.wash')).clip(true)
      .onClick(() => this.onRead(book))
  }

  private highlighted(id: number): boolean {
    if (id < 0) return id === -2
    return id === 3 ? this.offline : !this.offline && this.filters.status === STATUSES[id]
  }

  @Builder
  private chip(label: string, id: number, action: () => void) {
    Button(id === -1 ? (this.grid ? '列表' : '封面') : label).fontSize(14).height(36).padding({ left: 12, right: 12 })
      .fontColor(this.highlighted(id) ? $r('app.color.on_accent') : $r('app.color.muted'))
      .backgroundColor(this.highlighted(id) ? $r('app.color.accent') : Color.Transparent).onClick(action)
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      Image($r('app.media.logo')).width(32).height(32).borderRadius(8)
      Text('Folio').fontSize(29).fontFamily('serif').fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
      Blank()
      Text(this.total + ' 本').fontColor($r('app.color.muted')).fontSize(14)
      this.chip('', -1, () => {
        this.grid = !this.grid
        folio.write('shelf-layout', this.grid ? 'grid' : 'list')
      })
    }.width('100%').height(54)
    Row({ space: 8 }) {
      Search({ value: this.draft, placeholder: '搜索书名或作者' }).layoutWeight(1).height(44)
        .backgroundColor($r('app.color.card')).maxLength(200)
        .onChange(value => {
          this.draft = value
          if (!value && this.filters.q) this.load()
        }).onSubmit(() => this.load())
      Button('筛选').height(42).fontSize(15).fontColor($r('app.color.accent'))
        .backgroundColor($r('app.color.soft')).onClick(() => this.showFilters())
    }.width('100%')
    Row() {
      ForEach([0, 1, 2], (i: number) => {
        this.chip(STATUS_NAMES[i], i, () => {
          this.offline = false
          if (this.pane === 'detail') this.pane = ''
          this.filters.status = STATUSES[i]
          this.load()
        })
      }, (i: number) => i.toString())
      this.chip('离线', 3, () => {
        this.offline = true
        this.filters.status = ''
        this.load()
      })
    }.width('100%').justifyContent(FlexAlign.SpaceBetween).height(48)
    if (this.filters.tag || this.filters.category || this.filters.missing || this.filters.sort !== 0) {
      Text([SORT_NAMES[this.filters.sort], this.filters.category === 'uncategorized' ? '未分类' : this.filters.category,
        this.filters.tag, this.filters.missing ? '有缺章' : ''].filter((v: string) => v !== '').join(' · ') + '    ×')
        .fontSize(14).fontColor($r('app.color.accent')).padding(8).width('100%').onClick(() => {
          this.filters = new ShelfFilter()
          this.load()
        })
    }
  }

  @Builder
  private filterView() {
    Scroll() {
      Column({ space: 16 }) {
        Text('排序与筛选').fontSize(21).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
        Chooser({ options: SORT_NAMES, index: this.pending.sort, onPick: i => this.pending.sort = i })
        Chooser({
          options: ['全部分类'].concat(this.categories.map((s: string) => s === 'uncategorized' ? '未分类' : s)),
          index: this.categories.indexOf(this.pending.category) + 1,
          onPick: i => this.pending.category = this.categories[i - 1] ?? ''
        })
        Chooser({ options: ['全部标签'].concat(this.tags), index: this.tags.indexOf(this.pending.tag) + 1,
          onPick: i => this.pending.tag = this.tags[i - 1] ?? '' })
        Row() {
          Text('仅显示缺章书籍').fontColor($r('app.color.ink'))
          Blank()
          Toggle({ type: ToggleType.Switch, isOn: this.pending.missing }).selectedColor($r('app.color.accent'))
            .onChange(value => this.pending.missing = value)
        }.width('100%')
        Button('完成').width('100%').backgroundColor($r('app.color.accent')).fontColor($r('app.color.on_accent'))
          .onClick(() => {
            this.filters = this.pending.copy()
            this.pane = ''
            this.load()
          })
        Button('重置').width('100%').backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
          .onClick(() => { this.pending = new ShelfFilter() })
      }.width('100%').padding(24).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%')
  }

  @Builder
  private catalogue() {
    Column() {
      Column() {
        this.header()
      }.padding({ left: 16, right: 16 })
      if (this.error) {
        Text(this.error + (folio.expired ? '  ·  重新登录' : '  ·  重试')).fontColor($r('app.color.danger'))
          .fontSize(14).padding(12).onClick(() => {
            if (folio.expired) this.onLogout()
            else this.load(this.page)
          })
      }
      if (this.loading && !this.books.length) {
        LoadingProgress().width(42).height(42).color($r('app.color.accent')).margin({ top: 40 })
      } else if (this.books.length === 0) {
        Column({ space: 10 }) {
          Text(this.offline ? '尚无离线书籍' : this.total === 0 && !this.filters.q ? '书架暂无书籍' : '没有匹配的书籍')
            .fontSize(20).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
          Text(this.offline ? '在详情中选择「离线缓存整本」' : '试试其他条件，或前往「找书」导入')
            .fontColor($r('app.color.muted')).fontSize(14)
          this.chip('刷新书架', -2, () => this.reload())
        }.margin({ top: 40 })
      } else {
        Refresh({ refreshing: $$this.refreshing }) {
          Scroll(this.scroll) {
            Column() {
              if (this.page === 0 && this.filters.sort === 0 && !this.filters.q && this.books[0]?.readingProgress) {
                Column() {
                  ForEach(this.books.slice(0, 1), (item: Book) => {
                    this.resumeCard(item)
                  }, (item: Book) => item.id + item.updatedAt + (item.readingProgress?.updatedAt ?? ''))
                }.width('100%').padding({ left: 6, right: 6, top: 6, bottom: 16 })
              }
              Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
                ForEach(this.books, (book: Book) => {
                  this.tile(book)
                }, (item: Book) => item.id + item.updatedAt + (item.readingProgress?.updatedAt ?? ''))
              }.width('100%')
              if (this.total > 24) {
                Row() {
                  Button('上一页').fontSize(14).enabled(this.page > 0).backgroundColor($r('app.color.soft'))
                    .fontColor($r('app.color.accent')).onClick(() => this.load(this.page - 1))
                  Text((this.page + 1) + ' / ' + Math.ceil(this.total / 24)).fontColor($r('app.color.muted')).fontSize(14)
                  Button('下一页').fontSize(14).enabled((this.page + 1) * 24 < this.total)
                    .backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
                    .onClick(() => this.load(this.page + 1))
                }.width('100%').justifyContent(FlexAlign.SpaceBetween).margin({ bottom: 24 }).enabled(!this.loading)
              }
            }.width('100%').padding({ left: 10, right: 10, bottom: 12 })
          }.width('100%').height('100%').align(Alignment.Top)
        }.layoutWeight(1).onRefreshing(() => this.reload())
      }
    }.width('100%').height('100%')
  }

  build() {
    Row() {
      Column() {
        if (this.pane === 'filters') {
          this.filterView()
        } else {
          this.catalogue()
        }
      }.height('100%').layoutWeight(1).enabled(this.pane !== 'edit')
        .visibility(this.widthVp >= 680 || !this.pane || this.pane === 'filters' ? Visibility.Visible : Visibility.None)
      if (this.selection && (this.widthVp >= 680 || this.pane === 'detail' || this.pane === 'edit')) {
        Column() {
          BookDetail({ book: this.selection, split: this.widthVp >= 680, pane: this.$pane,
            downloading: this.$downloading, downloaded: this.downloaded, cached: this.cached(this.selection),
            onCache: (book: Book) => this.cache(book), onRead: this.onRead, onCharacters: this.onCharacters,
            onUpdate: (book: Book | null) => {
              if (book) this.replace(book)
              else {
                this.pane = ''
                this.selection = null
                this.refreshCache()
                this.load(this.page)
              }
            }
          })
        }.height('100%').width(splitWidth(this.widthVp) || '100%')
          .enabled(this.pane !== 'filters')
      }
    }.height('100%').width('100%').backgroundColor($r('app.color.canvas'))
      .onAreaChange((_, area) => {
        if (Number(area.width) > 0) this.widthVp = Math.floor(Number(area.width))
      })
  }
}
