import { common } from '@kit.AbilityKit'
import { bytes } from '../components/Library'
import { ApiError, Cancellation, folio } from '../data/Folio'
import { Book } from '../data/Models'
import { FeatureBar } from './FeatureUI'
import { chooseText, importText, SelectedText, suggestTitle } from './ImportFile'

@Component
export struct TextImport {
  @Prop @Watch('fillInitial') initial: SelectedText | null = null
  onClose: () => void = () => {}
  onImported: (book: Book) => void = () => {}
  private signal: Cancellation = new Cancellation()
  private file: SelectedText | null = null
  @State private filename: string = ''
  @State private fileSize: number = 0
  @State private title: string = ''
  @State private author: string = ''
  @State private choosing: boolean = false
  @State private sending: boolean = false
  @State private error: string = ''
  @State private duplicate: boolean = false
  @State private existing: string = ''

  aboutToAppear(): void {
    this.fillInitial()
  }

  private fillInitial(): void {
    if (this.initial) {
      this.signal.cancel()
      this.signal = new Cancellation()
      this.choosing = false
      this.sending = false
      this.fill(this.initial)
    }
  }

  private fill(file: SelectedText): void {
    const suggested = suggestTitle(file.filename)
    this.file = { uri: file.uri, filename: file.filename, size: file.size }
    this.filename = file.filename
    this.fileSize = file.size
    this.title = suggested.title
    this.author = suggested.author
    this.duplicate = false
    this.existing = ''
    this.error = ''
  }

  aboutToDisappear(): void {
    this.signal.cancel()
    this.file = null
  }

  private async choose(): Promise<void> {
    if (this.choosing || this.sending) return
    this.error = ''
    this.choosing = true
    const signal = this.signal
    try {
      const file = await chooseText(this.getUIContext().getHostContext() as common.UIAbilityContext)
      if (file && !signal.cancelled) this.fill(file)
    } catch (_) {
      if (!signal.cancelled) this.error = '请选择可以读取的非空 TXT 文件'
    } finally {
      if (!signal.cancelled) this.choosing = false
    }
  }

  private async submit(policy: string = 'error'): Promise<void> {
    const file = this.file
    if (!file || this.sending || this.choosing || !this.title.trim()) return
    if (policy !== 'error' && !this.duplicate) return
    const signal = this.signal
    this.sending = true
    this.error = ''
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext
      const book = await importText(context.cacheDir, file, this.title.trim(), this.author.trim(), signal, policy)
      if (!signal.cancelled) this.onImported(book)
    } catch (error) {
      if (signal.cancelled) return
      const conflict = error as ApiError
      if (conflict.status === 409 && conflict.errorCode === 'DUPLICATE_BOOK') {
        this.duplicate = true
        if (conflict.existingBookId) {
          try {
            const existing = await folio.request<Book>('/api/books/' + encodeURIComponent(conflict.existingBookId),
              'GET', undefined, signal)
            if (!signal.cancelled) this.existing = '《' + existing.title + '》' + (existing.author ? ' · ' + existing.author : '')
          } catch (_) {
            // The user can still keep both copies when the original book is unavailable.
          }
        }
      } else {
        this.error = (error as Error).message || '导入失败，请稍后重试'
      }
    } finally {
      if (!signal.cancelled) this.sending = false
    }
  }

  private replace(): void {
    const signal = this.signal
    this.getUIContext().showAlertDialog({
      title: '替换已有书籍？',
      message: '服务器将用所选文件更新重复的书籍' + this.existing + '。原文可能被覆盖，无法撤销。',
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '确认替换', fontColor: $r('app.color.danger'),
        action: () => { if (!signal.cancelled) this.submit('replace') } }
    })
  }

  build() {
    Column() {
      FeatureBar({ title: '导入 TXT', onClose: () => this.onClose() })
      Scroll() {
        Column({ space: 16 }) {
          Column({ space: 12 }) {
            if (this.filename) {
              Text(this.filename).width('100%').fontSize(17).fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.ink')).wordBreak(WordBreak.BREAK_ALL)
              Text(bytes(this.fileSize)).width('100%').fontSize(14).fontColor($r('app.color.muted'))
            } else {
              Text('从设备中选择一本书').fontSize(18).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
              Text('支持 UTF-8 和 GB18030 等编码的 TXT 文本').fontSize(14).fontColor($r('app.color.muted'))
            }
            Button(this.filename ? '重新选择' : '选择 TXT 文件').width('100%').height(44).fontSize(16)
              .fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
              .enabled(!this.sending && !this.choosing).onClick(() => this.choose())
          }.width('100%').alignItems(HorizontalAlign.Start).padding(18).borderRadius(18).backgroundColor($r('app.color.card'))
          if (this.filename) {
            Column({ space: 8 }) {
              Text('书名').fontColor($r('app.color.ink')).fontSize(15)
              TextInput({ text: this.title, placeholder: '输入书名' }).maxLength(200)
                .backgroundColor($r('app.color.card')).fontColor($r('app.color.ink'))
                .enabled(!this.sending).onChange((value: string) => {
                  if (this.title === value) return
                  this.title = value
                  this.duplicate = false
                  this.existing = ''
                })
              Text('作者').margin({ top: 6 }).fontColor($r('app.color.ink')).fontSize(15)
              TextInput({ text: this.author, placeholder: '选填' }).maxLength(120)
                .backgroundColor($r('app.color.card')).fontColor($r('app.color.ink'))
                .enabled(!this.sending).onChange((value: string) => {
                  if (this.author === value) return
                  this.author = value
                  this.duplicate = false
                  this.existing = ''
                })
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
          Text('确认后上传到 ' + folio.baseUrl + '。遇到重复书籍时会先询问。')
            .width('100%').fontColor($r('app.color.muted')).fontSize(14).lineHeight(22)
          if (this.error) {
            Text(this.error).width('100%').fontColor($r('app.color.danger')).fontSize(15)
          }
          if (this.duplicate && !this.sending) {
            Column({ space: 10 }) {
              Text('书架已有相同或相似的内容').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
              if (this.existing) {
                Text(this.existing).fontSize(14).fontColor($r('app.color.muted'))
              }
              Button('保留两本').width('100%').height(44).backgroundColor($r('app.color.accent'))
                .onClick(() => this.submit('keep'))
              Button('替换已有书籍').width('100%').height(44).fontColor($r('app.color.danger'))
                .backgroundColor($r('app.color.canvas')).onClick(() => this.replace())
              Button('取消导入').width('100%').fontColor($r('app.color.muted'))
                .backgroundColor(Color.Transparent).onClick(() => this.onClose())
            }.enabled(!this.choosing).width('100%').alignItems(HorizontalAlign.Start)
              .padding(16).borderRadius(16).backgroundColor($r('app.color.card'))
          } else if (this.filename) {
            Button(this.sending ? '正在导入…' : '导入书库').width('100%').height(46)
              .backgroundColor($r('app.color.accent')).onClick(() => this.submit())
              .enabled(!this.sending && !this.choosing && !!this.title.trim())
          }
        }.width('100%').constraintSize({ maxWidth: 560 }).padding(18)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.canvas'))
  }
}
