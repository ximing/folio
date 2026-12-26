import { i18n } from '@kit.LocalizationKit'
import { ApiError, folio } from '../data/Folio'
import { flushSessions, pendingSeconds } from '../reader/Activity'
import { FeatureBar } from './FeatureUI'
import { Day, DayCell, Month, MonthTotal, ReadingBook, Summary, Year, duration, monthGrid } from './Calendar'

@Component
export struct Statistics {
  onRead: (bookId: string) => void = () => {}
  onClose: () => void = () => {}
  @State private summary: Summary | null = null
  @State private year: number = 0
  @State private month: number = 0
  @State private annual: boolean = false
  @State private date: string = ''
  @State private calendar: DayCell[] = []
  @State private day: Day | null = null
  @State private report: Year | null = null
  @State private peak: number = 1
  @State private error: string = ''
  @State private busy: boolean = false
  @State private pending: number = 0
  @State private stale: boolean = false
  @State private wide: boolean = false
  private query: string = ''
  private revision: number = 0

  aboutToAppear(): void {
    this.query = '?timeZone=' + encodeURIComponent(i18n.getTimeZone().getID() || 'UTC')
    this.load()
  }

  aboutToDisappear(): void {
    this.revision++
  }

  // The account-specific store and the complete query (including time zone)
  // keep a cached calendar from being reused for another reader or time zone.
  private async panel<T>(path: string, rev: number): Promise<T> {
    const owner = folio.user
    const key = 'stats:' + path
    try {
      const value = await folio.request<T>(path)
      if (rev === this.revision && owner === folio.user) {
        try {
          folio.write(key, JSON.stringify(value))
        } catch {
          // The network result is still usable if there is no space for a copy.
        }
      }
      return value
    } catch (e) {
      const status = (e as ApiError).status
      if (rev === this.revision && owner === folio.user && (status === 0 || status >= 500)) {
        const cached = JSON.parse(folio.read(key, 'null')) as T | null
        if (cached !== null) {
          this.stale = true
          return cached
        }
      }
      throw e as Error
    }
  }

  private async load(dayOnly: boolean = false, refresh: boolean = false): Promise<void> {
    const rev = ++this.revision
    this.error = ''
    this.busy = true
    try {
      if (!this.summary || refresh) {
        this.pending = pendingSeconds()
        await flushSessions()
        if (rev !== this.revision) return
        this.pending = pendingSeconds()
        this.stale = false
        const summary = await this.panel<Summary>('/api/reading/summary' + this.query, rev)
        if (rev !== this.revision) return
        if (!this.summary) {
          this.year = summary.year
          this.month = summary.month
          this.date = summary.today
        }
        this.summary = summary
      }
      if (this.annual) {
        const result = await this.panel<Year>('/api/reading/years/' + this.year + this.query, rev)
        if (rev !== this.revision) return
        this.report = result
        this.peak = Math.max(1, ...result.months.map((item: MonthTotal) => item.activeSeconds))
      } else {
        if (!dayOnly) {
          const month = await this.panel<Month>('/api/reading/calendar' + this.query +
            '&year=' + this.year + '&month=' + this.month, rev)
          if (rev !== this.revision) return
          this.calendar = monthGrid(month)
          if (!this.date) {
            const last = month.days.map((day) => day.date).sort().pop()
            this.date = last || this.calendar.find((cell: DayCell) => cell.day === 1)?.date || ''
          }
        }
        const detail = await this.panel<Day>('/api/reading/days/' + this.date + this.query, rev)
        if (rev === this.revision) this.day = detail
      }
    } catch (e) {
      if (rev === this.revision) this.error = (e as Error).message
    } finally {
      if (rev === this.revision) this.busy = false
    }
  }

  private change(delta: number, annual: boolean, month: number = this.month): void {
    this.annual = annual
    const date = new Date(this.year + (annual ? delta : 0), month - 1 + (annual ? 0 : delta), 1)
    this.year = date.getFullYear()
    this.month = date.getMonth() + 1
    this.calendar = []
    this.report = null
    this.day = null
    this.date = this.year === this.summary?.year && this.month === this.summary?.month ? this.summary.today : ''
    this.load()
  }

