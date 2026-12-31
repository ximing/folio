import { window } from '@kit.ArkUI'
import { ApiError, Cancellation, folio } from '../data/Folio'
import { Book, ChapterSummary, Match, Progress } from '../data/Models'
import { Characters } from '../features/Characters'
import { notify } from '../components/Feedback'
import { ReaderTools } from '../components/ReaderTools'
import { Activity, flushSessions } from './Activity'
import { anchor, Anchor, locate, paragraphs, readingWidth, tabletop } from './Reading'
import { bookPercent, chapterRatio, ReadingPosition, resumeBook } from './Resume'
import { Finder, NavigationPanel } from './Navigation'
import { findHits, hitPoint, MarkedRun, markedRuns, nextHitChapter, searchMode, sourceTitle } from './Search'
import { Options } from './Options'
import { OfflineButton } from './OfflineButton'
import { SavedModel } from '../features/ModelForm'
import { TranslationSettings } from '../features/TranslationSettings'
import { paintWindow, themeChrome } from '../system/Chrome'
import { isNightPaper, Paper, papers, readTypesetting, Typesetting, withNightToggle } from './Paper'
import { Article, Surface } from './Surface'
import { localPreference, original, Preference, preferences, remember, resetTranslations, Translation } from './Translation'

interface SearchOrigin {
  article: Article
  heading: string
  cacheOnly: boolean
}

interface PendingTranslation {
  lines: (string | null)[]
  failure: string
}

@Component
export struct Reader {
  @Require @Prop book: Book
  @Prop startChapter: number = -1
  @Prop hingeTop: number = 0
  @Prop hingeBottom: number = 0
  onPosition: (book: Book, point: Progress) => void = () => {}
  @Prop @Watch('back') backSignal: number = 0
  @Prop @Watch('foreground') active: boolean = true
  onExit: (progress: Progress | null, edition: Book) => void = () => {}

  @State @Watch('styleChanged') private settings: Typesetting = new Typesetting()
  @State private paper: Paper = papers[0]
  @State private panel: string = ''
  @State private viewportWidth: number = 0
  @State private viewportHeight: number = 0
  @State private turnSignal: number = 0
  @State private origin: SearchOrigin | null = null
  @State private docked: boolean = true
  @State private chrome: boolean = false
  @State private focus: boolean = false
  @State private chapter: number = 0
  @State private heading: string = ''
  @State private initialized: boolean = false
  @State private loading: boolean = true
  @State private failure: string = ''
  @State private article: Article = new Article()
  @State private location: string = ''
  @State private percent: number = 0
  @State private preview: number = -1
  @State private titles: string[] = []
  @State private finder: Finder = new Finder()
  @State private searchText: string = ''
  @State private cacheOnly: boolean = false
  @State private toolIndex: number = -1
  @State private word: string = ''
  @State private characterAt: number = -1
  @State private openingMark: boolean = false
  @State private preference: Preference = original()
  @State private savingMode: boolean = false
  @State private editingModel: boolean = false
  @State private translationFailure: string = ''
  @State private translated: number = 0

  private held: boolean = false
  private deferred: PendingTranslation | null = null
  private reading: Activity = new Activity()
  private pendingPosition: ReadingPosition = new ReadingPosition()
  private opening: Cancellation = new Cancellation()
  private directory?: Promise<ChapterSummary[]>
  private enterAtEnd: boolean = false
  private saveTimer: number = -1
  private savingProgress: Promise<void> = Promise.resolve()
  private tick: number = -1
  private revision: number = 0
  private markRevision: number = 0
  private modeRequest: Cancellation = new Cancellation()
  private closed: boolean = false
  private point: Anchor = anchor(0)
  private firstVisible: number = -1
  private last: number = 0
  private latest: Progress | null = null
  private matchedChapters: number[] = []
  private resume: boolean = false
  private translator: Translation | null = null
  private offline: boolean = false
  private ready: boolean = false
  private screen?: window.Window

  aboutToAppear(): void {
    this.settings = readTypesetting(folio.read('reader-style'))
    this.paper = papers[this.settings.paper] ?? papers[0]
    this.keepAwake()
    this.paintPaper()
    this.tick = setInterval(() => this.reading.tick(), 5000)
    this.open()
    this.loadMode()
    flushSessions()
  }

  private async open(): Promise<void> {
    const revision = this.revision
    const resolved = await resumeBook(this.book, this.opening)
    if (this.closed || revision !== this.revision) return
    this.book = resolved
    this.initialized = true
    this.latest = resolved.readingProgress ?? null
    const initial = this.startChapter < 0 ? this.latest?.chapterIndex ?? 0 : this.startChapter
    this.load(Math.min(initial, Math.max(0, resolved.chapterCount - 1)), '', this.startChapter < 0)
    this.chapters().catch(() => {})
  }

  private chapters(): Promise<ChapterSummary[]> {
    if (!this.directory) {
      this.directory = folio.chapters(this.book).then((items: ChapterSummary[]) => {
        if (!this.closed) this.titles = items.map((item: ChapterSummary) => item.title)
        return items
      }).catch((error: Error) => {
        this.directory = undefined
        throw error
      })
    }
    return this.directory
  }

  aboutToDisappear(): void {
    this.stop()
  }

