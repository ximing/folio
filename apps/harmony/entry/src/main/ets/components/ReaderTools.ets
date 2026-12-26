import { util } from '@kit.ArkTS'
import { Pronunciation } from './Pronunciation'
import { copyText } from './Feedback'
import { Characters } from '../features/Characters'
import { Book } from '../data/Models'
import { Definition, definitionText, englishKey, lookup } from './Word'

@Component
export struct ReaderTools {
  @Require @Prop book: Book
  @Prop chapterIndex: number = 0
  @Prop paragraphIndex: number = 0
  @Prop text: string = ''
  @Prop word: string = ''
  onClose: () => void = () => {}
  @State entries: Definition[] = []
  @State message: string = ''
  @State speaking: boolean = false
  @State soundMessage: string = ''
  private pronunciation: Pronunciation = new Pronunciation()
  private closed: boolean = false

  aboutToAppear(): void {
    if (this.word) this.find()
  }

  aboutToDisappear(): void {
    this.closed = true
    this.pronunciation.close()
  }

  private async read(input: string): Promise<Definition | null> {
    const key = englishKey(input)
    if (!key) return null
    try {
      const manager = this.getUIContext().getHostContext()!.resourceManager
      const raw = await manager.getRawFileContent('dictionary/' + key[0] + '.tsv')
      const decoder = util.TextDecoder.create('utf-8')
      return lookup(decoder.decodeToString(raw).split('\n'), key)
    } catch {
      throw new Error('无法读取离线词典')
    }
  }

  private async find(): Promise<void> {
    try {
      const key = englishKey(this.word)
      const hit = await this.read(key)
      if (this.closed) return
      const base = hit?.base || (!hit && key.endsWith("'s") ? key.slice(0, -2) : '')
      const lemma = base && base !== key ? await this.read(base) : null
      if (this.closed) return
      const items: Definition[] = []
      if (hit) items.push(hit)
      if (lemma) items.push(lemma)
      this.entries = items
      if (items.length === 0) this.message = '离线词典暂未收录此词'
    } catch {
      if (!this.closed) this.message = '无法读取离线词典'
    }
  }

  private speak(speed: number): void {
    if (this.speaking || !englishKey(this.word)) return
    this.speaking = true
    this.soundMessage = ''
    this.pronunciation.play(this.word, speed, (error: string) => {
      this.speaking = false
      this.soundMessage = error
    })
  }

  @Builder
  private speakButton(label: string, speed: number) {
    Button(label).layoutWeight(1).fontSize(14).padding({ left: 4, right: 4 })
      .backgroundColor(speed === 1 ? $r('app.color.accent') : $r('app.color.soft'))
      .fontColor(speed === 1 ? $r('app.color.on_accent') : $r('app.color.accent'))
      .enabled(!this.speaking).onClick(() => this.speak(speed))
  }

  build() {
    if (!this.word) {
      Characters({ book: this.book, chapterIndex: this.chapterIndex, paragraphIndex: this.paragraphIndex,
        text: this.text, onClose: this.onClose })
    } else {
      Stack({ alignContent: Alignment.Bottom }) {
        Row().width('100%').height('100%').backgroundColor('#55203630').onClick(() => this.onClose())
        Scroll() {
          Column({ space: 14 }) {
            Row() {
              Text(this.word).layoutWeight(1).fontFamily('serif').fontSize(26).fontWeight(FontWeight.Bold)
                .fontColor($r('app.color.ink'))
              Button('关闭').fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
                .onClick(() => this.onClose())
            }.width('100%')
            Row({ space: 8 }) {
              this.speakButton('发音', 1)
              this.speakButton('慢速', 0.7)
              if (this.entries.length) {
                Button('复制释义').layoutWeight(1.4).fontSize(14).padding({ left: 4, right: 4 })
                  .backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
                  .onClick(() => copyText(this.getUIContext(), definitionText(this.entries), '已复制单词和释义'))
              }
            }.width('100%')
            if (this.soundMessage) {
              Text(this.soundMessage).fontColor($r('app.color.muted')).fontSize(14)
            }
            ForEach(this.entries, (item: Definition) => {
              Text((item.word !== englishKey(this.word) ? '原形   ' + item.word + '    ' : '') + item.phonetic)
                .fontSize(16).fontColor($r('app.color.accent'))
              Text(item.meaning).copyOption(CopyOptions.LocalDevice).fontSize(17).lineHeight(26).fontColor($r('app.color.ink'))
            }, (item: Definition) => item.word)
            if (this.message) {
              Text(this.message).fontColor($r('app.color.muted')).fontSize(14)
            }
            Text('ECDICT  ·  离线词典').fontColor($r('app.color.muted')).fontSize(12)
          }.alignItems(HorizontalAlign.Start).width('100%').padding(24)
        }.width('100%').constraintSize({ maxHeight: '80%', maxWidth: 580 })
          .backgroundColor($r('app.color.card')).borderRadius({ topLeft: 24, topRight: 24 })
      }.width('100%').height('100%')
    }
  }
}
