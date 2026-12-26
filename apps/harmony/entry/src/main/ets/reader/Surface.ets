import { text } from '@kit.ArkGraphics2D'
import { Anchor, Block, blocks, Page, pageFor, paginate, anchor, scrollBlocks, scrollDistance, scrollIndex, withBoundaries } from './Reading'
import { Hit, markedRuns, MarkedRun } from './Search'
import { Items, Paper, Typesetting } from './Paper'

export class Article {
  chapter: number = 0
  rows: string[] = []
  lines: (string | null)[] = []
  mode: string = 'original'
  point: Anchor = anchor(0)
  sourceHeading: string = ''
  hits: Hit[] = []
  selected: number = -1
}

@Component
export struct Surface {
  @Require @Prop @Watch('articleChanged') article: Article
  @Require @Prop @Watch('reflow') style: Typesetting
  @Require @Prop paper: Paper
  @Prop previous: boolean = false
  @Prop next: boolean = false
  onTurn: (delta: number, atEnd: boolean) => void = () => {}
  onMove: (point: Anchor, last: number, page: string, user: boolean, first: number) => void = () => {}
  onTools: (paragraph: number, word: string) => void = () => {}
  onFocusMode: () => void = () => {}

  private list: ListScroller = new ListScroller()
  private swiper: SwiperController = new SwiperController()
  private paragraphs: Items<Block> = new Items<Block>()
  private pages: Items<Page> = new Items<Page>()
  private widthVp: number = 0
  private heightVp: number = 0
  private generation: number = 0
  private measureKey: string = ''
  private metrics: Map<string, number[]> = new Map()
  private restoring: boolean = false
  private userScroll: boolean = false
  private userTurn: boolean = false
  private timer: number = -1
  private last: number = 0
  private first: number = 0
  @State private page: number = 0

  aboutToDisappear(): void {
    clearTimeout(this.timer)
  }

  private measure(value: string): number[] {
    const measured = this.metrics.get(value)
    if (measured) return measured
    const context = this.getUIContext()
    const font: text.TextStyle = { fontSize: context.vp2px(this.style.font) }
    const builder = new text.ParagraphBuilder({ textStyle: font }, text.FontCollection.getGlobalInstance())
    builder.pushStyle(font)
    builder.addText(value)
    const paragraph = builder.build()
    paragraph.layoutSync(context.vp2px(Math.max(1, this.widthVp - 2)))
    const starts = paragraph.getLineMetrics().map((line: text.LineMetrics) => line.startIndex)
    this.metrics.set(value, starts)
    return starts
  }

  private lineHeight(): number {
    return Math.round(this.style.font * this.style.leading)
  }

  private cursor: Anchor = anchor(0)

  aboutToAppear(): void {
    this.cursor = this.article.point
  }

  private articleChanged(): void {
    this.cursor = this.article.point
    this.reflow()
  }

  private move(point: Anchor, last: number, page: string, user: boolean, first: number): void {
    this.cursor = point
    this.onMove(point, last, page, user, first)
  }

