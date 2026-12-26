import { notify } from '../components/Feedback'
import { ConfigurationConstant } from '@kit.AbilityKit'
import { util } from '@kit.ArkTS'
import { folio } from '../data/Folio'
import { User } from '../data/Models'
import { bytes } from '../components/Library'
import { Chooser, confirmRemoval, FeatureBar } from '../features/FeatureUI'
import { Options } from '../reader/Options'
import { papers, Typesetting } from '../reader/Paper'
import { original } from '../reader/Translation'

export function applyTheme(ui: UIContext, index: number): void {
  const modes = [ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET, ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT,
    ConfigurationConstant.ColorMode.COLOR_MODE_DARK]
  try {
    ui.getHostContext()?.getApplicationContext().setColorMode(modes[index] ?? modes[0])
  } catch {
    // Preserve access to the library when the system owns the color mode.
  }
}

@Component
export struct Account {
  @Require @Prop user: User
  @Link panel: string
  onLogout: () => void = () => {}
  onClear: () => void = () => {}
  @State themeIndex: number = 0
  @State quota: string = ''
  @State licenseText: string = ''
  @State @Watch('persist') settings: Typesetting = new Typesetting()

  aboutToAppear(): void {
    this.themeIndex = Number(folio.read('theme', '0'))
    this.refreshCache()
    try {
      const raw = folio.read('reader-style')
      if (raw) this.settings = JSON.parse(raw) as Typesetting
    } catch {}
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
          Options({ settings: this.$settings, paper: papers[this.settings.paper], preference: original() })
        }.layoutWeight(1).width('100%').backgroundColor(papers[this.settings.paper].bg)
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
            this.item('清理离线缓存', '', () => {
              confirmRemoval(this.getUIContext(), '清理本机的离线书籍、已读和预加载章节、译文、人物和统计缓存？云端内容及本机阅读进度会保留。',
                () => this.clear())
            })
            this.item('Folio  0.1.0', '查看 ECDICT 离线词典许可', () => this.license())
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
