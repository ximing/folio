import { notify } from '../components/Feedback'
import { bundleManager, common, ConfigurationConstant } from '@kit.AbilityKit'
import { updateManager } from '@kit.AppGalleryKit'
import { util } from '@kit.ArkTS'
import { DownloadState, folio } from '../data/Folio'
import { User } from '../data/Models'
import { bytes } from '../components/Library'
import { Chooser, confirmRemoval, FeatureBar } from '../features/FeatureUI'
import { Options } from '../reader/Options'
import { papers, readTypesetting, Typesetting } from '../reader/Paper'
import { paintWindow, themeChrome } from '../system/Chrome'
import { original } from '../reader/Translation'

export function applyTheme(ui: UIContext, index: number): void {
  const modes = [ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET, ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT,
    ConfigurationConstant.ColorMode.COLOR_MODE_DARK]
  const context = ui.getHostContext()
  try {
    context?.getApplicationContext().setColorMode(modes[index] ?? modes[0])
  } catch {
    // Preserve access to the library when the system owns the color mode.
  }
  if (context) paintWindow(context, themeChrome(context, index))
}

@Component
export struct Account {
  @Require @Prop user: User
  @Link panel: string
  onLogout: () => void = () => {}
  onClear: () => void = () => {}
  @State themeIndex: number = 0
  @State quota: string = ''
  @State tasks: DownloadState[] = []
  @State version: string = ''
  @State checking: boolean = false
  private unsubscribe?: () => void
  private checkId: number = 0
  private timeout: number = -1
  @State licenseText: string = ''
  @State @Watch('persist') settings: Typesetting = new Typesetting()

  aboutToAppear(): void {
    this.themeIndex = Number(folio.read('theme', '0'))
    this.unsubscribe = folio.subscribeDownloads((tasks: DownloadState[], changed: boolean) => {
      if (changed) this.refreshCache()
      this.tasks = tasks
    })
    try {
      this.version = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName
    } catch (_) {}
    this.settings = readTypesetting(folio.read('reader-style'))
  }

  aboutToDisappear(): void {
    this.unsubscribe?.()
    this.checkId++
    clearTimeout(this.timeout)
  }

  private async toggleDownload(task: DownloadState): Promise<void> {
    try {
      if (task.paused) await folio.resumeDownload(task.bookId)
      else await folio.pauseDownload(task.bookId)
    } catch (error) {
      if (this.unsubscribe) notify(this.getUIContext(), (error as Error).message)
    }
  }

  private async checkUpdate(): Promise<void> {
    if (this.checking) return
    const ui = this.getUIContext()
    const context = ui.getHostContext() as common.UIAbilityContext
    if (!context || !canIUse('SystemCapability.AppGalleryService.Distribution.Update')) {
      notify(ui, '此设备暂不支持应用市场更新')
      return
    }
    const id = ++this.checkId
    this.checking = true
    this.timeout = setTimeout(() => {
      this.checkId++
      this.checking = false
      notify(ui, '检查超时，请稍后重试')
    }, 15000)
    try {
      const result = await updateManager.checkAppUpdate(context)
      if (id !== this.checkId) return
      clearTimeout(this.timeout)
      if (result.updateAvailable === updateManager.UpdateAvailableCode.LATER_VERSION_EXIST) {
        const status = await updateManager.showUpdateDialog(context)
        if (id === this.checkId && status !== updateManager.ShowUpdateResultCode.SHOW_DIALOG_SUCCESS) {
          notify(ui, '无法打开更新提示，请前往应用市场查看')
        }
      } else {
        notify(ui, '应用市场暂无可用更新')
      }
    } catch (_) {
      if (id === this.checkId) notify(ui, '暂时无法检查更新，请确认网络和应用市场状态')
    } finally {
      if (id === this.checkId) {
        clearTimeout(this.timeout)
        this.checking = false
      }
    }
  }

  private persist(): void {
    folio.write('reader-style', JSON.stringify(this.settings))
  }

  private refreshCache(): void {
    const books = folio.offlineBooks()
    let total = 0
    for (const book of books) total += book.fileSizeBytes
    this.quota = books.length + ' 本，正文 ' + bytes(total)
  }

  private async clear(): Promise<void> {
    try {
      await folio.clear()
      this.refreshCache()
      this.onClear()
    } catch {
      notify(this.getUIContext(), '无法清理缓存，请稍后再试')
    }
  }

  private async license(): Promise<void> {
    try {
      const manager = this.getUIContext().getHostContext()!.resourceManager
      const raw = await manager.getRawFileContent('dictionary/LICENSE.txt')
      this.licenseText = util.TextDecoder.create('utf-8').decodeToString(raw)
      this.panel = 'license'
    } catch {
      notify(this.getUIContext(), '无法加载许可文件')
    }
  }