  private stop(): void {
    if (this.closed) return
    this.closed = true
    this.opening.cancel()
    this.revision++
    this.modeRequest.cancel()
    this.cancelTranslation()
    clearInterval(this.tick)
    clearTimeout(this.saveTimer)
    this.reading.tick(true)
    this.save()
    this.keepAwake()
    this.paintShelf()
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
      folio.sync().catch(() => {})
      if (!this.editingModel && !this.savingMode) this.loadMode()
      flushSessions()
    } else {
      this.cancelTranslation()
      this.reading.tick(true)
      this.save()
    }
  }

  private interact(): void {
    if (this.active && !this.editingModel && !this.loading && !this.failure && !this.closed) {
      this.reading.touch(this.book.id, this.chapter, this.point.paragraph)
    }
  }

  private async load(index: number, query: string = '', resume: boolean = false, atEnd: boolean = false): Promise<void> {
    if (index < 0 || index >= this.book.chapterCount) {
      this.failure = '本书暂无可读章节'
      this.loading = false
      return
    }
    const revision = ++this.revision
    this.save()
    this.reading.tick(true)
    this.cancelTranslation()
    this.preview = -1
    this.enterAtEnd = atEnd
    this.firstVisible = -1
    this.loading = true
    this.failure = ''
    this.chapter = index
    this.heading = ''
    this.location = ''
    this.searchText = query
    this.cacheOnly = !!this.origin || !!query
    this.resume = resume
    this.translated = 0
    if (!this.split()) this.panel = ''
    try {
      const chapter = await folio.chapter(this.book, index)
      if (revision !== this.revision) return
      folio.prefetchNeighbors(this.book, index)
      const rows = paragraphs(chapter.content, chapter.title)
      const saved = resume ? this.latest : null
      this.heading = chapter.title
      const article = new Article()
      article.chapter = index
      article.rows = rows
      article.sourceHeading = sourceTitle(chapter.content, chapter.title)
      if (query && this.searchText) {
        article.hits = findHits(rows, query, article.sourceHeading)
        article.selected = article.hits.length ? (atEnd ? article.hits.length - 1 : 0) : -1
        this.point = hitPoint(article.hits[article.selected])
      } else {
        this.point = locate(rows, saved?.paragraphIndex, saved?.paragraphOffset ?? 0, atEnd ? 1 : saved?.scrollRatio ?? 0)
      }
      this.last = this.point.paragraph
      article.point = this.point
      this.article = article
      this.loading = false
      this.interact()
      this.move(this.point, this.last, '', !resume)
    } catch (error) {
      if (revision !== this.revision) return
      this.failure = (error as Error).message || '无法读取本章'
      this.loading = false
    }
  }

  private move(point: Anchor, last: number, page: string, user: boolean, first: number = -1): void {
    if (this.loading || this.closed || this.failure) return
    if (user && this.chrome) this.chrome = false
    this.last = last
    this.point = point
    const percent = Math.round(100 * (point.paragraph + 1) / Math.max(1, this.article.rows.length))
    this.location = page || '本章 ' + percent + '%'
    this.percent = bookPercent(this.chapter, this.book.chapterCount, chapterRatio(this.article.rows, point))
    // A saved anchor can lie halfway down the restored page. Translate
    // the visible page from its first row without moving that anchor.
    if (first >= 0) {
      const initial = this.firstVisible < 0
      this.firstVisible = first
      if (initial) this.startTranslation()
      else if (!this.deferred) this.translator?.focus(first, last)
    }
    if (this.origin || !this.pendingPosition.mark(this.chapter, this.article.rows, point, user)) return
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.save(), 900)
  }

  private save(): Promise<void> {
    clearTimeout(this.saveTimer)
    const value = this.pendingPosition.take()
    if (value) {
      this.latest = value
      this.savingProgress = this.persist(value)
      this.onPosition(this.book, value)
    }
    return this.savingProgress
  }

  private async persist(value: Progress): Promise<void> {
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

  private async tools(index: number, word: string, graph: boolean = false): Promise<void> {
    if (this.loading || this.failure || this.closed) return
    const revision = this.revision
    if (!word && this.origin) {
      // The character API requires a saved reading position. A temporary
      // lookup must never advance the spoiler boundary on the server.
      notify(this.getUIContext(), '先点「从这里继续」，再查看或摘录人物。')
      return
    }
    if (!word) {
      const mark = ++this.markRevision
      this.openingMark = true
      // The server limits characters to the saved position. A plain graph
      // view can wait for a previous gesture, but must not create a new one.
      if (!graph) {
        if (this.point.paragraph !== index) this.point = anchor(index)
        this.pendingPosition.mark(this.chapter, this.article.rows, this.point, true)
      }
      await this.save()
      if (revision !== this.revision || mark !== this.markRevision) return
      this.openingMark = false
      if (graph) {
        this.characterAt = index
        return
      }
    }
    this.word = word
    this.toolIndex = index
  }

  private holdTranslations(active: boolean): void {
    this.held = active
    if (active || this.closed || !this.deferred) return
    const pending = this.deferred
    this.deferred = null
    // Rebuild using the gesture's final cursor, not the cursor at arrival.
    if (!this.display(pending.lines, pending.failure) && this.firstVisible >= 0) {
      this.translator?.focus(this.firstVisible, this.last)
    }
  }

  private cancelTranslation(): void {
    this.deferred = null
    this.translator?.cancel()
    this.translator = null
  }

  private copyArticle(): Article {
    const article = new Article()
    article.chapter = this.article.chapter
    article.rows = this.article.rows
    article.lines = this.article.lines
    article.mode = this.article.mode
    article.point = this.point
    article.sourceHeading = this.article.sourceHeading
    article.hits = this.article.hits
    article.selected = this.article.selected
    return article
  }

  private chooseResult(index: number, query: string): void {
    if (!this.origin) {
      if (this.loading || this.failure) {
        notify(this.getUIContext(), '请先加载当前章节')
        return
      }
      this.save()
      // Retain the chapter itself so returning also works after a network
      // outage. Repeated result taps must not replace this one bookmark.
      this.origin = { article: this.copyArticle(), heading: this.heading, cacheOnly: this.cacheOnly }
    }
    this.matchedChapters = this.finder.result?.matches.map((match: Match) => match.chapterIndex) ?? []
    if (this.loading || this.failure || this.chapter !== index) {
      this.load(index, query)
      return
    }
    if (!this.split()) this.panel = ''
    this.chrome = false
    this.cancelTranslation()
    this.cacheOnly = true
    this.searchText = query
    this.firstVisible = -1
    const article = this.copyArticle()
    article.mode = searchMode(this.preference.mode, true)
    article.hits = findHits(article.rows, query, article.sourceHeading)
    this.jump(article, article.hits.length ? 0 : -1)
  }

  private jump(article: Article, index: number): void {
    article.selected = index
    if (index >= 0) article.point = hitPoint(article.hits[index])
    this.article = article
    this.move(article.point, article.point.paragraph, '', index >= 0)
  }

  private nextChapter(delta: number): number {
    return nextHitChapter(this.matchedChapters, this.chapter, this.article.selected, this.article.hits.length, delta)
  }

  private step(delta: number): void {
    const next = this.nextChapter(delta)
    if (next < 0 || this.loading) return
    if (next === this.chapter) this.jump(this.copyArticle(), this.article.selected + delta)
    else this.load(next, this.searchText, false, delta < 0)
  }

  private returnToReading(): void {
    const origin = this.origin
    if (!origin) return
    this.revision++
    this.cancelTranslation()
    this.reading.tick(true)
    this.panel = ''
    this.chrome = false
    this.focus = false
    this.searchText = ''
    this.matchedChapters = []
    this.origin = null
    this.cacheOnly = origin.cacheOnly
    this.loading = false
    this.failure = ''
    this.preview = -1
    this.firstVisible = -1
    this.article = origin.article
    this.chapter = this.article.chapter
    this.heading = origin.heading
    this.point = this.article.point
    this.last = this.point.paragraph
    this.translated = this.article.lines.filter((line: string | null) => !!line).length
    this.translationFailure = ''
    this.move(this.point, this.last, '', false)
    this.interact()
  }

  private continueHere(): void {
    if (!this.origin || this.loading || this.failure || !this.article.rows.length) return
    this.origin = null
    this.panel = ''
    this.chrome = false
    this.closeMatches()
    this.pendingPosition.mark(this.chapter, this.article.rows, this.point, true)
    this.save()
  }

  private closeMatches(): void {
    this.searchText = ''
    this.matchedChapters = []
    const article = this.copyArticle()
    article.selected = -1
    article.hits = []
    this.article = article
    // Removing marks is not consent to translate this chapter.
  }

  // A changed article schedules a Surface reflow. Its visible range will
  // replace the old one before Translation can send another paid batch.
  private display(lines: (string | null)[], failure: string): boolean {
    this.translationFailure = failure
    const mode = searchMode(this.preference.mode, this.cacheOnly)
    if (this.article.mode === mode && this.article.lines.length === lines.length &&
      lines.every((line: string | null, i: number) => this.article.lines[i] === line)) return false
    if (this.held) {
      this.deferred = { lines: lines, failure: failure }
      return true
    }
    const article = this.copyArticle()
    article.lines = lines
    article.mode = mode
    this.article = article
    this.translated = lines.filter((line: string | null) => !!line).length
    return true
  }

  private startTranslation(): void {
    this.cancelTranslation()
    if (!this.ready || !this.active || this.editingModel || this.firstVisible < 0 || this.loading || this.failure || !this.article.rows.length) return
    if (this.preference.mode === 'original') {
      if (this.article.mode !== 'original') this.display([], '')
      return
    }
    this.translator = new Translation(this.book.id, this.chapter, this.article.rows, this.preference, this.offline,
      (lines: (string | null)[], error: string) => this.display(lines, error), this.cacheOnly)
    this.translator.focus(this.firstVisible, this.last)
  }

  private async loadMode(change?: Preference, clear: boolean = false, restart: boolean = false): Promise<void> {
    if (this.closed) return
    this.modeRequest.cancel()
    const signal = new Cancellation()
    this.modeRequest = signal
    this.cancelTranslation()
    this.ready = false
    this.translationFailure = ''
    this.savingMode = true
    const local = localPreference(this.book.id)
    const intent = change ?? (local.dirty ? local : undefined)
    const chapter = this.revision
    let failure = ''
    if (change?.mode === 'original') {
      this.preference = change
      this.display([], '')
    }
    try {
      const saved = clear ?
        await resetTranslations(this.book.id, this.preference,
          () => restart && this.active && this.revision === chapter, signal) :
        await preferences(this.book.id, signal, intent)
      if (signal.cancelled) return
      this.preference = saved
      this.offline = false
      remember(this.book.id, saved)
    } catch (error) {
      if (signal.cancelled) return
      this.offline = true
      if (change && (error as ApiError).status === 0 && (change.mode === 'original' || (local.cacheKey &&
        change.sourceLanguage === local.sourceLanguage && change.targetLanguage === local.targetLanguage))) {
        change.dirty = true
        this.preference = change
        remember(this.book.id, change)
      } else {
        this.preference = clear ? localPreference(this.book.id) : local
        if (clear || change || !local.cacheKey || (error as ApiError).status !== 0) {
          failure = (error as Error).message || '请检查翻译模型设置'
        }
      }
    } finally {
      if (!signal.cancelled) {
        this.savingMode = false
        this.ready = true
        this.startTranslation()
        if (failure) this.translationFailure = failure
      }
    }
  }

  private openModel(): void {
    this.cancelTranslation()
    this.reading.tick(true)
    this.editingModel = true
  }

  private closeModel(saved?: SavedModel | null): void {
    if (!this.editingModel || this.closed) return
    this.editingModel = false
    this.interact()
    if (saved === undefined) {
      this.startTranslation()
    } else if (saved === null) {
      this.loadMode(original(this.preference))
    } else {
      // A changed model can produce a different cache key even for the same
      // languages. Refresh the book profile before requesting another batch.
      if (!this.preference.cacheKey) remember(this.book.id, original(saved))
      this.loadMode(this.preference.mode === 'original' ? undefined : this.preference)
    }
  }

  private chooseMode(mode: string, from: string, to: string): void {
    const same = this.preference.sourceLanguage === from && this.preference.targetLanguage === to
    const intent: Preference = {
      mode: mode, sourceLanguage: from, targetLanguage: to, cacheKey: same ? this.preference.cacheKey : ''
    }
    if (mode === 'translated' && this.searchText) this.closeMatches()
    this.cacheOnly = false
    this.loadMode(intent)
  }

  private hover(): boolean {
    return tabletop(this.viewportHeight, this.hingeTop, this.hingeBottom)
  }

  private split(): boolean {
    return this.viewportWidth >= 740 && !this.hover()
  }

  private currentPanel(): string {
    if (!this.initialized) return ''
    const room = this.split() && (!this.settings.paged || this.viewportWidth >= 1040)
    return this.panel || (room && this.docked ? '目录' : '')
  }

  private back(): void {
    if (this.characterAt >= 0) this.characterAt = -1
    else if (this.editingModel) this.closeModel()
    else if (this.openingMark) {
      this.markRevision++
      this.openingMark = false
    } else if (this.toolIndex >= 0) this.toolIndex = -1
    else if (this.panel && (!this.split() || this.panel !== '搜索')) this.panel = ''
    else if (this.chrome) this.chrome = false
    else if (this.focus) this.focus = false
    else if (this.origin) this.returnToReading()
    else if (this.panel) this.panel = ''
    else this.exit()
  }

  private exit(): void {
    this.stop()
    this.onExit(this.latest, this.book)
  }

  private toggle(title: string): void {
    if (!this.initialized) return
    if (this.currentPanel() === title) {
      if (title === '目录') this.docked = false
      this.panel = ''
    } else {
      this.panel = title
      if (!this.split() && !this.hover()) this.chrome = false
      if (this.split() && this.focus) this.focus = false
    }
  }

  private toggleChrome(): void {
    if (this.panel && !this.split() && !this.hover()) {
      this.panel = ''
      this.chrome = false
    } else if (this.hover()) {
      this.focus = !this.focus
    } else {
      this.chrome = !this.chrome
      if (this.chrome && this.focus) this.focus = false
    }
  }

  private toggleNight(): void {
    this.settings = withNightToggle(this.settings)
  }

  private available(delta: number): boolean {
    const target = this.chapter + delta
    return delta === 0 || (!this.loading && target >= 0 && target < this.book.chapterCount)
  }

  private translateLabel(): string {
    if (this.preference.mode === 'bilingual') return '双语'
    if (this.preference.mode === 'translated') return '译文'
    return '翻译'
  }

  private showCompactSheet(): boolean {
    return !this.split() && !this.hover() && !!this.panel
  }

  @Builder
  private action(label: string, action: () => void, delta: number = 0) {
    Button(label, { type: ButtonType.Normal }).borderRadius(10)
      .fontSize(13).fontColor(this.paper.accent).fontWeight(FontWeight.Medium)
      .height(36).padding({ left: 8, right: 8 })
      .backgroundColor(this.currentPanel() === label ? this.paper.soft : Color.Transparent)
      .enabled(this.available(delta)).opacity(this.available(delta) ? 1 : 0.4).onClick(() => action())
  }

  @Builder
  private topIcon(icon: Resource, label: () => string, active: () => boolean, action: () => void) {
    Row() {
      Image(icon).width(20).height(20).fillColor(active() ? this.paper.accent : this.paper.ink)
    }.width(40).height(40).justifyContent(FlexAlign.Center).borderRadius(12)
      .backgroundColor(active() ? this.paper.soft : Color.Transparent)
      .accessibilityGroup(true).accessibilityText(label()).onClick(() => action())
  }

  @Builder
  private bottomTab(label: () => string, icon: () => Resource, active: () => boolean, action: () => void) {
    Column({ space: 3 }) {
      Image(icon()).width(21).height(21).fillColor(active() ? this.paper.accent : this.paper.ink)
      Text(label()).fontSize(11).fontWeight(active() ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(active() ? this.paper.accent : this.paper.muted)
    }.layoutWeight(1).height(52).justifyContent(FlexAlign.Center).borderRadius(12)
      .backgroundColor(active() ? this.paper.soft : Color.Transparent)
      .accessibilityGroup(true).accessibilityText(label()).onClick(() => action())
  }

  @Builder
  private bottomGlyphTab(label: string, glyph: string, active: () => boolean, action: () => void) {
    Column({ space: 3 }) {
      Text(glyph).fontSize(17).fontWeight(FontWeight.Bold).height(21)
        .fontColor(active() ? this.paper.accent : this.paper.ink)
      Text(label).fontSize(11).fontWeight(active() ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(active() ? this.paper.accent : this.paper.muted)
    }.layoutWeight(1).height(52).justifyContent(FlexAlign.Center).borderRadius(12)
      .backgroundColor(active() ? this.paper.soft : Color.Transparent)
      .accessibilityGroup(true).accessibilityText(label).onClick(() => action())
  }

  @Builder
  private panelContent(compact: boolean) {
    if ((compact ? this.panel : this.currentPanel()) === '目录') {
      NavigationPanel({ book: this.book, chapters: () => this.chapters(), current: this.chapter, paper: this.paper,
        finder: $finder, onChoose: (index: number) => {
          if (index !== this.chapter || this.failure) this.load(index)
          else if (!this.split()) this.panel = ''
        } })
    } else if ((compact ? this.panel : this.currentPanel()) === '搜索') {
      NavigationPanel({ book: this.book, search: true, current: this.chapter, paper: this.paper,
        finder: $finder, onChoose: (index: number, text: string) => this.chooseResult(index, text) })
    } else if (this.origin && (compact ? this.panel : this.currentPanel()) === '翻译') {
      Column({ space: 14 }) {
        Text('临时查阅只显示已有译文。选定阅读位置后，可以继续调整翻译。')
          .fontSize(14).lineHeight(22).fontColor(this.paper.ink)
        Row({ space: 10 }) {
          this.visitActions()
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(16)
    } else {
      Options({ paper: this.paper, preference: this.preference, settings: $settings,
        translating: (compact ? this.panel : this.currentPanel()) === '翻译',
        preview: false,
        maxScrollHeight: compact ? Math.max(240, Math.floor((this.viewportHeight || 720) * 0.56)) : 0,
        pending: this.savingMode, failure: this.translationFailure, cacheOnly: this.cacheOnly,
        progress: this.translated + ' / ' + this.article.rows.length,
        change: (mode: string, from: string, to: string) => this.chooseMode(mode, from, to),
        retry: () => this.loadMode(), editModel: () => this.openModel(),
        clear: (restart: boolean) => {
          if (restart) {
            if (this.preference.mode === 'translated' && this.searchText) this.closeMatches()
            this.cacheOnly = false
          }
          this.loadMode(undefined, true, restart)
        } })
    }
  }

  @Builder
  private sidebar() {
    Column() {
      Row() {
        Text(this.currentPanel()).fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.paper.ink).layoutWeight(1)
        this.action('关闭', () => this.toggle(this.currentPanel()))
      }.width('100%').height(52).padding({ left: 16, right: 10 })
      Column() {
        this.panelContent(false)
      }.width('100%').layoutWeight(1)
    }.width('100%').height('100%').backgroundColor(this.paper.panel)
  }

  @Builder
  private compactOverlay() {
    if (this.panel === '目录') {
      Stack({ alignContent: Alignment.Start }) {
        Row().width('100%').height('100%').backgroundColor('#55000000')
          .onClick(() => { this.panel = '' })
        Column() {
          Row() {
            Text('目录').fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.paper.ink).layoutWeight(1)
            this.action('关闭', () => { this.panel = '' })
          }.width('100%').height(52).padding({ left: 16, right: 10 })
          Column() {
            this.panelContent(true)
          }.width('100%').layoutWeight(1)
        }.width('84%').constraintSize({ maxWidth: 360 }).height('100%')
          .backgroundColor(this.paper.bg).borderRadius({ topRight: 20, bottomRight: 20 })
          .onClick(() => {})
      }.width('100%').height('100%')
    } else if (this.panel === '搜索') {
      Stack({ alignContent: Alignment.Bottom }) {
        Row().width('100%').height('100%').backgroundColor('#55000000')
          .onClick(() => { this.panel = '' })
        Column() {
          Row().width(36).height(4).borderRadius(2).backgroundColor(this.paper.line).margin({ top: 10, bottom: 2 })
          Row() {
            Text('书内搜索').fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.paper.ink).layoutWeight(1)
            this.action('关闭', () => { this.panel = '' })
          }.width('100%').height(46).padding({ left: 16, right: 10 })
          Column() {
            this.panelContent(true)
          }.width('100%').layoutWeight(1)
        }.width('100%').height('86%').constraintSize({ maxWidth: 560 })
          .backgroundColor(this.paper.bg).borderRadius({ topLeft: 22, topRight: 22 })
          .border({ width: { top: 1 }, color: this.paper.line })
          .onClick(() => {})
      }.width('100%').height('100%')
    } else {
      Stack({ alignContent: Alignment.Bottom }) {
        Row().width('100%').height('100%').backgroundColor('#14000000')
          .onClick(() => { this.panel = '' })
        Column() {
          Row().width(36).height(4).borderRadius(2).backgroundColor(this.paper.line).margin({ top: 10, bottom: 2 })
          Row() {
            Text(this.panel === '翻译' ? '阅读翻译' : '阅读排版')
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.paper.ink).layoutWeight(1)
            this.action('完成', () => { this.panel = '' })
          }.width('100%').height(40).padding({ left: 16, right: 10 })
          this.panelContent(true)
        }.width('100%').constraintSize({ maxWidth: 560 })
          .backgroundColor(this.paper.panel).borderRadius({ topLeft: 22, topRight: 22 })
          .border({ width: { top: 1 }, color: this.paper.line })
          .shadow({ radius: 18, color: '#26000000', offsetX: 0, offsetY: -3 })
          .onClick(() => {})
      }.width('100%').height('100%')
    }
  }

  private scrub(value: number, mode: SliderChangeMode): void {
    const target = Math.max(0, Math.min(Math.round(value), this.book.chapterCount - 1))
    if (mode === SliderChangeMode.Begin || mode === SliderChangeMode.Moving) {
      this.preview = target
      if (!this.directory) this.chapters().catch(() => {})
    } else {
      this.preview = -1
      if (!this.loading && target !== this.chapter) this.load(target)
    }
  }

  private bodyWidth(): number {
    return this.viewportWidth - (this.split() && !this.focus && this.currentPanel() ? 309 : 0)
  }

  @Builder
  private chapterSlider() {
    if (this.book.chapterCount > 1) {
      Row({ space: 6 }) {
        this.action('上一章', () => this.load(this.chapter - 1), -1)
        Slider({ value: this.preview < 0 ? this.chapter : this.preview, min: 0, max: this.book.chapterCount - 1, step: 1 })
          .layoutWeight(1).height(34).trackThickness(3).blockColor(this.paper.accent)
          .trackColor(this.paper.line).selectedColor(this.paper.accent).enabled(!this.loading)
          .accessibilityText('阅读进度，第 ' + (this.chapter + 1) + ' 章，共 ' + this.book.chapterCount + ' 章')
          .onChange((value: number, mode: SliderChangeMode) => this.scrub(value, mode))
          .onTouch((event: TouchEvent) => { if (event.type === TouchType.Cancel) this.preview = -1 })
        this.action('下一章', () => this.load(this.chapter + 1), 1)
      }.width('100%').height(40).padding({ left: 8, right: 8 })
    }
  }

  @Builder
  private bottomTabs() {
    Row({ space: 4 }) {
      this.bottomTab(() => '目录', () => $r('app.media.reader_toc'), () => this.currentPanel() === '目录',
        () => this.toggle('目录'))
      this.bottomTab(() => this.translateLabel(), () => $r('app.media.reader_translate'),
        () => this.currentPanel() === '翻译' || this.preference.mode !== 'original',
        () => this.toggle('翻译'))
      this.bottomTab(() => isNightPaper(this.settings) ? '日间' : '夜读',
        () => isNightPaper(this.settings) ? $r('app.media.reader_sun') : $r('app.media.reader_moon'),
        () => false, () => this.toggleNight())
      this.bottomGlyphTab('排版', 'Aa', () => this.currentPanel() === '排版', () => this.toggle('排版'))
    }.width('100%').padding({ left: 8, right: 8 })
  }

  @Builder
  private topBar() {
    Row({ space: 4 }) {
      this.topIcon($r('app.media.reader_back'), () => this.origin ? '回到原处' : '返回', () => false,
        () => this.origin ? this.returnToReading() : this.exit())
      Column({ space: 2 }) {
        Text((this.origin ? '临时查阅 · ' : '') + this.book.title)
          .fontColor(this.paper.muted).fontSize(12).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text() {
          if (this.searchText && !this.loading && !this.failure && this.article.sourceHeading) {
            ForEach(markedRuns(this.article.sourceHeading, -1, 0, this.article.hits, false), (run: MarkedRun) => {
              Span(run.text).textBackgroundStyle({ color: run.hit < 0 ? Color.Transparent :
                run.hit === this.article.selected ? this.paper.accent : this.paper.highlight })
                .fontColor(run.hit >= 0 && run.hit === this.article.selected ? this.paper.bg : this.paper.ink)
            })
          } else {
            Span(this.heading || '第 ' + (this.chapter + 1) + ' 章')
          }
        }.fontColor(this.paper.ink).fontSize(15).fontWeight(FontWeight.Medium)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding({ left: 2, right: 4 })
      this.topIcon($r('app.media.reader_search'), () => '书内搜索', () => this.currentPanel() === '搜索',
        () => this.toggle('搜索'))
      if (this.initialized) {
        OfflineButton({ book: this.book, paper: this.paper, compact: true })
      }
      this.topIcon($r('app.media.reader_people'), () => '人物关系', () => false, () => {
        this.chrome = false
        this.tools(this.point.paragraph, '', true)
      })
    }.width('100%').height(56).padding({ left: 6, right: 8 })
      .backgroundColor(this.paper.panel)
      .border({ width: { bottom: 1 }, color: this.paper.line })
      .shadow({ radius: 12, color: '#18000000', offsetX: 0, offsetY: 2 })
      .onClick(() => {})
  }

  @Builder
  private scrubBubble() {
    Column({ space: 2 }) {
      Text(this.titles[this.preview] || '第 ' + (this.preview + 1) + ' 章')
        .fontColor(this.paper.ink).fontSize(14).fontWeight(FontWeight.Medium)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      Text('第 ' + (this.preview + 1) + ' / ' + this.book.chapterCount + ' 章 · ' +
        bookPercent(this.preview, this.book.chapterCount, 0) + '%')
        .fontColor(this.paper.muted).fontSize(12)
    }.padding({ left: 16, right: 16, top: 8, bottom: 8 }).margin({ left: 20, right: 20, bottom: 8 })
      .constraintSize({ maxWidth: 420 }).borderRadius(14)
      .backgroundColor(this.paper.panel).border({ width: 1, color: this.paper.line })
      .shadow({ radius: 14, color: '#22000000', offsetX: 0, offsetY: 2 })
  }

  @Builder
  private bottomHud() {
    Column() {
      Column({ space: 4 }) {
        this.chapterSlider()
        this.bottomTabs()
      }.width('100%').constraintSize({ maxWidth: 620 })
    }.width('100%').padding({ top: 6, bottom: 10 })
      .backgroundColor(this.paper.panel)
      .border({ width: { top: 1 }, color: this.paper.line })
      .shadow({ radius: 16, color: '#20000000', offsetX: 0, offsetY: -2 })
      .onClick(() => {})
  }

  @Builder
  private statusLine() {
    Row({ space: 6 }) {
      if (this.preview >= 0 && (!this.chrome || this.hover())) {
        Text(this.titles[this.preview] || '第 ' + (this.preview + 1) + ' 章')
          .fontColor(this.paper.accent).fontSize(13).fontWeight(FontWeight.Medium)
          .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text((this.preview + 1) + ' / ' + this.book.chapterCount + ' · ' +
          bookPercent(this.preview, this.book.chapterCount, 0) + '%').fontColor(this.paper.accent).fontSize(12)
      } else {
        Text('全书 ' + this.percent + '%').fontColor(this.paper.muted).fontSize(12)
        Blank()
        if (this.preference.mode !== 'original') {
          Text(this.translationFailure ? '翻译暂停' : this.cacheOnly ? '仅已有译文' : '已译 ' + this.translated + ' 段')
            .fontColor(this.paper.accent).fontSize(12).onClick(() => {
              this.chrome = false
              this.panel = '翻译'
            })
          if (this.translationFailure && !this.origin) {
            Button('重试', { type: ButtonType.Normal }).height(24).borderRadius(8)
              .padding({ left: 8, right: 8 }).fontSize(11)
              .backgroundColor(this.paper.soft).fontColor(this.paper.accent)
              .enabled(!this.savingMode).onClick(() => this.loadMode())
          }
        }
        Blank()
        Text(this.location).fontColor(this.paper.muted).fontSize(12)
      }
    }.width('100%').constraintSize({ maxWidth: 760 }).height(28)
      .padding({ left: 16, right: 16 })
      .backgroundColor(this.preview >= 0 && (!this.chrome || this.hover()) ? this.paper.soft : Color.Transparent)
  }

  @Builder
  private hitButton(label: string, delta: number) {
    Button(label, { type: ButtonType.Normal }).borderRadius(10)
      .fontColor(this.paper.accent).backgroundColor(this.paper.soft)
      .fontSize(13).height(34).padding({ left: 8, right: 8 })
      .constraintSize({ minWidth: 34 })
      .enabled(this.nextChapter(delta) >= 0).opacity(this.nextChapter(delta) >= 0 ? 1 : 0.4)
      .accessibilityText(delta < 0 ? '上一处' : '下一处').onClick(() => this.step(delta))
  }

  @Builder
  private visitActions() {
    Button('回到原处', { type: ButtonType.Normal }).borderRadius(10).fontSize(13).height(34).padding({ left: 9, right: 9 })
      .backgroundColor(this.paper.soft).fontColor(this.paper.accent)
      .onClick(() => this.returnToReading())
    Button('从这里继续', { type: ButtonType.Normal }).borderRadius(10).fontSize(13).height(34).padding({ left: 9, right: 9 })
      .backgroundColor(this.paper.accent).fontColor(this.paper.bg)
      .enabled(!this.loading && !this.failure && !!this.article.rows.length)
      .onClick(() => this.continueHere())
  }

  @Builder
  private hitBar() {
    Row({ space: 4 }) {
      if (this.searchText && !this.loading && !this.failure) {
        Text((this.bodyWidth() >= 350 ? '本章 ' : '') + (this.article.selected + 1) + '/' + this.article.hits.length)
          .layoutWeight(1).fontSize(13).maxLines(1).fontColor(this.paper.muted)
        this.hitButton(this.bodyWidth() >= 408 ? '上一处' : '‹', -1)
        this.hitButton(this.bodyWidth() >= 408 ? '下一处' : '›', 1)
      } else {
        Text('临时查阅').layoutWeight(1).fontSize(13).fontColor(this.paper.muted)
      }
      this.visitActions()
    }.height(44).width('100%').constraintSize({ maxWidth: 620 }).padding({ left: 10, right: 8 })
      .borderRadius(14).backgroundColor(this.paper.panel)
      .border({ width: 1, color: this.paper.line })
      .shadow({ radius: 12, color: '#18000000', offsetX: 0, offsetY: 2 })
  }

  @Builder
  private screenButton(delta: number) {
    Button(delta < 0 ? '上一屏' : '下一屏', { type: ButtonType.Normal })
      .layoutWeight(1).height(56).borderRadius(16).fontSize(17).fontWeight(FontWeight.Medium)
      .fontColor(delta < 0 ? this.paper.accent : this.paper.bg)
      .backgroundColor(delta < 0 ? this.paper.soft : this.paper.accent)
      .enabled(!this.loading && !this.failure)
      .onClick(() => { this.turnSignal = (Math.abs(this.turnSignal) + 1) * delta })
  }

  @Builder
  private lowerScreen() {
    Column() {
      if (this.panel && !this.focus) {
        this.sidebar()
      } else {
        Scroll() {
          Column({ space: 10 }) {
            if (this.origin) {
              Row() {
                this.hitBar()
              }.width('100%').padding({ left: 12, right: 12 }).justifyContent(FlexAlign.Center)
            }
            this.statusLine()
            Row({ space: 14 }) {
              this.screenButton(-1)
              this.screenButton(1)
            }.width('100%').padding({ left: 16, right: 16 })
            if (!this.focus) {
              this.chapterSlider()
              this.bottomTabs()
              Row({ space: 8 }) {
                this.action('返回', () => this.origin ? this.returnToReading() : this.exit())
                this.action('搜索', () => this.toggle('搜索'))
                if (this.initialized) {
                  OfflineButton({ book: this.book, paper: this.paper })
                }
                this.action('人物', () => this.tools(this.point.paragraph, '', true))
              }.width('100%').justifyContent(FlexAlign.SpaceEvenly)
            }
          }.width('100%').constraintSize({ maxWidth: 620 }).padding({ top: 8, bottom: 10 })
        }.width('100%').height('100%')
      }
    }.width('100%').layoutWeight(1)
  }

  @Builder
  private readingCanvas() {
    Column() {
      if (this.loading) {
        LoadingProgress().width(40).color(this.paper.accent)
      } else if (this.failure) {
        Text(this.failure).fontColor(this.paper.muted).padding(16)
        this.action('重新加载', () => this.load(this.chapter, this.searchText, this.resume, this.enterAtEnd))
      } else if (!this.article.rows.length) {
        Text('本章暂无正文').fontColor(this.paper.muted)
      } else {
        Surface({ article: this.article, style: this.settings, paper: this.paper,
          turnSignal: this.turnSignal, onGesture: (active: boolean) => this.holdTranslations(active),
          previous: this.chapter > 0, next: this.chapter + 1 < this.book.chapterCount,
          onTurn: (delta: number, end: boolean) => {
            if (!this.loading && this.available(delta)) this.load(this.chapter + delta, '', false, end)
          },
          onMove: (point: Anchor, last: number, page: string, user: boolean, first: number) =>
            this.move(point, last, page, user, first),
          onTools: (index: number, word: string) => this.tools(index, word),
          onFocusMode: () => this.toggleChrome() })
      }
    }.layoutWeight(1).width('100%')
      .constraintSize({ maxWidth: readingWidth(this.settings.paged, this.settings.font, this.settings.margin,
        this.bodyWidth() > this.viewportHeight || this.hover()) })
      .justifyContent(FlexAlign.Center)
      .padding({ left: this.settings.margin, right: this.settings.margin, top: 14, bottom: 8 })
  }

  @Builder
  private body() {
    if (this.hover()) {
      Column() {
        Column() {
          this.readingCanvas()
        }.width('100%').height(this.hingeTop)
        Column().height(this.hingeBottom - this.hingeTop).width('100%')
        this.lowerScreen()
      }.width('100%').height('100%')
    } else {
      Stack() {
        Column() {
          this.readingCanvas()
          this.statusLine()
        }.width('100%').height('100%')

        if ((this.chrome || this.loading || !!this.failure) && !this.showCompactSheet()) {
          Column() {
            this.topBar()
          }.width('100%').height('100%').justifyContent(FlexAlign.Start).hitTestBehavior(HitTestMode.None)
        }

        if (((this.chrome && !this.showCompactSheet()) || (this.origin && !this.showCompactSheet())) && !this.loading) {
          Column() {
            if (this.preview >= 0 && this.chrome) {
              this.scrubBubble()
            }
            if (this.origin) {
              Row() {
                this.hitBar()
              }.width('100%').padding({ left: 12, right: 12, bottom: this.chrome ? 8 : 34 })
                .justifyContent(FlexAlign.Center)
            }
            if (this.chrome) {
              this.bottomHud()
            }
          }.width('100%').height('100%').justifyContent(FlexAlign.End).hitTestBehavior(HitTestMode.None)
        }
      }.width('100%').height('100%')
    }
  }

  build() {
    Stack() {
      Row() {
        if (this.split() && !this.focus && this.currentPanel()) {
          Column() {
            this.sidebar()
          }.width(308).height('100%')
          Divider().vertical(true).color(this.paper.line)
        }
        Column() {
          this.body()
        }.layoutWeight(1).height('100%')
      }.height('100%').width('100%')
      if (this.showCompactSheet()) {
        this.compactOverlay()
      }
      if (this.characterAt >= 0) {
        Characters({ book: this.book, chapterIndex: this.chapter, paragraphIndex: this.characterAt,
          onClose: () => { this.characterAt = -1 } })
      } else if (this.editingModel) {
        TranslationSettings({ onClose: () => this.closeModel(),
          onSaved: (saved: SavedModel | null) => this.closeModel(saved) })
      } else if (this.openingMark) {
        Column({ space: 12 }) {
          LoadingProgress().width(36).color(this.paper.accent)
          Text('正在同步阅读位置').fontColor(this.paper.ink).fontSize(15)
          this.action('取消', () => this.back())
        }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.paper.bg)
      } else if (this.toolIndex >= 0) {
        ReaderTools({ book: this.book, chapterIndex: this.chapter, paragraphIndex: this.toolIndex,
          text: this.article.rows[this.toolIndex], word: this.word, onClose: () => { this.toolIndex = -1 } })
      }
    }.width('100%').height('100%').backgroundColor(this.paper.bg)
      .expandSafeArea([SafeAreaType.SYSTEM, SafeAreaType.CUTOUT], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      .onAreaChange((_old: Area, next: Area) => {
        this.viewportWidth = Math.floor(Number(next.width))
        this.viewportHeight = Math.floor(Number(next.height))
      })
      .onTouch((event: TouchEvent) => {
        if (event.type === TouchType.Down) this.interact()
      })
  }

  private styleChanged(): void {
    this.paper = papers[this.settings.paper] ?? papers[0]
    folio.write('reader-style', JSON.stringify(this.settings))
    this.keepAwake()
    this.paintPaper()
  }

  private paintPaper(): void {
    try {
      const context = this.getUIContext().getHostContext()
      if (!context || this.closed) return
      paintWindow(context, {
        background: this.paper.bg,
        ink: this.paper.ink,
        lightIcons: isNightPaper(this.settings)
      })
    } catch (_) {}
  }

  private paintShelf(): void {
    try {
      const context = this.getUIContext().getHostContext()
      if (!context) return
      paintWindow(context, themeChrome(context, Number(folio.read('theme', '0'))))
    } catch (_) {}
  }
}
