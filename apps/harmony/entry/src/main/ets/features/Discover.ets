import { copyText, notify } from '../components/Feedback'
import { folio } from '../data/Folio'
import { Hit, ImportRequest, Job, Jobs, Results, RetryRequest, SourceProblem,
  hasWork, jobPercent, pageSize, stateLabels, states, updatedLabel, validLink } from './Discovery'

const JOBS = '/api/sources/sync-jobs'

@Component
export struct Discover {
  onUpload: () => void = () => {}
  onRead: (bookId: string) => void = () => {}
  @Prop @Watch('visibilityChanged') active: boolean = true
  @State private tab: number = 0
  @State private keyword: string = ''
  @State private draft: string = ''
  @State private hits: Hit[] = []
  @State private warnings: string = ''
  @State private searched: string = ''
  @State private filter: number = 0
  @State private jobs: Job[] = []
  @State private total: number = 0
  @State private page: number = 1
  @State private resultPage: number = 1
  @State private busy: boolean = false
  @State private error: string = ''
  @State private wide: boolean = false
  private scroller: Scroller = new Scroller()
  private generation: number = 0
  private timer: number = -1
  private polling: boolean = false
  @State private pending: string[] = []
  @State private submitted: string[] = []
  private closed: boolean = false

  private visibilityChanged(): void {
    clearInterval(this.timer)
    if (this.active && this.tab === 2 && !this.busy) this.refresh()
  }

  private schedulePoll(): void {
    clearInterval(this.timer)
    if (this.active && this.tab === 2 && this.jobs.some(hasWork)) {
      this.timer = setInterval(() => {
        if (!this.busy && !this.polling) this.refresh(true)
      }, 5000)
    }
  }

  aboutToDisappear(): void {
    this.closed = true
    this.generation++
    clearInterval(this.timer)
  }

  private switchTo(tab: number): void {
    this.generation++
    this.busy = false
    this.error = ''
    this.tab = tab
    clearInterval(this.timer)
    this.scroller.scrollEdge(Edge.Top)
    if (tab === 2) this.refresh()
  }

  private async search(): Promise<void> {
    const q = this.keyword.trim()
    if (!q || this.busy) return
    const seq = ++this.generation
    this.busy = true
    this.error = ''
    this.warnings = ''
    this.submitted = []
    this.hits = []
    this.searched = ''
    this.resultPage = 1
    try {
      const data = await folio.request<Results>('/api/sources/search?keyword=' + encodeURIComponent(q))
      if (seq !== this.generation) return
      this.hits = data.results
      this.searched = q
      if (data.errors.length > 0) {
        this.warnings = '未响应的书源  ' + data.errors.map((item: SourceProblem) => item.sourceName).join('、')
      }
    } catch (e) {
      if (seq === this.generation) this.error = (e as Error).message
    } finally {
      if (seq === this.generation) this.busy = false
    }
  }

  private async refresh(quiet: boolean = false): Promise<void> {
    const seq = ++this.generation
    if (quiet) this.polling = true
    else this.busy = true
    try {
      const filter = this.filter ? '&status=' + states[this.filter] : ''
      const data = await folio.request<Jobs>(JOBS + '?page=' + this.page + '&pageSize=' + pageSize + filter)
      if (seq !== this.generation) return
      const end = Math.max(1, Math.ceil(data.total / pageSize))
      if (this.page > end) {
        this.selectPage(end)
        return
      }
      this.error = ''
      this.total = data.total
      this.jobs = data.items
      this.schedulePoll()
    } catch (e) {
      if (seq === this.generation && !quiet) this.error = (e as Error).message
    } finally {
      if (quiet) this.polling = false
      if (seq === this.generation) this.busy = false
    }
  }

  private selectPage(page: number): void {
    this.scroller.scrollEdge(Edge.Top)
    if (this.tab === 0) {
      this.resultPage = page
    } else {
      this.page = page
      this.jobs = []
      this.total = 0
      this.refresh()
    }
  }

  private showLatest(): void {
    this.filter = 0
    this.page = 1
    this.jobs = []
    this.total = 0
    this.switchTo(2)
  }

