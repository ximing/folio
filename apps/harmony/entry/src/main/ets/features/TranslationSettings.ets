import { Cancellation, folio } from '../data/Folio'
import { Chooser, FeatureBar, confirmRemoval } from './FeatureUI'
import { SavedModel, keepKey, languageIds, languageNames, modelInput, providerIds, providerNames } from './ModelForm'

const PATH = '/api/me/translation'

interface Trial {
  translation: string
}

@Component
export struct TranslationSettings {
  onClose: () => void = () => {}
  onSaved: (model: SavedModel | null) => void = () => {}
  private signal: Cancellation = new Cancellation()
  @State private model: string = ''
  @State private provider: number = 0
  @State private baseUrl: string = ''
  @State private keyText: string = ''
  @State private source: number = 0
  @State private target: number = 1
  @State private params: string = '{}'
  @State private saved: SavedModel | null = null
  @State private busy: boolean = false
  @State private ready: boolean = false
  @State private error: string = ''
  @State private message: string = ''

  aboutToAppear(): void {
    this.sync('load')
  }

  aboutToDisappear(): void {
    this.signal.cancel()
    this.keyText = ''
  }

  private apply(model: SavedModel | null): void {
    this.ready = true
    this.saved = model
    this.provider = providerIds.indexOf(model?.providerId ?? 'openai')
    this.model = model?.model ?? ''
    this.baseUrl = model?.baseUrl ?? ''
    this.source = languageIds.indexOf(model?.sourceLanguage ?? 'zh')
    this.target = languageIds.indexOf(model?.targetLanguage ?? 'en')
    this.keyText = ''
    this.params = model ? JSON.stringify(model.parameters) : '{}'
  }

  private async sync(action: string): Promise<void> {
    if (this.busy || this.signal.cancelled) return
    this.busy = true
    this.error = ''
    this.message = ''
    try {
      if (action === 'load') {
        const saved = await folio.request<SavedModel | null>(PATH, 'GET', undefined, this.signal)
        if (!this.signal.cancelled) this.apply(saved)
      } else if (action === 'delete') {
        await folio.request<void>(PATH, 'DELETE', undefined, this.signal)
        if (this.signal.cancelled) return
        this.apply(null)
        this.message = '已删除翻译配置'
        this.onSaved(null)
      } else {
        const input = modelInput(this.saved, providerIds[this.provider], this.model, this.baseUrl,
          this.keyText, languageIds[this.source], languageIds[this.target], this.params)
        if (action === 'test') {
          const trial = await folio.request<Trial>(PATH + '/test', 'POST', input, this.signal)
          if (this.signal.cancelled) return
          this.message = '试译结果  ' + trial.translation
        } else {
          const saved = await folio.request<SavedModel>(PATH, 'PUT', input, this.signal)
          if (this.signal.cancelled) return
          this.apply(saved)
          this.message = '已保存，可在阅读时开启翻译'
          this.onSaved(saved)
        }
      }
    } catch (e) {
      if (!this.signal.cancelled) this.error = (e as Error).message
    } finally {
      if (!this.signal.cancelled) this.busy = false
    }
  }

  @Builder
  private label(name: string) {
    Text(name).fontColor($r('app.color.ink')).fontSize(15).fontWeight(FontWeight.Medium)
  }

  @Builder
  private form() {
    this.label('服务商')
    Chooser({ options: providerNames, index: this.provider, onPick: (index: number) => {
      if (this.provider === index) return
      this.provider = index
      this.baseUrl = ''
      this.keyText = ''
      this.message = ''
    } })
    if (providerIds[this.provider] === 'custom') {
      this.label('OpenAI 兼容接口')
      TextInput({ text: this.baseUrl, placeholder: 'https://…/v1' }).fontSize(15).type(InputType.URL)
        .backgroundColor($r('app.color.card')).fontColor($r('app.color.ink'))
        .onChange((v: string) => {
          this.baseUrl = v
          this.keyText = ''
        })
    }
    this.label('模型 ID')
    TextInput({ text: this.model, placeholder: '填写服务商提供的模型名称' }).fontSize(15)
      .backgroundColor($r('app.color.card')).fontColor($r('app.color.ink'))
      .onChange((v: string) => this.model = v)
    this.label('API Key')
    TextInput({ text: this.keyText, placeholder: keepKey(this.saved, providerIds[this.provider], this.baseUrl) ?
      '已配置，留空沿用现有密钥' : '填写该接口的密钥' })
      .type(InputType.Password).enableAutoFill(false).fontSize(15)
      .backgroundColor($r('app.color.card')).fontColor($r('app.color.ink'))
      .onChange((v: string) => this.keyText = v)
    this.label('默认翻译方向')
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
      Chooser({ options: languageNames, index: this.source, onPick: (index: number) => {
        if (this.target === index) this.target = this.source
        this.source = index
      } })
      Text('  →  ').fontColor($r('app.color.muted'))
      Chooser({ options: languageNames, index: this.target, onPick: (index: number) => {
        if (this.source === index) this.source = this.target
        this.target = index
      } })
    }.width('100%')
    this.label('模型参数（可选）')
    TextArea({ text: this.params, placeholder: 'JSON 对象' }).fontSize(14).height(70)
      .fontColor($r('app.color.ink')).backgroundColor($r('app.color.card'))
      .onChange((v: string) => this.params = v)
    Text('试译会发送示例句，开启翻译后会分批发送正文给服务商，可能产生费用。密钥由书库服务器加密保存，请只连接可信服务器。')
      .fontSize(13).lineHeight(21).fontColor($r('app.color.muted'))
    Row({ space: 12 }) {
      Button('试译').layoutWeight(1).backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
        .onClick(() => this.sync('test'))
      Button('保存').layoutWeight(1).backgroundColor($r('app.color.accent')).fontColor($r('app.color.on_accent'))
        .onClick(() => this.sync('save'))
    }.width('100%')
    if (this.saved) {
      Button('删除翻译配置').fontSize(14).fontColor($r('app.color.danger')).backgroundColor(Color.Transparent)
        .onClick(() => confirmRemoval(this.getUIContext(), '当前账号所有设备将停止使用该模型和密钥。', () => {
          this.sync('delete')
        }))
    }
  }

  build() {
    Column() {
      FeatureBar({ title: '翻译模型', onClose: this.onClose })
      if (this.error || this.message) {
        Text(this.error || this.message).width('100%').constraintSize({ maxWidth: 640 })
          .padding({ left: 16, right: 16, top: 8, bottom: 8 }).fontSize(14)
          .fontColor(this.error ? $r('app.color.danger') : $r('app.color.accent')).backgroundColor($r('app.color.soft'))
      }
      if (this.busy) {
        LoadingProgress().width(24).height(24).color($r('app.color.accent'))
      }
      Scroll() {
        Column({ space: 12 }) {
          if (this.ready) {
            this.form()
          } else if (!this.busy) {
            Button('重新加载').backgroundColor($r('app.color.accent')).fontColor($r('app.color.on_accent'))
              .onClick(() => this.sync('load'))
            Button('重新填写模型与密钥').fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
              .onClick(() => this.apply(null))
          }
        }.width('100%').constraintSize({ maxWidth: 640 }).padding(16).alignItems(HorizontalAlign.Start).enabled(!this.busy)
      }.layoutWeight(1).width('100%').align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.canvas'))
  }
}
