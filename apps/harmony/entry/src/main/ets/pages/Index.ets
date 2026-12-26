import { notify } from '../components/Feedback'
import { common } from '@kit.AbilityKit'
import { checkBookId } from '../data/Rules'
import { Cancellation, folio } from '../data/Folio'
import { Book, Progress, User } from '../data/Models'
import { Characters } from '../features/Characters'
import { Discover } from '../features/Discover'
import { TextImport } from '../features/TextImport'
import { Statistics } from '../features/Statistics'
import { TranslationSettings } from '../features/TranslationSettings'
import { Reader } from '../reader/Reader'
import { flushSessions } from '../reader/Activity'
import { Account, applyTheme } from './Account'
import { Login } from './Login'
import { Shelf } from './Shelf'

const TABS: string[] = ['书架', '找书', '我的']

@Entry
@Component
struct Index {
  @StorageProp('active') @Watch('foreground') active: boolean = true
  @State ready: boolean = false
  @State user: User | null = null
  @State tab: number = 0
  @State pane: string = ''
  @State panel: string = ''
  @State sidebar: boolean = false
  @State split: boolean = false
  @State opened: Book | null = null
  @State opening: boolean = false
  private lookup?: Cancellation
  @State finished: Book | null = null
  @State characters: Book | null = null
  @State backSignal: number = 0
  @State revision: number = 0
  @State failure: string = ''

  aboutToAppear(): void {
    this.boot()
  }