  private async submit(key: string, path: string, body?: Object): Promise<void> {
    if (this.closed || this.pending.includes(key)) return
    const owner = folio.user
    const origin = this.tab
    this.pending = this.pending.concat([key])
    this.error = ''
    try {
      await folio.request<Job>(path, 'POST', body)
      if (this.closed || owner !== folio.user) return
      if (this.active) notify(this.getUIContext(), path === JOBS ? '已加入任务队列' : '操作成功')
      if (path === JOBS) {
        if (this.hits.some((item: Hit) => item.url === key)) this.submitted = this.submitted.concat([key])
        if (origin === 1 && this.draft.trim() === key) {
          this.draft = ''
          if (this.active && this.tab === 1) {
            this.showLatest()
            return
          }
        }
      }
      if (this.active && this.tab === 2) this.refresh(true)
    } catch (e) {
      if (!this.closed && owner === folio.user && this.active) {
        const message = (e as Error).message || '提交失败，请重试'
        if (origin === this.tab) this.error = message
        notify(this.getUIContext(), message)
      }
    } finally {
      if (!this.closed) this.pending = this.pending.filter((id: string) => id !== key)
    }
  }

  private importBook(hit?: Hit): void {
    const input: ImportRequest = { url: hit?.url ?? this.draft.trim() }
    if (!validLink(input.url)) {
      this.error = '请输入完整的 HTTP 或 HTTPS 书籍网址'
      return
    }
    if (hit) {
      input.sourceId = hit.sourceId
      input.title = hit.title
      if (hit.author) input.author = hit.author
    }
    this.submit(input.url, JOBS, input)
  }

  private retry(job: Job, mode: string): void {
    const input: RetryRequest = { mode: mode }
    this.submit(job.id, JOBS + '/' + encodeURIComponent(job.id) + '/retry', input)
  }

  private cancel(job: Job): void {
    this.getUIContext().showAlertDialog({
      title: '取消同步？',
      message: job.title || job.sourceUrl,
      primaryButton: { value: '继续同步', action: () => {} },
      secondaryButton: { value: '取消任务', fontColor: $r('app.color.danger'),
        action: () => this.submit(job.id, JOBS + '/' + encodeURIComponent(job.id) + '/cancel') }
    })
  }

  private currentPage(): number {
    return this.tab === 0 ? this.resultPage : this.page
  }

  private lastPage(): number {
    return Math.ceil((this.tab === 0 ? this.hits.length : this.total) / pageSize)
  }

  @Builder
  private pager() {
    Row({ space: 12 }) {
      Button('上一页').fontSize(14).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
        .enabled(this.currentPage() > 1).onClick(() => this.selectPage(this.currentPage() - 1))
      Text(this.currentPage() + ' / ' + this.lastPage()).fontColor($r('app.color.muted')).fontSize(14)
      Button('下一页').fontSize(14).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
        .enabled(this.currentPage() < this.lastPage()).onClick(() => this.selectPage(this.currentPage() + 1))
    }.width('100%').justifyContent(FlexAlign.Center)
  }

