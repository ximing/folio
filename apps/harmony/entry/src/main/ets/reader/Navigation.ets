import { Cancellation, folio } from '../data/Folio'
import { Book, ChapterSummary, Match, SearchResponse } from '../data/Models'
import { Paper, Items } from './Paper'
import { filterChapters, MarkedRun, snippetRuns } from './Search'

// Owned by Reader so drafts, sort order and results survive a switch between
// the compact overlay and the expanded side pane.
export class Finder {
  filter: string = ''
  descending: boolean = false
  draft: string = ''
  query: string = ''
  result: SearchResponse | null = null
  failure: string = ''
  offline: boolean = false
}

@Component
export struct NavigationPanel {
  @Require @Prop book: Book
  @Require @Prop paper: Paper
  @Prop @Watch('center') current: number = 0
  @Prop search: boolean = false
  @Link finder: Finder
  onChoose: (chapter: number, query: string) => void = () => {}
  chapters: () => Promise<ChapterSummary[]> = () => folio.chapters(this.book)
  private toc: Items<ChapterSummary> = new Items<ChapterSummary>()
  private rows: ChapterSummary[] = []
  private scroller: ListScroller = new ListScroller()
  private signal: Cancellation = new Cancellation()
  private timer: number = -1
  @State private busy: boolean = false
  @State private notice: string = ''
  @State private count: number = 0

  aboutToAppear(): void {
    if (!this.search) this.loadDirectory()
    else if (this.finder.query && !this.finder.result && !this.finder.failure) {
      this.find(this.finder.query)
    }
  }

  aboutToDisappear(): void {
    this.signal.cancel()
    clearTimeout(this.timer)
  }

  private center(): void {
    if (this.search || !this.count) return
    let index = 0
    while (index < this.count && this.toc.getData(index).index !== this.current) index++
    this.scroll(index === this.count ? 0 : index, index === this.count ? ScrollAlign.START : ScrollAlign.CENTER)
  }

