import { notify } from '../components/Feedback'
import { Book, BookList, TagCount, CategoryCount } from '../data/Models'
import { DownloadState, folio } from '../data/Folio'
import { BookCover } from '../components/BookCover'
import { appendBooks, CATEGORIES, categoryLabels, columns, localCategories, localTags, matchTags, meta, PAGE_SIZE,
  percent, recentBook, recentLabel, shelfRows, ShelfFilter, SORT_NAMES, splitWidth, STATUSES, STATUS_NAMES } from '../components/Library'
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
  onDiscover: () => void = () => {}
  onRecent: (book: Book | null) => void = () => {}
  @State books: Book[] = []
  @State selection: Book | null = null
  @State total: number = 0
  @State page: number = 0
  @State firstPage: number = 0
  @State grid: boolean = true
  @State offline: boolean = false
  @State draft: string = ''
  @State filters: ShelfFilter = new ShelfFilter()
  @State pending: ShelfFilter = new ShelfFilter()
  @State categories: CategoryCount[] = []
  @State tags: TagCount[] = []
  @State tagSearch: string = ''
  @State tagLimit: number = PAGE_SIZE
  @State moreError: string = ''
  @State localFallback: boolean = false
  @State loadingMore: boolean = false
  @State loading: boolean = false
  @State refreshing: boolean = false
  @State error: string = ''
  @State widthVp: number = 360
  @State downloads: DownloadState[] = []
  @State cache: Book[] = []
  private scroll: Scroller = new Scroller()
  private requestId: number = 0
  private filterId: number = 0
  private listKey: string = ''
  private unsubscribe?: () => void

  aboutToAppear(): void {
    this.grid = folio.read('shelf-layout') !== 'list'
    this.unsubscribe = folio.subscribeDownloads((active: DownloadState[], libraryChanged: boolean) => {
      this.downloads = active
      if (libraryChanged) {
        this.refreshCache()
        if ((this.offline || this.localFallback) && !this.loading && this.pane !== 'edit') this.updateLocal()
      }
    })
    this.reload()
  }

  aboutToDisappear(): void {
    this.requestId++
    this.filterId++
    this.unsubscribe?.()
    this.unsubscribe = undefined
  }

  private reload(): void {
    this.refreshCache()
    this.load()
    folio.sync().catch(() => {})
  }

  private refreshCache(): void {
    this.cache = folio.offlineBooks()
  }

  private readFinished(): void {
    const book = this.finished
    if (book) this.replace(book)
  }

  private replace(book: Book): void {
    this.refreshCache()
    const list = this.books.map((item: Book) => item.id === book.id ? book : item)
    if (this.filters.sort === 0) {
      list.sort((a: Book, b: Book) => (b.readingProgress?.updatedAt ?? '').localeCompare(a.readingProgress?.updatedAt ?? ''))
    }
    this.books = list
    if (this.selection?.id === book.id) this.selection = book
  }

  private updateLocal(): void {
    const matches = this.filters.local(folio.offlineBooks())
    this.total = matches.length
    this.firstPage = 0
    this.page = Math.min(this.page, Math.max(0, Math.ceil(this.total / PAGE_SIZE) - 1))
    this.books = matches.slice(0, (this.page + 1) * PAGE_SIZE)
    this.selection = this.books.find((book: Book) => book.id === this.selection?.id) ?? this.books[0] ?? null
    if (!this.selection && this.pane !== 'filters') this.pane = ''
  }

  private loadNext(): void {
    if (this.loading || this.refreshing || this.loadingMore || this.moreError || this.pane === 'edit') return
    if (this.error && !this.localFallback) return
    if ((this.page + 1) * PAGE_SIZE < this.total) this.load(this.page + 1, true)
  }

  private async load(page: number = 0, append: boolean = false): Promise<void> {
    const seq = ++this.requestId
    const wasFallback = this.localFallback
    this.loading = !append
    this.loadingMore = append
    this.moreError = ''
    if (!append) {
      this.error = ''
      this.localFallback = false
      this.filters.q = this.draft.trim()
      const listKey = (this.offline ? 'offline' : 'online') + this.filters.path(0)
      if (listKey !== this.listKey) {
        this.books = []
        this.total = 0
        this.page = 0
        this.selection = null
        this.listKey = listKey
      }
    }
    const local = this.offline || this.localFallback
    try {
      let books: Book[]
      let total: number
      if (local) {
        const list = this.filters.local(folio.offlineBooks())
        books = list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
        total = list.length
      } else {
        const response = await folio.request<BookList>(this.filters.path(page))
        if (seq !== this.requestId) return
        books = response.items.map((book: Book) => folio.withProgress(book))
        total = response.total
        if (this.cache.length) {
          for (const item of books) {
            if (this.cached(item)) folio.updateOfflineMetadata(item)
          }
          this.refreshCache()
        }
        if (!page && !this.filters.filtered() && this.filters.sort === 0) this.onRecent(recentBook(books))
      }
      if (!books.length && page > 0) {
        if (append) this.total = this.books.length
        else this.load()
        return
      }
      this.books = append ? appendBooks(this.books, books) : books
      this.total = total
      this.page = page
      if (!append) {
        this.firstPage = page
        this.selection = books.find((item: Book) => item.id === this.selection?.id) ?? books[0] ?? null
        if (!this.selection && this.pane !== 'filters') this.pane = ''
        if (this.books.length && this.pane !== 'filters') this.scroll.scrollEdge(Edge.Top)
      }
    } catch (error) {
      if (seq !== this.requestId) return
      if (append) {
        this.moreError = '加载更多失败，点按重试'
        return
      }
      this.error = folio.expired ? '登录已过期，仍可阅读本地缓存' : (error as Error).message
      if (!local && this.cache.length && (!this.books.length || wasFallback)) {
        this.localFallback = true
        this.page = 0
        this.updateLocal()
        this.error += '，暂时显示离线书籍'
      }
    } finally {
      if (seq === this.requestId) {
        this.loading = false
        this.loadingMore = false
        this.refreshing = false
      }
    }
  }

  private showFilters(): void {
    const seq = ++this.filterId
    this.pending = this.filters.copy()
    this.tagSearch = ''
    this.tagLimit = PAGE_SIZE
    this.pane = 'filters'
    const local = folio.offlineBooks()
    this.categories = localCategories(local)
    this.tags = localTags(local)
    if (this.offline) return
    const valid = (): boolean => seq === this.filterId && this.pane === 'filters'
    folio.request<Categories>('/api/books/categories').then((data: Categories) => {
      if (valid()) this.categories = data.items
    }).catch(() => {})
    folio.request<Tags>('/api/books/tags').then((data: Tags) => {
      if (valid()) this.tags = data.tags
    }).catch(() => {})
  }

  private downloadPercent(book: Book): number {
    return this.downloads.find((item: DownloadState) => item.bookId === book.id)?.percent ?? -1
  }

  private async cacheBook(book: Book): Promise<void> {
    if (this.downloadPercent(book) >= 0) {
      folio.cancelDownload(book.id)
      return
    }
    if (folio.isOffline(book)) {
      confirmRemoval(this.getUIContext(), '仅清理《' + book.title + '》的本机缓存，书库中的原书会保留。', () => {
        folio.remove(book).catch(() => notify(this.getUIContext(), '清理缓存失败'))
      })
      return
    }
    try {
      await folio.download(book)
      if (this.unsubscribe && !this.offline && !this.localFallback && this.selection?.id === book.id &&
        this.selection.contentSha256 !== book.contentSha256 && this.selection.updatedAt <= book.updatedAt) {
        this.replace(folio.withProgress(book))
      }
      if (this.unsubscribe) notify(this.getUIContext(), '已缓存《' + book.title + '》')
    } catch (error) {
      if (this.unsubscribe) notify(this.getUIContext(), (error as Error).message)
    }
  }

  private async togglePause(task: DownloadState): Promise<void> {
    try {
      if (task.paused) await folio.resumeDownload(task.bookId)
      else await folio.pauseDownload(task.bookId)
    } catch (error) {
      if (this.unsubscribe) notify(this.getUIContext(), (error as Error).message)
    }
  }

  private resetFilters(): void {
    this.draft = ''
    this.filters = new ShelfFilter()
    this.load()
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
    return this.cache.some((b: Book) => b.id === book.id && b.contentSha256 === book.contentSha256)
  }

  private localVersion(book: Book): Book | null {
    return this.cache.find((b: Book) => b.id === book.id) ?? null
  }

  @Builder
  private thumbnail(book: Book) {
    Stack({ alignContent: Alignment.BottomEnd }) {
      BookCover({ book: book, coverSize: this.grid ? this.tileWidth() : 62 })
      if (this.downloadPercent(book) >= 0) {
        Text(this.downloadPercent(book) + '%').fontSize(12).fontColor($r('app.color.on_accent'))
          .backgroundColor($r('app.color.accent')).padding(4).borderRadius(4)
      } else if (this.cached(book)) {
        Text('离线').fontSize(11).fontColor(Color.White).backgroundColor('#CC203630').padding(4).borderRadius(4)
      } else if (this.localVersion(book)) {
        Text('可更新').fontSize(11).fontColor($r('app.color.on_accent'))
          .backgroundColor($r('app.color.accent')).padding(4).borderRadius(4)
      }
    }
    .onClick(() => this.onRead(book))
    .gesture(LongPressGesture().onAction(() => this.select(book)))
  }

  @Builder
  private badge(label: string, warning: boolean = false) {
    Text(label).fontSize(12).fontColor(warning ? $r('app.color.danger') : $r('app.color.accent'))
      .backgroundColor(warning ? $r('app.color.canvas') : $r('app.color.soft'))
      .padding({ left: 6, right: 6, top: 3, bottom: 3 }).borderRadius(6).margin({ right: 5, bottom: 3 })
  }

  @Builder
  private tile(book: Book) {
    if (this.grid) {
      Column({ space: 5 }) {
        this.thumbnail(book)
        Text(book.title).fontWeight(FontWeight.Medium).fontSize(15).fontColor($r('app.color.ink'))
          .width('100%').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).margin({ top: 4 })
        Text(book.readingProgress ? '已读 ' + percent(book) + '%' : book.author || '佚名').fontSize(12).fontColor($r('app.color.muted'))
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
          Text(meta(book)).fontSize(13).fontColor($r('app.color.muted')).maxLines(1)
          if (book.category || book.serialStatus !== 'unknown' || book.missingChapterCount > 0) {
            Flex({ wrap: FlexWrap.Wrap }) {
              if (book.category) {
                this.badge(book.category)
              }
              if (book.serialStatus === 'ongoing' || book.serialStatus === 'completed') {
                this.badge(book.serialStatus === 'ongoing' ? '连载中' : '已完结')
              }
              if (book.missingChapterCount > 0) {
                this.badge('缺 ' + book.missingChapterCount + ' 章', true)
              }
            }.width('100%')
          }
          Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
            Text(book.readingProgress ? '第 ' + (book.readingProgress.chapterIndex + 1) + ' 章 · ' + percent(book) + '%' :
              '尚未阅读').fontSize(12).fontColor($r('app.color.accent')).margin({ right: 8 })
            Text(recentLabel(book)).fontSize(12).fontColor($r('app.color.muted'))
          }.width('100%')
          if (book.readingProgress) {
            Progress({ value: percent(book), total: 100 }).width('100%').color($r('app.color.accent'))
              .backgroundColor($r('app.color.line')).style({ strokeWidth: 2 })
          }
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
    if (this.downloads.length) {
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.downloads, (task: DownloadState) => {
            Row({ space: 8 }) {
              Text(task.title).constraintSize({ maxWidth: 116 }).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .fontSize(13).fontColor($r('app.color.ink'))
              Text(task.percent + '%').fontSize(13).fontColor($r('app.color.accent'))
              Button(task.paused ? '继续' : '暂停').fontSize(13).fontColor($r('app.color.accent'))
                .backgroundColor(Color.Transparent).height(36).padding({ left: 4, right: 4 })
                .accessibilityText((task.paused ? '继续下载' : '暂停下载') + task.title)
                .onClick(() => this.togglePause(task))
              Button('取消').fontSize(13).fontColor($r('app.color.accent')).backgroundColor(Color.Transparent)
                .height(36).padding({ left: 6, right: 8 }).accessibilityText('取消下载' + task.title)
                .onClick(() => folio.cancelDownload(task.bookId))
            }.borderRadius(12).backgroundColor($r('app.color.soft')).padding({ left: 10 })
          })
        }
      }.width('100%').height(42).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start)
    }
    if (this.filters.tag || this.filters.category || this.filters.missing || this.filters.sort !== 0 ||
      this.filters.status === 'unknown' || (this.offline && this.filters.status)) {
      Text([SORT_NAMES[this.filters.sort], this.filters.status ? STATUS_NAMES[STATUSES.indexOf(this.filters.status)] : '',
        this.filters.category === 'uncategorized' ? '未分类' : this.filters.category,
        this.filters.tag, this.filters.missing ? '有缺章' : ''].filter((v: string) => v !== '').join(' · ') + '    ×')
        .fontSize(14).fontColor($r('app.color.accent')).padding(8).width('100%').onClick(() => {
          this.filters = new ShelfFilter()
          this.load()
        })
    }
  }

  @Builder
  private tagChip(name: string, count: number) {
    Button(name ? name + '（' + count + '）' : '全部标签').fontSize(14).height(38)
      .padding({ left: 12, right: 12 }).margin({ bottom: 8, right: 8 }).constraintSize({ maxWidth: '96%' })
      .fontColor(this.pending.tag === name ? $r('app.color.on_accent') : $r('app.color.ink'))
      .backgroundColor(this.pending.tag === name ? $r('app.color.accent') : $r('app.color.card'))
      .onClick(() => { this.pending.tag = this.pending.tag === name ? '' : name })
  }

  @Builder
  private filterView() {
    Column({ space: 12 }) {
      Row() {
        Text('排序与筛选').fontSize(21).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
        Blank()
        Button('取消').fontColor($r('app.color.accent')).fontSize(14).backgroundColor(Color.Transparent)
          .onClick(() => { this.pane = '' })
      }.width('100%')
      Scroll() {
        Column({ space: 14 }) {
          Chooser({ options: SORT_NAMES, index: this.pending.sort, onPick: i => this.pending.sort = i })
          Chooser({ options: ['全部状态', '连载中', '已完结', '未标记'], index: STATUSES.indexOf(this.pending.status),
            onPick: i => this.pending.status = STATUSES[i] })
          Chooser({ options: categoryLabels(this.categories),
            index: CATEGORIES.concat(['uncategorized']).indexOf(this.pending.category) + 1,
            onPick: i => this.pending.category = CATEGORIES.concat(['uncategorized'])[i - 1] ?? '' })
          Row() {
            Text('仅显示缺章书籍').fontColor($r('app.color.ink')).layoutWeight(1)
            Toggle({ type: ToggleType.Switch, isOn: this.pending.missing }).selectedColor($r('app.color.accent'))
              .onChange(value => this.pending.missing = value)
          }.width('100%')
          Divider().color($r('app.color.line'))
          Text('标签  ·  ' + matchTags(this.tags, this.tagSearch).length +
            (this.pending.tag ? '    已选  #' + this.pending.tag : '')).fontColor($r('app.color.ink')).fontSize(15)
          Search({ value: this.tagSearch, placeholder: '搜索全部标签' }).width('100%').height(42)
            .backgroundColor($r('app.color.card')).onChange((value: string) => {
              this.tagSearch = value
              this.tagLimit = PAGE_SIZE
            })
          Flex({ wrap: FlexWrap.Wrap }) {
            this.tagChip('', 0)
            ForEach(matchTags(this.tags, this.tagSearch).slice(0, this.tagLimit), (tag: TagCount) => {
              this.tagChip(tag.name, tag.count)
            })
          }.width('100%')
          if (matchTags(this.tags, this.tagSearch).length > this.tagLimit) {
            Button('更多标签').fontSize(14).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
              .onClick(() => { this.tagLimit += PAGE_SIZE })
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
      Row({ space: 12 }) {
        Button('重置').layoutWeight(1).backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
          .onClick(() => {
            this.tagSearch = ''
            this.tagLimit = PAGE_SIZE
            this.pending = new ShelfFilter()
          })
        Button('完成').layoutWeight(1).backgroundColor($r('app.color.accent')).fontColor($r('app.color.on_accent'))
          .onClick(() => {
            this.filters = this.pending.copy()
            this.pane = ''
            this.load()
          })
      }.width('100%')
    }.width('100%').height('100%').constraintSize({ maxWidth: 580 }).padding(16)
  }

  @Builder
  private pageFooter() {
    if (this.moreError) {
      Button(this.moreError).fontSize(14).backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
        .onClick(() => this.load(this.page + 1, true))
    } else if (this.loadingMore) {
      LoadingProgress().width(30).height(30).color($r('app.color.accent'))
    } else {
      Row() {
        Button('上一页').fontSize(14).enabled(this.page > 0).backgroundColor($r('app.color.soft'))
          .fontColor($r('app.color.accent')).onClick(() => this.load(this.page - 1))
        Text((this.page + 1) + ' / ' + Math.ceil(this.total / PAGE_SIZE))
          .fontColor($r('app.color.muted')).fontSize(14)
        Button('下一页').fontSize(14).enabled((this.page + 1) * PAGE_SIZE < this.total)
          .backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
          .onClick(() => this.loadNext())
      }.width('100%').justifyContent(FlexAlign.SpaceBetween).enabled(!this.loading)
    }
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
            else this.load()
          })
      }
      if (this.loading && !this.books.length) {
        LoadingProgress().width(42).height(42).color($r('app.color.accent')).margin({ top: 40 })
      } else if (this.books.length === 0) {
        Column({ space: 10 }) {
          Text(this.filters.filtered() ? '没有匹配的书籍' : this.offline ? '尚无离线书籍' : '书架暂无书籍')
            .fontSize(20).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
          Text(this.filters.filtered() ? '试试其他关键词或清除筛选条件' : this.offline ?
            '在详情中选择「离线缓存整本」' : '搜索书源，或从设备导入 TXT')
            .fontColor($r('app.color.muted')).fontSize(14).textAlign(TextAlign.Center)
          if (this.filters.filtered()) {
            this.chip('清除筛选', -2, () => this.resetFilters())
          } else if (!this.offline) {
            this.chip('去找书', -2, this.onDiscover)
          }
          this.chip('刷新书架', -3, () => this.reload())
        }.margin({ top: 40 })
      } else {
        Refresh({ refreshing: $$this.refreshing }) {
          List({ scroller: this.scroll }) {
            if (!this.firstPage && this.filters.sort === 0 && !this.filters.filtered() && this.books[0]?.readingProgress) {
              ListItem() {
                Column() {
                  ForEach(this.books.slice(0, 1), (item: Book) => {
                    this.resumeCard(item)
                  }, (item: Book) => item.id + item.updatedAt + (item.readingProgress?.updatedAt ?? ''))
                }.width('100%').padding({ left: 6, right: 6, top: 6, bottom: 16 })
              }
            }
            ForEach(shelfRows(this.books, this.grid ? columns(this.shelfWidth()) : 1), (row: Book[]) => {
              ListItem() {
                Row() {
                  ForEach(row, (book: Book) => {
                    this.tile(book)
                  }, (item: Book) => item.id)
                }.width('100%').alignItems(VerticalAlign.Top)
              }
            }, (row: Book[]) => row.map((item: Book) =>
              item.id + item.updatedAt + (item.readingProgress?.updatedAt ?? '')).join('/'))
            if (this.total > PAGE_SIZE) {
              ListItem() {
                Column() {
                  this.pageFooter()
                }.width('100%').height(64)
              }
            }
          }.width('100%').height('100%').padding({ left: 10, right: 10, bottom: 12 }).cachedCount(2)
            .onReachEnd(() => this.loadNext())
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
            downloaded: this.downloadPercent(this.selection), cached: this.cached(this.selection),
            offlineBook: this.localVersion(this.selection),
            paused: this.downloads.some((task: DownloadState) => task.bookId === this.selection?.id && !!task.paused),
            onCache: (book: Book) => this.cacheBook(book), onRead: this.onRead, onCharacters: this.onCharacters,
            onUpdate: (book: Book | null) => {
              if (book) this.replace(book)
              else {
                this.pane = ''
                this.selection = null
                this.refreshCache()
                this.load()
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
