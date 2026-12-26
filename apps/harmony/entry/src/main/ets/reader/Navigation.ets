import { folio } from '../data/Folio'
import { Book, ChapterSummary, Match } from '../data/Models'
import { Paper, Items } from './Paper'

@Component
export struct NavigationPanel {
  @Require @Prop book: Book
  @Require @Prop paper: Paper
  @Prop @Watch('center') current: number = 0
  @Prop search: boolean = false
  @Link query: string
  @Link results: Match[]
  onChoose: (chapter: number, query: string) => void = () => {}
  chapters: () => Promise<ChapterSummary[]> = () => folio.chapters(this.book)
  private toc: Items<ChapterSummary> = new Items<ChapterSummary>()
  private scroller: ListScroller = new ListScroller()
  private revision: number = 0
  private timer: number = -1
  @State private busy: boolean = false
  @State private notice: string = ''
  @Link input: string

  aboutToAppear(): void {
    if (!this.search) this.load()
    else if (this.query && !this.results.length && this.query === this.input.trim()) this.load()
  }

  aboutToDisappear(): void {
    this.revision++
    clearTimeout(this.timer)
  }

  private center(): void {
    if (!this.search && this.toc.totalCount()) {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => { this.scroller.scrollToIndex(this.current, false, ScrollAlign.CENTER) }, 24)
    }
  }

  private async load(): Promise<void> {
    if (this.busy || (this.search && !this.input.trim())) return
    const revision = ++this.revision
    this.busy = true
    this.notice = ''
    try {
      if (this.search) {
        this.query = this.input.trim()
        this.results = []
        const results = await folio.search(this.book, this.query)
        if (revision !== this.revision) return
        this.results = results
        if (!results.length) this.notice = '本书中没有找到相关段落'
      } else {
        const rows = await this.chapters()
        if (revision !== this.revision) return
        this.toc.replace(rows)
        this.center()
      }
    } catch (error) {
      if (revision === this.revision) this.notice = (error as Error).message || '读取失败'
    } finally {
      if (revision === this.revision) this.busy = false
    }
  }

  build() {
    Column({ space: 8 }) {
      if (this.search) {
        Row({ space: 8 }) {
          TextInput({ text: this.input, placeholder: '查找书中内容' })
            .backgroundColor(this.paper.soft).fontColor(this.paper.ink).placeholderColor(this.paper.muted)
            .maxLength(100).layoutWeight(1).onChange((value: string) => { this.input = value })
            .enterKeyType(EnterKeyType.Search).onSubmit(() => this.load())
          Button('查找').backgroundColor(this.paper.accent).fontColor(this.paper.bg)
            .enabled(!this.busy && !!this.input.trim()).onClick(() => this.load())
        }.width('100%').padding({ left: 12, right: 12 })
      }
      if (this.busy) {
        LoadingProgress().width(32).color(this.paper.accent)
      } else if (this.notice) {
        Text(this.notice).fontSize(14).fontColor(this.paper.muted).padding(16)
        Button('重试').fontColor(this.paper.accent).backgroundColor(this.paper.soft).onClick(() => this.load())
      } else if (this.search) {
        List() {
          ForEach(this.results, (match: Match) => {
            ListItem() {
              Column({ space: 6 }) {
                Text(match.chapterTitle + '  ·  ' + match.matchCount + ' 处')
                  .fontSize(15).fontColor(this.paper.accent).fontWeight(FontWeight.Medium)
                Text(match.snippet).fontColor(this.paper.muted).fontSize(14).lineHeight(21)
              }.width('100%').alignItems(HorizontalAlign.Start).padding(16)
                .onClick(() => this.onChoose(match.chapterIndex, this.query))
            }
          })
        }.layoutWeight(1).width('100%')
      } else {
        List({ scroller: this.scroller }) {
          LazyForEach(this.toc, (chapter: ChapterSummary) => {
            ListItem() {
              Text(chapter.title).width('100%').fontSize(15).lineHeight(22).padding(14)
                .fontColor(this.current === chapter.index ? this.paper.accent : this.paper.ink)
                .backgroundColor(this.current === chapter.index ? this.paper.soft : Color.Transparent)
                .onClick(() => this.onChoose(chapter.index, ''))
            }
          }, (chapter: ChapterSummary) => chapter.index.toString())
        }.layoutWeight(1).width('100%')
      }
    }.height('100%').width('100%')
  }
}
