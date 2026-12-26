import { window } from '@kit.ArkUI'
import { ApiError, folio } from '../data/Folio'
import { Book, Match, Progress } from '../data/Models'
import { ReaderTools } from '../components/ReaderTools'
import { Activity, flushSessions } from './Activity'
import { anchor, Anchor, locate, paragraphs } from './Reading'
import { NavigationPanel } from './Navigation'
import { Options } from './Options'
import { Paper, papers, Typesetting } from './Paper'
import { Article, Surface } from './Surface'
import { localPreference, original, Preference, preferences, remember, Translation } from './Translation'

@Component
export struct Reader {
  @Require @Prop book: Book
  @Prop startChapter: number = -1
  @Prop @Watch('back') backSignal: number = 0
  @Prop @Watch('foreground') active: boolean = true
  onExit: (progress: Progress | null) => void = () => {}

  @State @Watch('styleChanged') private settings: Typesetting = new Typesetting()
  @State private paper: Paper = papers[0]
  @State private panel: string = ''
  @State private wide: boolean = false
  @State private docked: boolean = true
  @State private focus: boolean = false
  @State private chapter: number = 0
  @State private heading: string = ''
  @State private loading: boolean = true
  @State private failure: string = ''
  @State private article: Article = new Article()
  @State private location: string = ''
  @State private query: string = ''
  @State private searchDraft: string = ''
  @State private results: Match[] = []
  @State private toolIndex: number = -1
  @State private word: string = ''
  @State private openingMark: boolean = false
  @State private preference: Preference = original()
  @State private savingMode: boolean = false
  @State private translationFailure: string = ''
  @State private translated: number = 0

  private reading: Activity = new Activity()
  private saveTimer: number = -1
  private tick: number = -1
  private revision: number = 0
  private markRevision: number = 0
  private modeRevision: number = 0
  private closed: boolean = false
  private point: Anchor = anchor(0)
  private last: number = 0
  private latest: Progress | null = null
  private searchText: string = ''
  private resume: boolean = false
  private translator: Translation | null = null
  private offline: boolean = false
  private ready: boolean = false
  private screen?: window.Window

  aboutToAppear(): void {
    try {
      const raw = folio.read('reader-style')
      if (raw) this.settings = JSON.parse(raw) as Typesetting
    } catch (_) {}
    this.paper = papers[this.settings.paper] ?? papers[0]
    this.keepAwake()
    this.tick = setInterval(() => this.reading.tick(), 5000)
    this.latest = this.book.readingProgress ?? null
    const initial = this.startChapter < 0 ? this.latest?.chapterIndex ?? 0 : this.startChapter
    this.load(Math.min(initial, Math.max(0, this.book.chapterCount - 1)), '', this.startChapter < 0)
    this.loadMode()
    flushSessions()
  }

  aboutToDisappear(): void {
    this.stop()
  }

  private stop(): void {
    if (this.closed) return
    this.closed = true
    this.revision++
    this.modeRevision++
    this.cancelTranslation()
    clearInterval(this.tick)
    clearTimeout(this.saveTimer)
    this.reading.tick(true)
    this.save()
    this.keepAwake()
  }

  private async keepAwake(): Promise<void> {
    try {
      if (!this.screen && this.settings.awake && !this.closed) {
        const context = this.getUIContext().getHostContext()
        if (context) this.screen = await window.getLastWindow(context)
      }
      await this.screen?.setWindowKeepScreenOn(!this.closed && this.active && this.settings.awake)
    } catch (_) {}
  }

  private foreground(): void {
    this.keepAwake()
    if (this.active) {
      this.interact()
      this.startTranslation()
      flushSessions()
    } else {
      this.cancelTranslation()
      this.reading.tick(true)
      this.save()
    }
  }

  private interact(): void {
    if (this.active && !this.loading && !this.failure && !this.closed) {
      this.reading.touch(this.book.id, this.chapter, this.point.paragraph)
    }
  }

