import { textToSpeech } from '@kit.CoreSpeechKit'

// One engine per open dictionary sheet. The timer covers voice discovery and
// engine creation too, since these may never return on an unconfigured device.
export class Pronunciation {
  private engine: textToSpeech.TextToSpeechEngine | null = null
  private current: string = ''
  private timer: number = -1
  private serial: number = 0
  private finish: (error: string) => void = () => {}

  private release(): void {
    const engine = this.engine
    this.engine = null
    try {
      engine?.stop()
    } catch (_) {}
    try {
      engine?.shutdown()
    } catch (_) {}
  }

  close(): void {
    this.current = ''
    clearTimeout(this.timer)
    this.release()
  }

  private end(id: string, error: string = ''): void {
    if (id !== this.current) return
    clearTimeout(this.timer)
    this.current = ''
    if (error) this.release()
    this.finish(error)
  }

  private arm(id: string, ms: number): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.end(id, '发音超时，请检查系统英语语音包后重试'), ms)
  }

  async play(word: string, speed: number, done: (error: string) => void): Promise<void> {
    if (this.current) return
    const id = 'word-' + Date.now() + '-' + (++this.serial)
    this.current = id
    this.finish = done
    this.arm(id, 6000)
    try {
      if (!this.engine) {
        const voices = await textToSpeech.listVoices({ requestId: id, online: 1 })
        if (this.current !== id) return
        const voice = voices.find((item: textToSpeech.VoiceInfo) => /^en[-_]US$/i.test(item.language)) ??
          voices.find((item: textToSpeech.VoiceInfo) => /^en([-_]|$)/i.test(item.language))
        const engine = await textToSpeech.createEngine({
          language: voice?.language ?? 'zh-CN', person: voice?.person ?? 0, online: 1
        })
        if (this.current !== id) {
          engine.shutdown()
          return
        }
        this.engine = engine
        engine.setListener({
          onStart: (request: string) => { if (request === this.current) this.arm(request, 15000) },
          onComplete: (request: string) => this.end(request),
          onStop: (request: string) => this.end(request),
          onError: (request: string) => this.end(request, '发音失败，请检查系统英语语音包')
        })
      }
      const params: Record<string, Object> = { 'speed': speed, 'languageContext': 'en-US' }
      this.engine.speak(word, { requestId: id, extraParams: params })
    } catch (_) {
      this.end(id, '离线发音不可用，请检查系统英语语音包')
    }
  }
}