  private scroll(index: number, align: ScrollAlign): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (this.count && !this.busy && !this.signal.cancelled) this.scroller.scrollToIndex(index, false, align)
    }, 24)
  }

  private filterRows(center: boolean): void {
    const filtered = filterChapters(this.rows, this.finder.filter, this.finder.descending)
    this.toc.replace(filtered)
    this.count = filtered.length
    if (center) this.center()
    else this.scroll(0, ScrollAlign.START)
  }

  private async loadDirectory(): Promise<void> {
    this.busy = true
    this.notice = ''
    try {
      const items = await this.chapters()
      if (this.signal.cancelled) return
      this.rows = items
      this.filterRows(true)
    } catch (error) {
      if (!this.signal.cancelled) this.notice = (error as Error).message || '无法加载目录'
    } finally {
      if (!this.signal.cancelled) this.busy = false
    }
  }

  private async find(value: string): Promise<void> {
    const query = value.trim()
    if (!query) return
    this.signal.cancel()
    const signal = new Cancellation()
    this.signal = signal
    this.busy = true
    this.finder.query = query
    this.finder.result = null
    this.finder.failure = ''
    this.finder.offline = folio.isOffline(this.book)
    try {
      const result = await folio.search(this.book, query, signal)
      if (!signal.cancelled) this.finder.result = result
    } catch (error) {
      if (!signal.cancelled) this.finder.failure = (error as Error).message || '搜索失败'
    } finally {
      if (!signal.cancelled) this.busy = false
    }
  }

  private clearQuery(): void {
    this.signal.cancel()
    this.finder.draft = ''
    this.finder.query = ''
    this.finder.result = null
    this.finder.failure = ''
    this.busy = false
  }

  @Builder
  private directory() {
    TextInput({ text: this.finder.filter, placeholder: '筛选章节标题' })
      .backgroundColor(this.paper.soft).fontColor(this.paper.ink).placeholderColor(this.paper.muted)
      .onChange((value: string) => {
        this.finder.filter = value
        this.filterRows(false)
      })
    Row({ space: 6 }) {
      Text(this.count + ' 章').fontSize(13).fontColor(this.paper.muted).layoutWeight(1)
      Button(this.finder.descending ? '倒序' : '正序').fontSize(14)
        .fontColor(this.paper.accent).backgroundColor(this.paper.soft)
        .onClick(() => {
          this.finder.descending = !this.finder.descending
          this.filterRows(false)
        })
      Button('回到本章').fontSize(14).fontColor(this.paper.bg).backgroundColor(this.paper.accent)
        .onClick(() => {
          this.finder.filter = ''
          this.filterRows(true)
        })
    }.width('100%')
    if (this.busy) {
      LoadingProgress().width(32).color(this.paper.accent)
    } else if (this.notice) {
      Text(this.notice).fontSize(14).fontColor(this.paper.muted).padding(16)
      Button('重试').fontColor(this.paper.accent).backgroundColor(this.paper.soft).onClick(() => this.loadDirectory())
    } else if (this.count === 0) {
      Text('没有匹配的章节').fontSize(14).fontColor(this.paper.muted).padding(16)
    } else {
      List({ scroller: this.scroller }) {
        LazyForEach(this.toc, (chapter: ChapterSummary) => {
          ListItem() {
            Text(chapter.title).width('100%').fontSize(15).lineHeight(22).padding(12)
              .fontColor(this.current === chapter.index ? this.paper.accent : this.paper.ink)
              .backgroundColor(this.current === chapter.index ? this.paper.soft : Color.Transparent)
              .borderRadius(10).onClick(() => this.onChoose(chapter.index, ''))
          }
        }, (chapter: ChapterSummary) => chapter.index.toString())
      }.layoutWeight(1).width('100%')
    }
  }

  @Builder
  private searchBook() {
    Row({ space: 6 }) {
      TextInput({ text: this.finder.draft, placeholder: '查找书中内容' })
        .backgroundColor(this.paper.soft).fontColor(this.paper.ink).placeholderColor(this.paper.muted)
        .maxLength(100).layoutWeight(1).onChange((value: string) => {
          this.finder.draft = value
          if (!value) this.clearQuery()
        })
        .enterKeyType(EnterKeyType.Search).onSubmit(() => this.find(this.finder.draft))
      Button('查找').backgroundColor(this.paper.accent).fontColor(this.paper.bg)
        .enabled(!!this.finder.draft.trim()).onClick(() => this.find(this.finder.draft))
    }.width('100%')
    if (this.busy) {
      LoadingProgress().width(32).color(this.paper.accent)
      Text('正在检索全书…').fontColor(this.paper.muted).fontSize(14)
    } else if (this.finder.failure) {
      Text(this.finder.failure).fontSize(14).fontColor(this.paper.muted).padding(16)
      Button('重试').fontColor(this.paper.accent).backgroundColor(this.paper.soft)
        .onClick(() => this.find(this.finder.query))
    } else if (this.finder.result) {
      Text((this.finder.offline ? '离线 · ' : '') + '共 ' + this.finder.result.totalMatches + ' 处' +
        (this.finder.result.truncated ? '，仅展示前 ' + this.finder.result.matches.length + ' 章' :
          ' · ' + this.finder.result.matches.length + ' 章'))
        .width('100%').fontSize(14).lineHeight(21).fontColor(this.paper.muted)
      if (!this.finder.result.matches.length) {
        Text('本书中没有找到相关段落').fontSize(14).fontColor(this.paper.muted).padding(16)
      } else {
        List() {
          ForEach(this.finder.result.matches, (match: Match) => {
            ListItem() {
              Column({ space: 6 }) {
                Text(match.chapterTitle + '  ·  ' + match.matchCount + ' 处')
                  .fontSize(15).fontColor(this.paper.accent).fontWeight(FontWeight.Medium)
                Text() {
                  ForEach(snippetRuns(match.snippet, this.finder.query), (part: MarkedRun) => {
                    Span(part.text).textBackgroundStyle({ color: part.hit >= 0 ? this.paper.accent : Color.Transparent })
                      .fontColor(part.hit >= 0 ? this.paper.bg : this.paper.muted)
                  })
                }.fontSize(14).lineHeight(21)
              }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
                .backgroundColor(this.current === match.chapterIndex ? this.paper.soft : Color.Transparent)
                .borderRadius(10).onClick(() => this.onChoose(match.chapterIndex, this.finder.query))
            }
          }, (match: Match) => this.finder.query + ':' + match.chapterIndex)
        }.layoutWeight(1).width('100%')
      }
    } else {
      Text('检索全书原文。选择结果可定位到对应段落，已缓存的书支持离线查找。')
        .fontColor(this.paper.muted).fontSize(14).lineHeight(22)
    }
  }

  build() {
    Column({ space: 10 }) {
      if (this.search) {
        this.searchBook()
      } else {
        this.directory()
      }
    }.height('100%').width('100%').padding({ left: 12, right: 12 })
  }
}