  private async load(index: number, query: string = '', resume: boolean = false): Promise<void> {
    if (index < 0 || index >= this.book.chapterCount) {
      this.failure = '本书暂无可读章节'
      this.loading = false
      return
    }
    const revision = ++this.revision
    this.reading.tick(true)
    this.cancelTranslation()
    clearTimeout(this.saveTimer)
    this.loading = true
    this.failure = ''
    this.chapter = index
    this.heading = ''
    this.location = ''
    this.searchText = query
    this.resume = resume
    this.translated = 0
    if (!this.wide) this.panel = ''
    try {
      const chapter = await folio.chapter(this.book, index)
      if (revision !== this.revision) return
      const rows = paragraphs(chapter.content, chapter.title)
      const saved = resume ? this.latest : null
      this.heading = chapter.title
      this.point = locate(rows, saved?.paragraphIndex, saved?.paragraphOffset ?? 0, saved?.scrollRatio ?? 0, query)
      this.last = this.point.paragraph
      const article = new Article()
      article.chapter = index
      article.rows = rows
      article.point = this.point
      article.highlight = query ? this.point.paragraph : -1
      this.article = article
      this.loading = false
      this.interact()
      this.move(this.point, this.last, '')
      this.startTranslation()
    } catch (error) {
      if (revision !== this.revision) return
      this.failure = (error as Error).message || '无法读取本章'
      this.loading = false
    }
  }