  @Builder
  private item(title: string, hint: string, action: () => void) {
    Row({ space: 12 }) {
      Column({ space: 6 }) {
        Text(title).fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
        Text(hint || this.quota).fontSize(14).fontColor($r('app.color.muted')).lineHeight(20)
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      Text('›').fontSize(23).fontColor($r('app.color.muted'))
    }.padding(18).backgroundColor($r('app.color.card')).borderRadius(16).width('100%').onClick(action)
  }

  build() {
    Column() {
      if (this.panel === 'preferences') {
        FeatureBar({ title: '阅读偏好', onClose: () => this.panel = '' })
        Column() {
          Options({ settings: this.$settings, paper: papers[this.settings.paper] ?? papers[0], preference: original(), preview: true })
        }.layoutWeight(1).width('100%').backgroundColor((papers[this.settings.paper] ?? papers[0]).bg)
      } else if (this.panel === 'license') {
        FeatureBar({ title: 'ECDICT 许可', onClose: () => this.panel = '' })
        Scroll() {
          Text(this.licenseText).fontSize(15).fontColor($r('app.color.ink')).lineHeight(23).padding(20)
        }.layoutWeight(1)
      } else {
        Scroll() {
          Column({ space: 12 }) {
            Text('个人设置').fontSize(26).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
            Row({ space: 14 }) {
              Text((this.user.displayName || this.user.email).substring(0, 1).toUpperCase())
                .fontSize(26).width(56).height(56).textAlign(TextAlign.Center).borderRadius(28)
                .fontColor($r('app.color.on_accent')).backgroundColor($r('app.color.accent'))
              Column({ space: 5 }) {
                Text(this.user.displayName || this.user.email).fontWeight(FontWeight.Medium).fontSize(18)
                  .fontColor($r('app.color.ink')).maxLines(2)
                if (this.user.displayName) {
                  Text(this.user.email).fontSize(14).fontColor($r('app.color.muted'))
                }
                Text(folio.baseUrl).fontSize(14).fontColor($r('app.color.muted'))
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            }.padding({ top: 12, bottom: 12 }).width('100%')
            this.item('我的阅读', '阅读统计、日历和年度报告', () => this.panel = 'stats')
            Row() {
              Text('应用外观').layoutWeight(1).fontColor($r('app.color.ink')).fontSize(17)
              Chooser({ options: ['跟随系统', '浅色', '深色'], index: this.themeIndex, onPick: i => {
                this.themeIndex = i
                folio.write('theme', i.toString())
                applyTheme(this.getUIContext(), i)
              } })
            }.width('100%').backgroundColor($r('app.color.card')).padding(16).borderRadius(16)
            this.item('阅读偏好', '翻页方式、纸张、字号和屏幕常亮', () => this.panel = 'preferences')
            this.item('翻译模型', '管理服务商与密钥，试译示例句', () => this.panel = 'translation')
            if (this.tasks.length) {
              Column({ space: 12 }) {
                Text('正在缓存  ·  ' + this.tasks.length + ' 本').fontColor($r('app.color.ink')).fontSize(16)
                ForEach(this.tasks, (task: DownloadState) => {
                  Row({ space: 8 }) {
                    Column({ space: 6 }) {
                      Text(task.title).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                        .fontColor($r('app.color.ink')).fontSize(15)
                      Progress({ value: task.percent, total: 100, type: ProgressType.Linear })
                        .color($r('app.color.accent')).backgroundColor($r('app.color.soft'))
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    Text(task.percent + '%').fontColor($r('app.color.muted')).fontSize(13)
                    Button(task.paused ? '继续' : '暂停').fontSize(14).fontColor($r('app.color.accent'))
                      .height(36).padding({ left: 6, right: 6 }).backgroundColor($r('app.color.soft'))
                      .accessibilityText((task.paused ? '继续下载' : '暂停下载') + task.title)
                      .onClick(() => this.toggleDownload(task))
                    Button('取消').fontSize(14).height(34).backgroundColor($r('app.color.soft'))
                      .fontColor($r('app.color.accent')).onClick(() => folio.cancelDownload(task.bookId))
                  }.width('100%')
                })
              }.width('100%').padding(16).alignItems(HorizontalAlign.Start)
                .backgroundColor($r('app.color.card')).borderRadius(16)
            }
            this.item('清理离线缓存', '', () => {
              confirmRemoval(this.getUIContext(), (this.tasks.length ? '将取消正在进行的下载。' : '') + '清理本机的离线书籍、已读和预加载章节、译文、人物和统计缓存？云端内容及本机阅读进度会保留。',
                () => this.clear())
            })
            this.item(this.checking ? '正在检查更新…' : '检查更新', 'Folio  ' + this.version + '  ·  华为应用市场',
              () => this.checkUpdate())
            this.item('开源许可', 'ECDICT 离线词典', () => this.license())
            Button('退出登录').width('100%').height(48).fontColor($r('app.color.danger'))
              .backgroundColor($r('app.color.card')).onClick(() => {
                this.getUIContext().showAlertDialog({
                  title: '退出登录？', message: '本机缓存仅在重新登录同一账号后可用。',
                  primaryButton: { value: '取消', action: () => {} },
                  secondaryButton: { value: '退出', action: this.onLogout }
                })
              })
          }.padding(18).alignItems(HorizontalAlign.Start).width('100%')
        }.height('100%').width('100%').align(Alignment.Top)
      }
    }.width('100%').constraintSize({ maxWidth: 680 }).height('100%')
  }
}