  private canMove(delta: number): boolean {
    const key = this.annual ? this.year : this.year * 12 + this.month
    const max = this.annual ? (this.summary?.year ?? 0) : (this.summary?.year ?? 0) * 12 + (this.summary?.month ?? 0)
    return key + delta >= (this.annual ? 2000 : 2000 * 12 + 1) && key + delta <= max
  }

  @Builder
  private metric(title: string, period: number) {
    Column({ space: 6 }) {
      Text(title).fontColor($r('app.color.muted')).fontSize(13)
      Text(duration(period === 0 ? (this.summary?.todayActiveSeconds ?? 0) :
        period === 1 ? (this.summary?.monthActiveSeconds ?? 0) : (this.summary?.yearActiveSeconds ?? 0)))
        .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
  }

  @Builder
  private totals() {
    Column({ space: 14 }) {
      Row() {
        Text('累计阅读').fontSize(14).fontColor($r('app.color.muted'))
        Blank()
        Button('刷新').fontSize(14).height(34).fontColor($r('app.color.accent'))
          .backgroundColor($r('app.color.card')).enabled(!this.busy).onClick(() => this.load(false, true))
      }.width('100%')
      if (this.stale) {
        Text('部分统计来自上次同步，重新联网后请刷新').fontSize(13).fontColor($r('app.color.muted'))
      }
      Text(duration(this.summary?.totalActiveSeconds ?? 0)).fontSize(30).fontWeight(FontWeight.Bold).fontColor($r('app.color.accent'))
      Text('已读 ' + this.summary?.bookCount + ' 本书  ·  共 ' + this.summary?.readingDays + ' 天')
        .fontSize(14).fontColor($r('app.color.muted'))
      Divider().color($r('app.color.line'))
      Row({ space: 10 }) {
        this.metric('今天', 0)
        this.metric('本月', 1)
        this.metric('今年', 2)
      }.width('100%')
    }.alignItems(HorizontalAlign.Start).padding(18).width('100%').borderRadius(18).backgroundColor($r('app.color.soft'))
  }

  @Builder
  private period() {
    Row({ space: 8 }) {
      Button('‹').width(38).height(38).fontSize(22).fontColor($r('app.color.accent'))
        .backgroundColor($r('app.color.card')).enabled(this.canMove(-1)).accessibilityText('上一期')
        .onClick(() => this.change(-1, this.annual))
      Text(this.year + ' 年' + (this.annual ? '' : ' ' + this.month + ' 月')).fontSize(17)
        .fontWeight(FontWeight.Bold).fontColor($r('app.color.ink')).layoutWeight(1).textAlign(TextAlign.Center)
      Button('›').width(38).height(38).fontSize(22).fontColor($r('app.color.accent'))
        .backgroundColor($r('app.color.card')).enabled(this.canMove(1)).accessibilityText('下一期')
        .onClick(() => this.change(1, this.annual))
      Button(this.annual ? '月历' : '年度').fontSize(14).fontColor($r('app.color.accent'))
        .backgroundColor($r('app.color.soft')).onClick(() => this.change(0, !this.annual,
          this.year === this.summary?.year ? Math.min(this.month, this.summary.month) : this.month))
    }.width('100%')
  }

  @Builder
  private monthly() {
    GridRow({ columns: 7, gutter: 3 }) {
      ForEach(['日', '一', '二', '三', '四', '五', '六'], (label: string) => {
        GridCol() {
          Text(label).width('100%').height(32).textAlign(TextAlign.Center).fontSize(13).fontColor($r('app.color.muted'))
        }
      })
      ForEach(this.calendar, (cell: DayCell) => {
        GridCol() {
          if (cell.day > 0) {
            Button(String(cell.day)).width('100%').height(39).padding(0).fontSize(14).borderRadius(11)
              .fontColor(this.date === cell.date ? $r('app.color.on_accent') : $r('app.color.ink'))
              .backgroundColor(this.date === cell.date ? $r('app.color.accent') :
                cell.activeSeconds ? $r('app.color.soft') : Color.Transparent)
              .accessibilityText(cell.date + ' ' + duration(cell.activeSeconds))
              .enabled(cell.date <= (this.summary?.today ?? ''))
              .onClick(() => {
                this.date = cell.date
                this.day = null
                this.load(true)
              })
          }
        }
      })
    }.backgroundColor($r('app.color.card')).padding(10).borderRadius(16)
  }

  @Builder
  private yearly(report: Year) {
    Column({ space: 8 }) {
      Text(duration(report.totalActiveSeconds) + '  ·  ' + report.readingDays + ' 天  ·  ' + report.bookCount + ' 本')
        .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.accent'))
      ForEach(report.months, (item: MonthTotal) => {
        Row({ space: 8 }) {
          Text(item.month + ' 月').width(42).fontSize(14).fontColor($r('app.color.ink'))
          Progress({ value: item.activeSeconds, total: this.peak, type: ProgressType.Linear }).layoutWeight(1)
            .color($r('app.color.accent')).backgroundColor($r('app.color.soft'))
          Text(duration(item.activeSeconds)).fontSize(13).fontColor($r('app.color.muted'))
        }.width('100%').constraintSize({ minHeight: 34 })
          .enabled(this.year !== this.summary?.year || item.month <= (this.summary?.month ?? 0))
          .onClick(() => this.change(0, false, item.month))
      })
    }.alignItems(HorizontalAlign.Start).width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.card'))
  }

  @Builder
  private books(title: string, items: ReadingBook[]) {
    Column({ space: 14 }) {
      Text(title).fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
      if (items.length === 0) {
        Text('暂无阅读记录').fontSize(14).fontColor($r('app.color.muted'))
      }
      ForEach(items, (book: ReadingBook, index: number) => {
        Row({ space: 10 }) {
          if (this.annual) {
            Text(String(index + 1)).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.accent'))
              .constraintSize({ minWidth: 28 }).height(28).padding({ left: 4, right: 4 })
              .backgroundColor($r('app.color.soft')).borderRadius(9).textAlign(TextAlign.Center)
          }
          Column({ space: 5 }) {
            Text(book.title).fontSize(16).fontColor($r('app.color.ink')).maxLines(2)
            Text((book.author || '佚名') + '  ·  ' + (book.readingDays ? book.readingDays + ' 天' : book.sessions + ' 次'))
              .fontSize(13).fontColor($r('app.color.muted'))
            if (book.lastReadOn) {
              Text('最近阅读  ' + book.lastReadOn).fontSize(13).fontColor($r('app.color.muted'))
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Text(duration(book.activeSeconds) + '  ›').fontSize(14).fontColor($r('app.color.accent'))
        }.width('100%').accessibilityGroup(true).accessibilityText('阅读《' + book.title + '》 ' + duration(book.activeSeconds))
          .onClick(() => this.onRead(book.bookId))
      })
    }.alignItems(HorizontalAlign.Start).width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.card'))
  }

  build() {
    Column() {
      FeatureBar({ title: '阅读统计', onClose: this.onClose })
      Scroll() {
        Column({ space: 14 }) {
          if (this.pending > 0) {
            Text('本机还有 ' + duration(this.pending) + ' 阅读时长待同步').fontColor($r('app.color.accent'))
              .fontSize(14).width('100%').padding(14).borderRadius(14).backgroundColor($r('app.color.card'))
          }
          if (this.summary) {
            this.totals()
            this.period()
          }
          if (this.error) {
            Text(this.error).fontSize(14).fontColor($r('app.color.danger'))
            Button('重试').fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
              .onClick(() => this.load(false, true))
          }
          GridRow({ columns: this.wide ? 2 : 1, gutter: 14 }) {
            GridCol() {
              if (this.annual && this.report) {
                this.yearly(this.report)
              } else if (this.calendar.length) {
                this.monthly()
              }
            }
            GridCol() {
              if (this.annual && this.report) {
                this.books('年度书单', this.report.books)
              } else if (this.day) {
                this.books(this.day.date + '  ·  ' + duration(this.day.activeSeconds), this.day.books)
              } else if (this.busy) {
                LoadingProgress().width(28).height(28).color($r('app.color.accent'))
              }
            }
          }
        }.padding(16).width('100%').constraintSize({ maxWidth: 960 })
          .onAreaChange((_, area: Area) => this.wide = Number(area.width) >= 680)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.canvas'))
  }
}
