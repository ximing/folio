import { common } from '@kit.AbilityKit'
import { bytes } from '../components/Library'
import { Cancellation, folio } from '../data/Folio'
import { Book } from '../data/Models'
import { FeatureBar } from './FeatureUI'
import { chooseText, importText, SelectedText, suggestTitle } from './ImportFile'

@Component
export struct TextImport {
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

  aboutToDisappear(): void {
    this.signal.cancel()
    this.file = null
  }

  private async choose(): Promise<void> {
    if (this.choosing || this.sending) return
    this.error = ''
    this.choosing = true
    try {
      const file = await chooseText(this.getUIContext().getHostContext() as common.UIAbilityContext)
      if (!file || this.signal.cancelled) return
      const suggested = suggestTitle(file.filename)
      this.file = file
      this.filename = file.filename
      this.fileSize = file.size
      this.title = suggested.title
      this.author = suggested.author
    } catch (_) {
      if (!this.signal.cancelled) this.error = '请选择可以读取的非空 TXT 文件'
    } finally {
      if (!this.signal.cancelled) this.choosing = false
    }
  }

  private async submit(): Promise<void> {
    const file = this.file
    if (!file || this.sending || this.choosing || !this.title.trim()) return
    this.sending = true
    this.error = ''
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext
      const book = await importText(context.cacheDir, file, this.title.trim(), this.author.trim(), this.signal)
      if (!this.signal.cancelled) this.onImported(book)
    } catch (error) {
      if (!this.signal.cancelled) this.error = (error as Error).message || '导入失败，请稍后重试'
    } finally {
      if (!this.signal.cancelled) this.sending = false
    }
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
                .enabled(!this.sending).onChange((value: string) => this.title = value)
              Text('作者').margin({ top: 6 }).fontColor($r('app.color.ink')).fontSize(15)
              TextInput({ text: this.author, placeholder: '选填' }).maxLength(120)
                .backgroundColor($r('app.color.card')).fontColor($r('app.color.ink'))
                .enabled(!this.sending).onChange((value: string) => this.author = value)
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
          Text('确认导入后，文件将上传到 ' + folio.baseUrl + '。已有的书籍不会被覆盖。')
            .width('100%').fontColor($r('app.color.muted')).fontSize(14).lineHeight(22)
          if (this.error) {
            Text(this.error).width('100%').fontColor($r('app.color.danger')).fontSize(15)
          }
          if (this.filename) {
            Button(this.sending ? '正在导入…' : '导入书库').width('100%').height(46)
              .backgroundColor($r('app.color.accent')).onClick(() => this.submit())
              .enabled(!this.sending && !this.choosing && !!this.title.trim())
          }
        }.width('100%').constraintSize({ maxWidth: 560 }).padding(18)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.canvas'))
  }
}