  @Builder
  private searchPanel() {
    Row({ space: 8 }) {
      TextInput({ text: this.keyword, placeholder: '按书名或作者搜索' }).layoutWeight(1)
        .cancelButton({ style: CancelButtonStyle.INPUT })
        .maxLength(100).showCounter(false).enterKeyType(EnterKeyType.Search)
        .backgroundColor($r('app.color.card')).fontColor($r('app.color.ink')).fontSize(15)
        .onChange((v: string) => this.keyword = v).onSubmit(() => this.search())
      Button('搜书').fontSize(15).fontColor($r('app.color.on_accent')).backgroundColor($r('app.color.accent'))
        .enabled(!this.busy && this.keyword.trim().length > 0).onClick(() => this.search())
    }.width('100%')
    if (this.warnings.length) {
      Text(this.warnings).fontSize(13).fontColor($r('app.color.muted'))
    }
    if (this.searched.length) {
      Text('「' + this.searched + '」' + (this.hits.length ? '共找到 ' + this.hits.length + ' 个版本' : '暂未找到匹配的书'))
        .fontSize(14).fontColor($r('app.color.muted'))
    } else if (!this.busy) {
      Text('在服务器已配置的书源中搜索。请选择有权下载的作品，导入后可在任务队列查看进度。')
        .fontSize(14).lineHeight(23).fontColor($r('app.color.muted'))
    }
    GridRow({ columns: this.wide ? 2 : 1, gutter: 12 }) {
      ForEach(this.hits.slice((this.resultPage - 1) * pageSize, this.resultPage * pageSize), (hit: Hit) => {
        GridCol() {
          Row({ space: 12 }) {
            Column({ space: 6 }) {
              Text(hit.title).fontSize(17).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink')).maxLines(2)
              Text((hit.author || '佚名') + '  ·  ' + hit.sourceName).fontSize(13).fontColor($r('app.color.accent'))
              if (hit.latestChapter) {
                Text(hit.latestChapter).fontSize(13).fontColor($r('app.color.muted')).maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              } else {
                Text(hit.url).fontSize(13).fontColor($r('app.color.muted')).maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Column({ space: 4 }) {
              if (this.submitted.includes(hit.url)) {
                Button('查看任务').fontSize(14).height(36).backgroundColor($r('app.color.soft'))
                  .fontColor($r('app.color.accent')).onClick(() => this.showLatest())
              } else {
                Button(this.pending.includes(hit.url) ? '提交中' : '导入').fontSize(14).height(36)
                  .backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
                  .enabled(!this.pending.includes(hit.url)).onClick(() => this.importBook(hit))
              }
              Button('复制网址').fontSize(13).height(34).backgroundColor(Color.Transparent).fontColor($r('app.color.accent'))
                .onClick(() => copyText(this.getUIContext(), hit.url, '已复制书籍网址'))
            }
          }.width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.card'))
        }
      })
    }
    if (this.hits.length > pageSize) {
      this.pager()
    }
  }

  @Builder
  private urlPanel() {
    Text('书籍详情页网址').fontColor($r('app.color.ink')).fontSize(16).fontWeight(FontWeight.Medium)
    TextInput({ text: this.draft, placeholder: 'https://' }).type(InputType.URL).fontSize(15)
      .backgroundColor($r('app.color.card')).fontColor($r('app.color.ink'))
      .onChange((v: string) => this.draft = v).onSubmit(() => this.importBook())
    Text(this.draft.trim().length > 1000 ? '网址长度不能超过 1000 个字符' :
      this.draft.trim() && !validLink(this.draft.trim()) ? '请填写完整的 HTTP 或 HTTPS 网址' :
      '系统会根据网址匹配服务器上已配置的书源。请确认你有权导入该作品。')
      .fontSize(14).lineHeight(23).fontColor($r('app.color.muted'))
    Button(this.pending.includes(this.draft.trim()) ? '提交中…' : '加入任务队列')
      .width('100%').fontSize(16).height(46).backgroundColor($r('app.color.accent'))
      .fontColor($r('app.color.on_accent')).enabled(validLink(this.draft.trim()) && !this.pending.includes(this.draft.trim()))
      .onClick(() => this.importBook())
  }

  @Builder
  private jobCard(job: Job) {
    Column({ space: 9 }) {
      Row({ space: 8 }) {
        Text(job.title || job.sourceUrl).fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
          .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(stateLabels[states.indexOf(job.status)] ?? job.status).fontSize(13)
          .fontColor(job.status === 'failed' ? $r('app.color.danger') : $r('app.color.accent'))
      }.width('100%')
      Text((job.repairMissing ? '补章  ·  ' : job.autoRefresh ? '追更  ·  ' : '') +
        (job.author ? job.author + '  ·  ' : '') + (job.sourceName || '自动匹配书源'))
        .fontSize(13).fontColor($r('app.color.muted'))
      Text(updatedLabel(job.updatedAt)).fontSize(12).fontColor($r('app.color.muted'))
      if (job.status !== 'skipped') {
        Progress({ value: jobPercent(job), total: 100, type: ProgressType.Linear }).width('100%')
          .color($r('app.color.accent')).backgroundColor($r('app.color.soft'))
        Text(jobPercent(job) + '%  ·  ' + job.fetchedChapters + ' / ' + (job.totalChapters || '—') + ' 章' +
          (job.failedChapters ? '  ·  失败 ' + job.failedChapters + ' 章' : ''))
          .fontSize(13).fontColor($r('app.color.muted'))
      }
      if (job.errorMessage || job.skippedReason) {
        Text(job.errorMessage || job.skippedReason || '').fontColor($r('app.color.muted')).fontSize(13).maxLines(3)
      }
      if (job.bookId) {
        Button('去阅读').fontSize(14).fontColor($r('app.color.on_accent')).backgroundColor($r('app.color.accent'))
          .onClick(() => { if (job.bookId) this.onRead(job.bookId) })
      }
      if (this.pending.includes(job.id)) {
        Text('处理中…').fontSize(14).fontColor($r('app.color.muted')).padding(8)
      } else if (hasWork(job)) {
        Button('取消任务').fontSize(14).fontColor($r('app.color.danger')).backgroundColor($r('app.color.canvas'))
          .onClick(() => this.cancel(job))
      } else if (['partial_completed', 'failed', 'cancelled'].includes(job.status)) {
        Flex({ wrap: FlexWrap.Wrap }) {
          Button('继续同步').margin({ right: 6, bottom: 4 }).fontSize(14).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
            .onClick(() => this.retry(job, 'resume'))
          if (job.failedChapters > 0) {
            Button('重试失败章').fontSize(14).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
              .onClick(() => this.retry(job, 'failed_chapters_only'))
          }
        }
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.card'))
  }

  @Builder
  private queuePanel() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(stateLabels, (label: string, index: number) => {
          Button(label).fontSize(14).height(36)
            .backgroundColor(this.filter === index ? $r('app.color.accent') : $r('app.color.card'))
            .fontColor(this.filter === index ? $r('app.color.on_accent') : $r('app.color.muted'))
            .onClick(() => {
              this.filter = index
              this.selectPage(1)
            })
        })
      }
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').align(Alignment.Start)
    Row() {
      Text(this.total ? '共 ' + this.total + ' 条任务' : this.busy ? '加载中…' : '暂无任务')
        .fontSize(14).fontColor($r('app.color.muted'))
      Blank()
      Button('刷新').fontSize(14).height(36).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
        .onClick(() => this.refresh())
    }.width('100%')
    GridRow({ columns: this.wide ? 2 : 1, gutter: 12 }) {
      ForEach(this.jobs, (job: Job) => {
        GridCol() {
          this.jobCard(job)
        }
      })
    }
    if (this.total > pageSize) {
      this.pager()
    }
  }

  build() {
    Column() {
      Column({ space: 12 }) {
        Row({ space: 6 }) {
          Text('找书与导入').fontSize(26).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
            .layoutWeight(1).maxLines(1).minFontSize(17).maxFontSize(26)
          Button('导入 TXT').height(38).fontSize(14).backgroundColor($r('app.color.accent'))
            .onClick(() => this.onUpload())
        }.width('100%')
        Row({ space: 3 }) {
          ForEach(['在线搜书', '网址导入', '任务队列'], (label: string, index: number) => {
            Button(label).fontSize(14).height(38).layoutWeight(1).padding({ left: 2, right: 2 }).borderRadius(12)
              .fontColor(this.tab === index ? $r('app.color.accent') : $r('app.color.muted'))
              .backgroundColor(this.tab === index ? $r('app.color.card') : Color.Transparent)
              .onClick(() => this.switchTo(index))
          })
        }.width('100%').padding(4).backgroundColor($r('app.color.soft')).borderRadius(15)
      }.width('100%').constraintSize({ maxWidth: 1040 }).padding({ top: 16, left: 16, right: 16 })
        .alignItems(HorizontalAlign.Start)
      Scroll(this.scroller) {
        Column({ space: 14 }) {
          if (this.error.length) {
            Text(this.error).fontSize(14).fontColor($r('app.color.danger'))
          }
          if (this.busy) {
            LoadingProgress().width(26).height(26).color($r('app.color.accent')).alignSelf(ItemAlign.Center)
          }
          if (this.tab === 0) {
            this.searchPanel()
          } else if (this.tab === 1) {
            this.urlPanel()
          } else {
            this.queuePanel()
          }
        }.width('100%').constraintSize({ maxWidth: 1040 }).padding(16).alignItems(HorizontalAlign.Start)
          .onAreaChange((_, area: Area) => this.wide = Number(area.width) >= 680)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.canvas'))
  }
}