  private async boot(): Promise<void> {
    this.failure = ''
    this.ready = false
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext
      const user = await folio.init(context)
      if (user) {
        this.enter(user)
        this.refreshProfile(user)
      }
    } catch (error) {
      this.failure = (error as Error).message || '无法打开本地书库'
    } finally {
      this.ready = true
    }
  }

  private async refreshProfile(owner: User): Promise<void> {
    try {
      const user = await folio.refreshProfile()
      if (owner === folio.user && this.user?.id === user.id) this.user = user
    } catch (_) {
      // Keep the locally authenticated profile available on an offline start.
    }
  }

  private enter(user: User): void {
    AppStorage.setOrCreate('loginCallback', '')
    this.user = user
    folio.sync().catch(() => {})
    applyTheme(this.getUIContext(), Number(folio.read('theme', '0')))
    flushSessions()
  }

  private foreground(): void {
    if (this.active && this.user && !this.opened) {
      folio.sync().catch(() => {})
      flushSessions()
      if (!this.pane && !this.characters && this.tab === 0) this.revision++
    }
  }

  private async logout(): Promise<void> {
    try {
      await folio.logout()
      this.user = null
      this.tab = 0
      this.finished = null
      this.opened = null
      this.characters = null
      this.pane = ''
      this.panel = ''
      AppStorage.setOrCreate('loginCallback', '')
      applyTheme(this.getUIContext(), 0)
    } catch {
      notify(this.getUIContext(), '无法清理本机凭据，请解锁后重试')
    }
  }

  private cancelOpen(): void {
    this.lookup?.cancel()
    this.lookup = undefined
    this.opening = false
  }

  aboutToDisappear(): void {
    this.cancelOpen()
  }

  private async readById(id: string): Promise<void> {
    if (this.opening || this.opened) return
    const request = new Cancellation()
    this.lookup = request
    this.opening = true
    try {
      const local = folio.offlineBooks().find((book: Book) => book.id === id)
      const book = local ?? await folio.request<Book>('/api/books/' + checkBookId(id), 'GET', undefined, request)
      if (request.cancelled || !this.active) return
      if (book.userId !== this.user?.id || book.id !== id) throw new Error('无法打开这本书')
      this.opened = book
    } catch (error) {
      if (!request.cancelled) notify(this.getUIContext(), (error as Error).message || '无法打开这本书')
    } finally {
      if (this.lookup === request) {
        this.lookup = undefined
        this.opening = false
      }
    }
  }

  private exitReader(progress: Progress | null, edition: Book): void {
    if (this.opened && progress) {
      const book = JSON.parse(JSON.stringify(edition)) as Book
      book.readingProgress = progress
      this.finished = book
    }
    this.opened = null
  }

  onBackPress(): boolean {
    if (this.opening) this.cancelOpen()
    else if (this.opened) this.backSignal++
    else if (this.characters) this.characters = null
    else if (this.panel) this.panel = ''
    else if (this.pane === 'edit') this.pane = 'detail'
    else if (this.pane) this.pane = ''
    else if (this.tab !== 0) this.selectTab(0)
    else return false
    return true
  }

  private selectTab(index: number): void {
    if (index === 0) this.revision++
    this.tab = index
    this.pane = ''
    this.panel = ''
  }

  @Builder
  private tabItem(index: number) {
    Column({ space: 3 }) {
      Image(index === 0 ? $r('app.media.shelf') : index === 1 ? $r('app.media.discover') : $r('app.media.account'))
        .width(24).height(24).fillColor(this.tab === index ? $r('app.color.accent') : $r('app.color.muted'))
      Text(TABS[index]).fontSize(13).fontWeight(this.tab === index ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.tab === index ? $r('app.color.accent') : $r('app.color.muted'))
    }.width(74).height(55).justifyContent(FlexAlign.Center).borderRadius(17)
      .backgroundColor(this.tab === index ? $r('app.color.soft') : Color.Transparent)
      .accessibilityGroup(true).accessibilityText(TABS[index]).onClick(() => this.selectTab(index))
  }

  @Builder
  private home() {
    Row() {
      if (this.sidebar && !this.panel && this.pane !== 'edit') {
        Column({ space: 16 }) {
          this.tabItem(0)
          this.tabItem(1)
          this.tabItem(2)
        }.padding({ top: 18 }).width(92).height('100%').backgroundColor($r('app.color.card'))
      }
      Column() {
        Stack() {
          Shelf({ pane: this.$pane, revision: this.revision, finished: this.finished,
            onRead: (book: Book) => { this.opened = book },
            onCharacters: (book: Book) => { this.characters = book },
            onLogout: () => this.logout()
          }).visibility(this.tab === 0 ? Visibility.Visible : Visibility.None)
          Discover({ active: this.active && this.tab === 1 && !this.opened && !this.panel,
            onUpload: () => { this.panel = 'upload' },
            onRead: (id: string) => this.readById(id) })
            .visibility(this.tab === 1 ? Visibility.Visible : Visibility.None)
          if (this.tab === 2 && this.user) {
            Account({ user: this.user, panel: this.$panel, onLogout: () => this.logout(),
              onClear: () => { this.revision++ } })
          }
        }.layoutWeight(1).width('100%')
        if (!this.sidebar && !this.panel && (!this.pane || (this.split && this.pane === 'detail'))) {
          Row() {
            this.tabItem(0)
            this.tabItem(1)
            this.tabItem(2)
          }.width('100%').height(68).justifyContent(FlexAlign.SpaceEvenly).backgroundColor($r('app.color.card'))
        }
      }.layoutWeight(1).height('100%')
    }.height('100%').width('100%')
      .visibility(this.opened || this.characters || this.panel === 'stats' || this.panel === 'translation' || this.panel === 'upload'
        ? Visibility.Hidden : Visibility.Visible)
  }

  build() {
    Stack() {
      if (!this.ready) {
        LoadingProgress().width(44).height(44).color($r('app.color.accent'))
      } else if (this.failure) {
        Column({ space: 12 }) {
          Text(this.failure).fontColor($r('app.color.ink'))
          Button('重试').onClick(() => this.boot())
          Button('重新登录').onClick(() => { this.failure = '' })
        }.padding(20)
      } else if (!this.user) {
        Login({ onLogin: (user: User) => this.enter(user) })
      } else {
        this.home()
        if (this.opened) {
          Reader({ book: this.opened, active: this.active, backSignal: this.backSignal,
            onExit: (progress: Progress | null, edition: Book) => this.exitReader(progress, edition) })
        } else if (this.characters) {
          Characters({ book: this.characters, onClose: () => this.characters = null })
        } else if (this.panel === 'upload') {
          TextImport({ onClose: () => this.panel = '', onImported: (book: Book) => {
            this.selectTab(0)
            notify(this.getUIContext(), '《' + book.title + '》已加入书架')
          } })
        } else if (this.panel === 'stats') {
          Statistics({ onRead: (id: string) => this.readById(id), onClose: () => this.panel = '' })
        } else if (this.panel === 'translation') {
          TranslationSettings({ onClose: () => this.panel = '' })
        }
        if (this.opening) {
          Column({ space: 14 }) {
            LoadingProgress().width(36).height(36).color($r('app.color.accent'))
            Text('正在打开书籍').fontSize(15).fontColor($r('app.color.muted'))
            Button('取消').fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
              .onClick(() => this.cancelOpen())
          }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor($r('app.color.canvas'))
            .hitTestBehavior(HitTestMode.Block)
        }
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.canvas'))
      .onAreaChange((_, area) => {
        this.split = Number(area.width) >= 680
        this.sidebar = Number(area.width) >= 960 && Number(area.height) >= 420
      })
  }
}