  private reflow(): void {
    if (!this.widthVp || !this.heightVp) return
    this.generation++
    this.restoring = true
    this.userScroll = false
    this.userTurn = false
    clearTimeout(this.timer)
    const article = this.article
    if (this.cursor.parallel && (article.mode !== 'bilingual' || !article.lines[this.cursor.paragraph])) {
      this.cursor = anchor(this.cursor.paragraph, this.cursor.offset)
    }
    const point = this.cursor
    const items = blocks(article.rows, article.lines, article.mode)
    const key = article.chapter + ':' + this.style.font + ':' + this.widthVp
    if (this.measureKey !== key) {
      this.metrics.clear()
      this.measureKey = key
    }
    if (this.style.paged) {
      const pages = paginate(items, article.rows, this.heightVp - 4, this.lineHeight(),
        this.style.gap, (value: string) => this.measure(value))
      this.page = pageFor(pages, point) + (this.previous ? 1 : 0)
      this.pages.replace(withBoundaries(pages, this.previous, this.next))
      this.timer = setTimeout(() => {
        this.swiper.changeIndex(this.page, false)
        this.restoring = false
        this.didPage(this.page, true)
      }, 24)
    } else {
      const chunks = scrollBlocks(items, article.rows)
      const index = scrollIndex(chunks, point)
      const item = chunks[index]
      if (!item) {
        this.restoring = false
        return
      }
      this.first = index
      this.last = index
      this.paragraphs.replace(chunks)
      // First resolve the list item, then use its actual rendered height. This
      // keeps long paragraphs at their source offset when window width changes.
      this.timer = setTimeout(() => {
        this.list.scrollToIndex(index, false, ScrollAlign.START)
        this.timer = setTimeout(() => {
          const rect = this.rect(index)
          if (point.offset > item.at.offset && rect && rect.height > 0) {
            const distance = scrollDistance(item, article.rows[point.paragraph].length, point,
              this.measure(item.text), this.lineHeight(), this.heightVp)
            this.list.scrollBy(0, rect.y + distance)
          }
          this.restoring = false
          this.move(point, this.paragraphs.getData(this.last)?.at.paragraph ?? point.paragraph,
            '', false, this.paragraphs.getData(this.first)?.at.paragraph ?? point.paragraph)
        }, 24)
      }, 20)
    }
  }

  private didPage(index: number, restored: boolean): void {
    const current = this.pages.getData(index)
    if (this.restoring || (!restored && !this.userTurn) || !current) return
    this.userTurn = false
    if (current.turn) {
      if (!restored) this.onTurn(current.turn, current.turn < 0)
      return
    }
    this.page = index
    const first = restored ? this.cursor : current.blocks[0].at
    const offset = this.previous ? 1 : 0
    const count = this.pages.totalCount() - offset - (this.next ? 1 : 0)
    this.move(first, current.blocks[current.blocks.length - 1].at.paragraph,
      (index + 1 - offset) + ' / ' + count, !restored, current.blocks[0].at.paragraph)
  }

  private rect(index: number): RectResult | null {
    try {
      return this.list.getItemRect(index)
    } catch (_) {
      // The list may be detached during the transition to horizontal mode.
      return null
    }
  }

  private didScroll(): void {
    const item = this.paragraphs.getData(this.first)
    if (!this.userScroll || !item || this.restoring || this.style.paged) return
    const frame = this.rect(this.first)
    if (!frame || !frame.height) return
    const ratio = Math.min(1, Math.max(0, -frame.y / frame.height))
    const length = this.article.rows[item.at.paragraph]?.length ?? 1
    const span = (item.end ?? length) - item.at.offset
    const offset = Math.min(length - 1, item.at.offset + Math.floor(ratio * span))
    this.move(anchor(item.at.paragraph, offset, item.at.parallel),
      this.paragraphs.getData(this.last)?.at.paragraph ?? item.at.paragraph, '', true, item.at.paragraph)
  }

  private runs(item: Block): MarkedRun[] {
    const marks: Hit[] = !item.at.parallel && this.article.mode !== 'translated' ? this.article.hits : []
    return markedRuns(item.text, item.at.paragraph, item.at.offset, marks)
  }

  private markColor(index: number): ResourceColor {
    if (index < 0) return Color.Transparent
    return index === this.article.selected ? this.paper.accent : this.paper.highlight
  }

  @Builder
  private passage(item: Block) {
    Text() {
      ForEach(this.runs(item), (run: MarkedRun) => {
        if (run.word) {
          Span(run.text).onClick(() => this.onTools(item.at.paragraph, run.word))
            .fontColor(run.hit >= 0 && run.hit === this.article.selected ? this.paper.bg :
              item.at.parallel ? this.paper.accent : this.paper.ink)
            .textBackgroundStyle({ color: this.markColor(run.hit) })
        } else {
          Span(run.text)
            .fontColor(run.hit >= 0 && run.hit === this.article.selected ? this.paper.bg :
              item.at.parallel ? this.paper.accent : this.paper.ink)
            .textBackgroundStyle({ color: this.markColor(run.hit) })
        }
      })
    }
    .width('100%')
    .fontSize(this.style.font + 'vp')
    .lineHeight(this.lineHeight() + 'vp')
    .parallelGesture(LongPressGesture().onAction(() => this.onTools(item.at.paragraph, '')))
  }

