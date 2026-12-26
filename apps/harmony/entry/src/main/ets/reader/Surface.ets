import { text } from '@kit.ArkGraphics2D'
import { Anchor, Block, blocks, Page, pageFor, paginate, anchor, scrollBlocks, scrollDistance, scrollIndex, withBoundaries } from './Reading'
import { estimatedLines, facingPages, pageColumns, pageLabel, textWidth } from './Reading'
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
  @Prop @Watch('turnFromControls') turnSignal: number = 0
  onGesture: (active: boolean) => void = () => {}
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
  private animating: boolean = false
  private timer: number = -1
  private last: number = 0
  private first: number = 0
  private leaves: number = 0
  private touching: boolean = false
  private held: boolean = false
  private releaseTimer: number = -1
  private scrollTimer: number = -1
  private scrollingByButton: boolean = false
  @State private columns: number = 1
  @State private page: number = 0

  aboutToDisappear(): void {
    clearTimeout(this.timer)
    clearTimeout(this.releaseTimer)
    clearTimeout(this.scrollTimer)
    if (this.held) this.onGesture(false)
  }

  // Keep translations out of the live layout until a finger, kinetic scroll,
  // or page animation has settled. The timeout also covers cancelled drags.
  private hold(): void {
    clearTimeout(this.releaseTimer)
    if (!this.held) {
      this.held = true
      this.onGesture(true)
    }
  }

  private releaseSoon(delay: number): void {
    clearTimeout(this.releaseTimer)
    if (!this.held || this.touching || this.animating) return
    this.releaseTimer = setTimeout(() => {
      this.held = false
      this.userTurn = false
      this.onGesture(false)
    }, delay)
  }

  // Native frames can take longer than the requested Swiper duration.
  // A drag timeout must never discard a chapter turn while it is animating.
  private startAnimation(): void {
    if (!this.userTurn || this.restoring) return
    this.animating = true
    this.hold()
  }

  private finishAnimation(index: number): void {
    this.animating = false
    if (this.userTurn && index !== this.page) this.didPage(index, false)
    this.userTurn = false
    this.releaseSoon(32)
  }

  private touch(event: TouchEvent): void {
    if (event.type === TouchType.Down) {
      this.touching = true
      this.hold()
    } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.touching = false
      this.releaseSoon(this.style.paged ? 320 : 140)
    }
  }

  private measure(value: string): number[] {
    const measured = this.metrics.get(value)
    if (measured) return measured
    const width = Math.max(1, textWidth(this.widthVp, this.columns) - 2)
    let starts: number[] = []
    try {
      const context = this.getUIContext()
      const font: text.TextStyle = { fontSize: context.vp2px(this.style.font) }
      const builder = new text.ParagraphBuilder({ textStyle: font }, text.FontCollection.getGlobalInstance())
      builder.pushStyle(font)
      builder.addText(value)
      const paragraph = builder.build()
      paragraph.layoutSync(context.vp2px(width))
      starts = paragraph.getLineMetrics().map((line: text.LineMetrics) => line.startIndex)
    } catch (_) {}
    if (!starts.length) starts = estimatedLines(value, width, this.style.font)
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
    if (this.animating) {
      this.animating = false
      this.releaseSoon(32)
    }
    this.scrollingByButton = false
    clearTimeout(this.scrollTimer)
    clearTimeout(this.timer)
    const article = this.article
    if (this.cursor.parallel && (article.mode !== 'bilingual' || !article.lines[this.cursor.paragraph])) {
      this.cursor = anchor(this.cursor.paragraph, this.cursor.offset)
    }
    const point = this.cursor
    const items = blocks(article.rows, article.lines, article.mode)
    this.columns = this.style.paged ? pageColumns(this.widthVp, this.style.font) : 1
    const key = article.chapter + ':' + this.style.font + ':' + textWidth(this.widthVp, this.columns)
    if (this.measureKey !== key) {
      this.metrics.clear()
      this.measureKey = key
    }
    if (this.style.paged) {
      const leaves = paginate(items, article.rows, this.heightVp - 4, this.lineHeight(),
        this.style.gap, (value: string) => this.measure(value))
      this.leaves = leaves.length
      const pages = facingPages(leaves, this.columns)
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
    const end = current.right ?? current.blocks
    this.move(first, end[end.length - 1].at.paragraph,
      pageLabel(index - offset, this.columns, this.leaves), !restored, current.blocks[0].at.paragraph)
  }

  private turnPage(delta: number): void {
    if (this.restoring || this.userTurn) return
    const target = this.pages.getData(this.page + delta)
    if (!target) return
    if (target.turn) {
      this.onTurn(delta, delta < 0)
      return
    }
    this.hold()
    this.releaseSoon(320)
    this.userTurn = true
    if (delta < 0) this.swiper.showPrevious()
    else this.swiper.showNext()
  }

  private turnFromControls(): void {
    if (!this.turnSignal || this.restoring || !this.heightVp) return
    const delta = this.turnSignal < 0 ? -1 : 1
    if (this.style.paged) {
      this.turnPage(delta)
      return
    }
    if (delta < 0 && this.list.currentOffset().yOffset <= 0) {
      if (this.previous) this.onTurn(-1, true)
      return
    }
    if (delta > 0 && this.list.isAtEnd()) {
      if (this.next) this.onTurn(1, false)
      return
    }
    this.hold()
    this.scrollingByButton = true
    this.list.scrollBy(0, delta * Math.max(this.lineHeight(), this.heightVp - this.lineHeight()))
    clearTimeout(this.scrollTimer)
    this.scrollTimer = setTimeout(() => {
      this.userScroll = true
      this.didScroll()
      this.userScroll = false
      this.scrollingByButton = false
      this.releaseSoon(24)
    }, 48)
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
  private leaf(items: Block[]) {
    Scroll() {
      Column({ space: this.style.gap }) {
        ForEach(items, (item: Block) => {
          this.passage(item)
        })
      }.width('100%')
    }
    .width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.None)
  }

  @Builder
  private pageView(page: Page) {
    Row({ space: 16 }) {
      Column() {
        this.leaf(page.blocks)
      }.layoutWeight(1).height('100%')
      if (this.columns === 2) {
        Divider().vertical(true).strokeWidth(1).height('100%').color(this.paper.line)
        Column() {
          if (page.right) {
            this.leaf(page.right)
          } else {
            Text('本章读完').fontSize(15).fontColor(this.paper.muted)
          }
        }.layoutWeight(1).height('100%').justifyContent(FlexAlign.Center)
      }
    }.width('100%').height('100%')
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
        .onGestureSwipe(() => {
          if (!this.restoring) {
            this.userTurn = true
            this.hold()
            this.releaseSoon(320)
          }
        })
        .onAnimationStart(() => this.startAnimation())
        .onAnimationEnd((index: number) => this.finishAnimation(index))
        .onChange((index: number) => this.didPage(index, false))
        .onClick((event: ClickEvent) => {
          if (event.x < this.widthVp * 0.3 || event.x > this.widthVp * 0.7) {
            this.turnPage(event.x < this.widthVp * 0.3 ? -1 : 1)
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
          if (this.userScroll) {
            this.hold()
            this.releaseSoon(140)
          }
        })
        .onScrollIndex((first: number, last: number) => {
          this.first = Math.min(first, this.paragraphs.totalCount() - 1)
          this.last = Math.min(last, this.paragraphs.totalCount() - 1)
          this.didScroll()
        })
        .onScrollStop(() => {
          this.didScroll()
          this.userScroll = false
          if (!this.scrollingByButton) this.releaseSoon(40)
        })
        .onClick(() => this.onFocusMode())
      }
    }
    .width('100%').height('100%')
    .onTouch((event: TouchEvent) => this.touch(event))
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
