import { util } from '@kit.ArkTS'
import { textToSpeech } from '@kit.CoreSpeechKit'
import { Characters } from '../features/Characters'
import { Book } from '../data/Models'
import { Definition, englishKey, lookup } from './Word'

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
  private engine: textToSpeech.TextToSpeechEngine | null = null
  private closed: boolean = false

  aboutToAppear(): void {
    if (this.word) this.find()
  }

  aboutToDisappear(): void {
    this.closed = true
    try {
      this.engine?.stop()
      this.engine?.shutdown()
    } catch {
      // Engine may already have been released by the system.
    }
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
      const base = hit?.base || (!hit && key.endsWith("'s") ? key.slice(0, -2) : '')
      const lemma = base && base !== key ? await this.read(base) : null
      const items: Definition[] = []
      if (hit) items.push(hit)
      if (lemma) items.push(lemma)
      this.entries = items
      if (items.length === 0) this.message = '离线词典暂未收录此词'
    } catch {
      this.message = '无法读取离线词典'
    }
  }

  private async speak(speed: number): Promise<void> {
    if (this.speaking || !englishKey(this.word)) return
    this.speaking = true
    try {
      if (!this.engine) {
        const voices = await textToSpeech.listVoices({ requestId: 'folio-' + Date.now(), online: 1 })
        const voice = voices.find((item: textToSpeech.VoiceInfo) => item.language.startsWith('en'))
        const engine = await textToSpeech.createEngine({
          language: voice?.language ?? 'zh-CN', person: voice?.person ?? 0, online: 1
        })
        if (this.closed) {
          engine.shutdown()
          return
        }
        this.engine = engine
        engine.setListener({
          onStart: () => {},
          onStop: () => { this.speaking = false },
          onComplete: () => { this.speaking = false },
          onError: () => {
            this.speaking = false
            this.message = '发音失败，请检查系统语音包'
          }
        })
      }
      const params: Record<string, Object> = { 'speed': speed, 'languageContext': 'en-US' }
      this.engine.speak(this.word, { requestId: 'word-' + Date.now(), extraParams: params })
    } catch {
      this.speaking = false
      this.message = '离线发音不可用，请检查系统语音包'
    }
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
            Row({ space: 12 }) {
              Button('发音').backgroundColor($r('app.color.accent')).fontColor($r('app.color.on_accent'))
                .onClick(() => this.speak(1))
              Button('慢速').backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
                .onClick(() => this.speak(0.7))
            }.enabled(!this.speaking)
            ForEach(this.entries, (item: Definition) => {
              Text((item.word !== englishKey(this.word) ? '原形   ' + item.word + '    ' : '') + item.phonetic)
                .fontSize(16).fontColor($r('app.color.accent'))
              Text(item.meaning).fontSize(17).lineHeight(26).fontColor($r('app.color.ink'))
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