  @Builder
  private pageView(page: Page) {
    Scroll() {
      Column({ space: this.style.gap }) {
        ForEach(page.blocks, (item: Block) => {
          this.passage(item)
        })
      }.width('100%')
    }
    .width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.None)
  }

  @Builder
  private turnButton(delta: number) {
    Button(delta < 0 ? '上一章' : '下一章').layoutWeight(1).height(42)
      .backgroundColor(this.paper.soft).fontColor(this.paper.accent).fontSize(15)
      .onClick(() => this.onTurn(delta, false))
  }

  build() {
    Column() {
      if (this.style.paged) {
        Swiper(this.swiper) {
          LazyForEach(this.pages, (page: Page) => {
            if (page.turn) {
              Text(page.turn < 0 ? '上一章' : '下一章')
                .textAlign(TextAlign.Center).width('100%').height('100%').fontColor(this.paper.muted)
            } else {
              this.pageView(page)
            }
          }, (_item: Page, index: number) => this.generation + ':' + index)
        }
        .index(this.page).loop(false).indicator(false).cachedCount(1).duration(220)
        .width('100%').height('100%')
        .onGestureSwipe(() => { this.userTurn = !this.restoring })
        .onChange((index: number) => this.didPage(index, false))
        .onClick((event: ClickEvent) => {
          if (event.x < this.widthVp * 0.3 || event.x > this.widthVp * 0.7) {
            if (this.restoring) return
            const delta = event.x < this.widthVp * 0.3 ? -1 : 1
            const target = this.pages.getData(this.page + delta)
            if (!target) return
            if (target.turn) {
              this.onTurn(delta, delta < 0)
              return
            }
            this.userTurn = true
            if (delta < 0) this.swiper.showPrevious()
            else this.swiper.showNext()
          } else this.onFocusMode()
        })
      } else {
        List({ scroller: this.list }) {
          LazyForEach(this.paragraphs, (item: Block) => {
            ListItem() {
              this.passage(item)
            }.padding({ bottom: item.end !== undefined && item.end < (this.article.rows[item.at.paragraph]?.length ?? 0) ? 0 : this.style.gap })
          }, (_item: Block, index: number) => this.generation + ':' + index)
          if (this.previous || this.next) {
            ListItem() {
              Row({ space: 12 }) {
                if (this.previous) {
                  this.turnButton(-1)
                }
                if (this.next) {
                  this.turnButton(1)
                }
              }.width('100%').padding({ top: 12, bottom: 12 })
            }
          }
        }
        .width('100%').height('100%')
        // On fold, ArkUI can briefly report index 0 *before* onAreaChange.
        // Only user scrolls may publish a new position. Scroller callbacks
        // during restoration must never become the next saved anchor.
        .onWillScroll((_offset: number, _state: ScrollState, source: ScrollSource) => {
          this.userScroll = !this.restoring && (source === ScrollSource.DRAG || source === ScrollSource.FLING ||
            source === ScrollSource.OTHER_USER_INPUT || source === ScrollSource.SCROLL_BAR ||
            source === ScrollSource.SCROLL_BAR_FLING)
        })
        .onScrollIndex((first: number, last: number) => {
          this.first = Math.min(first, this.paragraphs.totalCount() - 1)
          this.last = Math.min(last, this.paragraphs.totalCount() - 1)
          this.didScroll()
        })
        .onScrollStop(() => {
          this.didScroll()
          this.userScroll = false
        })
        .onClick(() => this.onFocusMode())
      }
    }
    .width('100%').height('100%')
    .onAreaChange((_before: Area, after: Area) => {
      const w = Math.floor(Number(after.width))
      const h = Math.floor(Number(after.height))
      if (w > 0 && h > 0 && (this.widthVp !== w || this.heightVp !== h)) {
        this.widthVp = w
        this.heightVp = h
        this.reflow()
      }
    })
  }
}