  private move(point: Anchor, last: number, page: string): void {
    if (this.loading || this.closed || this.failure) return
    this.last = last
    this.point = point
    const percent = Math.round(100 * (point.paragraph + 1) / Math.max(1, this.article.rows.length))
    this.location = page || percent + '%'
    this.translator?.focus(point.paragraph, last)
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.save(), 900)
  }

  private async save(): Promise<void> {
    clearTimeout(this.saveTimer)
    if (this.loading || this.failure) return
    const rows = this.article.rows
    const p = this.point
    const ratio = (p.paragraph + p.offset / Math.max(1, rows[p.paragraph]?.length ?? 1)) / Math.max(1, rows.length)
    const value: Progress = {
      chapterIndex: this.chapter, paragraphIndex: p.paragraph, paragraphOffset: p.offset,
      scrollRatio: Math.min(1, ratio), updatedAt: new Date().toISOString()
    }
    this.latest = value
    try {
      await folio.saveProgress(this.book, value)
    } catch (_) {
      if (!this.closed) {
        try {
          this.getUIContext().getPromptAction().showToast({ message: '无法保存阅读进度，请检查存储空间' })
        } catch (_) {}
      }
    }
  }

  private async tools(index: number, word: string): Promise<void> {
    const revision = this.revision
    if (!word) {
      const mark = ++this.markRevision
      this.openingMark = true
      if (this.point.paragraph !== index) this.point = anchor(index)
      await this.save()
      if (revision !== this.revision || mark !== this.markRevision) return
      this.openingMark = false
    }
    this.word = word
    this.toolIndex = index
  }

  private cancelTranslation(): void {
    if (this.translator) this.translator.cancelled = true
    this.translator = null
  }

  private display(lines: (string | null)[], failure: string): void {
    this.translationFailure = failure
    if (this.article.mode === this.preference.mode && this.article.lines.length === lines.length &&
      lines.every((line: string | null, i: number) => this.article.lines[i] === line)) return
    const article = new Article()
    article.chapter = this.chapter
    article.rows = this.article.rows
    article.lines = lines
    article.mode = this.preference.mode
    article.point = this.point
    article.highlight = this.article.highlight
    this.article = article
    this.translated = lines.filter((line: string | null) => !!line).length
  }

  private startTranslation(): void {
    this.cancelTranslation()
    if (!this.ready || !this.active || this.loading || this.failure || !this.article.rows.length) return
    if (this.preference.mode === 'original') {
      if (this.article.mode !== 'original') this.display([], '')
      return
    }
    this.translator = new Translation(this.book.id, this.chapter, this.article.rows, this.preference, this.offline,
      (lines: (string | null)[], error: string) => this.display(lines, error))
    this.translator.focus(this.point.paragraph, this.last)
  }

  private async loadMode(change?: Preference, clear: boolean = false): Promise<void> {
    const revision = ++this.modeRevision
    this.cancelTranslation()
    this.ready = false
    this.translationFailure = ''
    this.savingMode = true
    const local = localPreference(this.book.id)
    const intent = change ?? (local.dirty ? local : undefined)
    if (change?.mode === 'original') {
      this.preference = change
      this.display([], '')
    }
    try {
      if (clear) {
        await folio.request<void>('/api/books/' + encodeURIComponent(this.book.id) + '/translations', 'DELETE')
        if (revision !== this.modeRevision) return
        await folio.clearTranslations(this.book.id)
      }
      if (revision !== this.modeRevision) return
      const saved = clear ? original() : await preferences(this.book.id, intent)
      if (revision !== this.modeRevision) return
      this.preference = saved
      this.offline = false
      remember(this.book.id, saved)
    } catch (error) {
      if (revision !== this.modeRevision) return
      this.offline = true
      if (change && (error as ApiError).status === 0 && (change.mode === 'original' || (local.cacheKey &&
        change.sourceLanguage === local.sourceLanguage && change.targetLanguage === local.targetLanguage))) {
        change.dirty = true
        this.preference = change
        remember(this.book.id, change)
      } else {
        this.preference = local
        if (clear || change) this.translationFailure = (error as Error).message || '请检查翻译模型设置'
      }
    } finally {
      if (revision === this.modeRevision) {
        this.savingMode = false
        this.ready = true
        this.startTranslation()
      }
    }
  }

  private chooseMode(mode: string, from: string, to: string): void {
    const same = this.preference.sourceLanguage === from && this.preference.targetLanguage === to
    const intent: Preference = {
      mode: mode, sourceLanguage: from, targetLanguage: to, cacheKey: same ? this.preference.cacheKey : ''
    }
    this.loadMode(intent)
  }

  private currentPanel(): string {
    return this.panel || (this.wide && this.docked ? '目录' : '')
  }

  private back(): void {
    if (this.openingMark) {
      this.markRevision++
      this.openingMark = false
    } else if (this.toolIndex >= 0) this.toolIndex = -1
    else if (this.focus) this.focus = false
    else if (this.panel) this.panel = ''
    else this.exit()
  }

  private exit(): void {
    this.stop()
    this.onExit(this.latest)
  }

  private toggle(title: string): void {
    if (this.currentPanel() === title) {
      if (title === '目录') this.docked = false
      this.panel = ''
    } else {
      this.panel = title
    }
  }

  private available(delta: number): boolean {
    const target = this.chapter + delta
    return delta === 0 || (target >= 0 && target < this.book.chapterCount)
  }

  @Builder
  private action(label: string, action: () => void, delta: number = 0) {
    Button(label, { type: ButtonType.Normal }).borderRadius(12)
      .fontSize(14).fontColor(this.paper.accent).fontWeight(FontWeight.Medium)
      .height(42).padding({ left: 6, right: 6 })
      .backgroundColor(this.currentPanel() === label ? this.paper.soft : Color.Transparent)
      .enabled(this.available(delta)).opacity(this.available(delta) ? 1 : 0.4).onClick(() => action())
  }

  @Builder
  private sidebar() {
    Column() {
      Row() {
        Text(this.currentPanel()).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.paper.ink).layoutWeight(1)
        this.action('关闭', () => this.toggle(this.currentPanel()))
      }.width('100%').height(60).padding({ left: 16, right: 10 })
      Column() {
        if (this.currentPanel() === '目录') {
          NavigationPanel({ book: this.book, current: this.chapter, paper: this.paper, query: $query, input: $searchDraft, results: $results,
            onChoose: (index: number) => this.load(index) })
        } else if (this.currentPanel() === '搜索') {
          NavigationPanel({ book: this.book, search: true, current: this.chapter, paper: this.paper,
            query: $query, input: $searchDraft, results: $results, onChoose: (index: number, text: string) => this.load(index, text) })
        } else {
          Options({ paper: this.paper, preference: this.preference, settings: $settings, translating: this.currentPanel() === '翻译',
            pending: this.savingMode, failure: this.translationFailure,
            progress: this.translated + ' / ' + this.article.rows.length,
            change: (mode: string, from: string, to: string) => this.chooseMode(mode, from, to),
            retry: () => this.loadMode(), clear: () => this.loadMode(undefined, true) })
        }
      }.width('100%').layoutWeight(1)
    }.width('100%').height('100%').backgroundColor(this.paper.bg)
  }

  @Builder
  private body() {
    Column() {
      if (!this.focus) {
        Row({ space: 6 }) {
          this.action('‹ 返回', () => this.exit())
          Column({ space: 3 }) {
            Text(this.book.title).fontColor(this.paper.muted).fontSize(12).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.heading || '第 ' + (this.chapter + 1) + ' 章')
              .fontColor(this.paper.ink).fontSize(17).fontWeight(FontWeight.Medium)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.layoutWeight(1)
          this.action('排版', () => this.toggle('排版'))
        }.width('100%').height(60).padding({ left: 8, right: 8 })
      }
      Column() {
        if (this.loading) {
          LoadingProgress().width(40).color(this.paper.accent)
        } else if (this.failure) {
          Text(this.failure).fontColor(this.paper.muted).padding(16)
          this.action('重新加载', () => this.load(this.chapter, this.searchText, this.resume))
        } else if (!this.article.rows.length) {
          Text('本章暂无正文').fontColor(this.paper.muted)
        } else {
          Surface({ article: this.article, style: this.settings, paper: this.paper,
            onMove: (point: Anchor, last: number, page: string) => this.move(point, last, page),
            onTools: (index: number, word: string) => this.tools(index, word),
            onFocusMode: () => { this.focus = !this.focus } })
        }
      }.layoutWeight(1).width('100%').constraintSize({ maxWidth: 760 })
        .justifyContent(FlexAlign.Center)
        .padding({ left: this.settings.margin, right: this.settings.margin, top: 12, bottom: 10 })
      Row() {
        Text((this.chapter + 1) + ' / ' + this.book.chapterCount + ' 章').fontColor(this.paper.muted).fontSize(12)
        Blank()
        if (this.preference.mode !== 'original') {
          Text(this.translationFailure ? '翻译暂停' : '已译 ' + this.translated + ' 段')
            .fontColor(this.paper.accent).fontSize(12).onClick(() => {
              this.focus = false
              this.panel = '翻译'
            })
        }
        Blank()
        Text(this.location).fontColor(this.paper.muted).fontSize(12)
      }.width('100%').constraintSize({ maxWidth: 760 }).height(26)
        .padding({ left: this.settings.margin, right: this.settings.margin })
      if (!this.focus) {
        Divider().color(this.paper.line)
        Row() {
          this.action('目录', () => this.toggle('目录'))
          this.action('搜索', () => this.toggle('搜索'))
          this.action('上一章', () => this.load(this.chapter - 1), -1)
          this.action('下一章', () => this.load(this.chapter + 1), 1)
          this.action('翻译', () => this.toggle('翻译'))
        }.height(54).width('100%').constraintSize({ maxWidth: 600 })
          .justifyContent(FlexAlign.SpaceEvenly)
      }
    }.width('100%').height('100%')
  }

  build() {
    Stack() {
      Row() {
        if (this.wide && !this.focus && this.currentPanel()) {
          Column() {
            this.sidebar()
          }.width(298).height('100%')
          Divider().vertical(true).color(this.paper.line)
        }
        Column() {
          this.body()
        }.layoutWeight(1).height('100%')
      }.height('100%').width('100%')
      if (!this.wide && this.panel && !this.focus) {
        this.sidebar()
      }
      if (this.openingMark) {
        Column({ space: 12 }) {
          LoadingProgress().width(36).color(this.paper.accent)
          Text('正在同步摘录位置').fontColor(this.paper.ink).fontSize(15)
          this.action('取消', () => this.back())
        }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.paper.bg)
      } else if (this.toolIndex >= 0) {
        ReaderTools({ book: this.book, chapterIndex: this.chapter, paragraphIndex: this.toolIndex,
          text: this.article.rows[this.toolIndex], word: this.word, onClose: () => { this.toolIndex = -1 } })
      }
    }.width('100%').height('100%').backgroundColor(this.paper.bg)
      .onAreaChange((_old: Area, next: Area) => { this.wide = Number(next.width) >= 740 })
      .onTouch((event: TouchEvent) => {
        if (event.type === TouchType.Down) this.interact()
      })
  }

  private styleChanged(): void {
    this.paper = papers[this.settings.paper]
    folio.write('reader-style', JSON.stringify(this.settings))
    this.keepAwake()
  }
}
