import { Paper, papers, Typesetting } from './Paper'
import { Preference } from './Translation'
import { languageIds as languages, languageNames as labels } from '../features/ModelForm'

const modes: string[] = ['original', 'bilingual', 'translated']

@Component
export struct Options {
  @Require @Prop paper: Paper
  @Require @Prop @Watch('syncPair') preference: Preference
  @Link settings: Typesetting
  @Prop translating: boolean = false
  @Prop cacheOnly: boolean = false
  @Prop pending: boolean = false
  @Prop failure: string = ''
  @Prop progress: string = ''
  @State private source: number = 0
  @State private target: number = 1
  change: (mode: string, from: string, to: string) => void = () => {}
  retry: () => void = () => {}
  clear: (restart: boolean) => void = () => {}
  editModel: () => void = () => {}

  aboutToAppear(): void {
    this.syncPair()
  }

  private syncPair(): void {
    this.source = Math.max(0, languages.indexOf(this.preference.sourceLanguage))
    this.target = Math.max(0, languages.indexOf(this.preference.targetLanguage))
  }

  @Builder
  private chip(title: string, selected: () => boolean, action: () => void) {
    Button(title).fontSize(14).layoutWeight(1).height(40)
      .backgroundColor(selected() ? this.paper.accent : this.paper.soft)
      .fontColor(selected() ? this.paper.bg : this.paper.accent)
      .onClick(() => action())
  }

  @Builder
  private adjust(label: string, value: () => number, lower: number, upper: number, step: number, change: (n: number) => void) {
    Row({ space: 8 }) {
      Text(label).fontColor(this.paper.ink).fontSize(15).layoutWeight(1)
      Button('−').width(42).height(40).fontColor(this.paper.accent).backgroundColor(this.paper.soft)
        .enabled(value() > lower).onClick(() => change(Math.max(lower, Math.round((value() - step) * 10) / 10)))
      Text(value().toString()).width(35).fontSize(15).fontColor(this.paper.ink).textAlign(TextAlign.Center)
      Button('＋').width(42).height(40).fontColor(this.paper.accent).backgroundColor(this.paper.soft)
        .enabled(value() < upper).onClick(() => change(Math.min(upper, Math.round((value() + step) * 10) / 10)))
    }.width('100%')
  }

  @Builder
  private formatting() {
    Column({ space: this.settings.gap }) {
      ForEach(['山风吹过竹林。', '归舟停在岸边。'], (sample: string) => {
        Text(sample).width('100%').fontSize(this.settings.font + 'vp')
          .lineHeight(Math.round(this.settings.font * this.settings.leading) + 'vp')
          .fontColor(this.paper.ink)
      })
    }.width('100%').padding({ left: this.settings.margin, right: this.settings.margin, top: 14, bottom: 14 })
      .borderRadius(12).border({ width: 1, color: this.paper.line }).backgroundColor(this.paper.bg)
    Row({ space: 8 }) {
      ForEach(papers, (item: Paper, i: number) => {
        this.chip(item.name, () => this.settings.paper === i, () => { this.settings.paper = i })
      })
    }.width('100%')
    Row({ space: 8 }) {
      this.chip('上下滚动', () => !this.settings.paged, () => { this.settings.paged = false })
      this.chip('左右翻页', () => this.settings.paged, () => { this.settings.paged = true })
    }.width('100%')
    this.adjust('字号', () => this.settings.font, 14, 34, 1, (v: number) => { this.settings.font = v })
    this.adjust('行距', () => this.settings.leading, 1.3, 2.5, 0.1, (v: number) => { this.settings.leading = v })
    this.adjust('段间距', () => this.settings.gap, 0, 32, 2, (v: number) => { this.settings.gap = v })
    this.adjust('页边距', () => this.settings.margin, 8, 48, 2, (v: number) => { this.settings.margin = v })
    Row() {
      Text('屏幕常亮').fontSize(15).fontColor(this.paper.ink).layoutWeight(1)
      Toggle({ type: ToggleType.Switch, isOn: this.settings.awake }).selectedColor(this.paper.accent)
        .onChange((checked: boolean) => { this.settings.awake = checked })
    }.width('100%')
    Button('恢复默认排版').fontSize(15).width('100%').fontColor(this.paper.accent).backgroundColor(this.paper.soft)
      .onClick(() => { this.settings = new Typesetting() })
    Text('轻点正文中间切换专注阅读。长按段落标记人物，点英文单词查看释义。')
      .fontColor(this.paper.muted).lineHeight(22).fontSize(14)
  }

  private confirmClear(restart: boolean): void {
    const source = labels[languages.indexOf(this.preference.sourceLanguage)]
    const target = labels[languages.indexOf(this.preference.targetLanguage)]
    const prompt = restart ? '将按当前阅读方向（' + source + ' → ' + target +
      '）从当前屏重新翻译至本章末尾，可能再次计费。' : '清空后切回原文。'
    this.getUIContext().showAlertDialog({
      title: restart ? '清空并重新翻译？' : '清空整本译文？',
      message: '本书所有语言的云端和本机译文都会被删除，无法恢复。' + prompt,
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: restart ? '清空并重译' : '清空', action: () => this.clear(restart) }
    })
  }

  @Builder
  private translation() {
    if (this.cacheOnly && this.preference.mode !== 'original') {
      Text('查看搜索结果时只显示已有译文。选择双语或译文可继续翻译。')
        .fontSize(14).lineHeight(22).fontColor(this.paper.accent)
    }
    Row({ space: 8 }) {
      Text('原文').fontColor(this.paper.muted).fontSize(14)
      Select(labels.map((label: string): SelectOption => { return { value: label } }))
        .selected(this.source).value(labels[this.source]).fontColor(this.paper.accent)
        .backgroundColor(this.paper.soft).onSelect((i: number) => {
          if (this.target === i) this.target = this.source
          this.source = i
        })
    }
    Row({ space: 8 }) {
      Text('译文').fontColor(this.paper.muted).fontSize(14)
      Select(labels.map((label: string): SelectOption => { return { value: label } }))
        .selected(this.target).value(labels[this.target]).fontColor(this.paper.accent)
        .backgroundColor(this.paper.soft).onSelect((i: number) => {
          if (this.source === i) this.source = this.target
          this.target = i
        })
    }
    Text(this.source === this.target ? '原文和译文需选择不同语言' :
      '选择阅读模式后生效。从当前段落译至本章末，回看会补译前文。未缓存的内容会发送给所选的模型，可能产生费用。')
      .fontSize(14).lineHeight(22).fontColor(this.paper.muted)
    Row({ space: 6 }) {
      ForEach(['原文', '双语', '译文'], (title: string, i: number) => {
        this.chip(title, () => (this.cacheOnly && this.preference.mode === 'translated' ? 'bilingual' : this.preference.mode) === modes[i],
          () => this.change(modes[i], languages[this.source], languages[this.target]))
      })
    }.width('100%').enabled(!this.pending && this.source !== this.target)
    if (this.pending) {
      LoadingProgress().width(32).color(this.paper.accent)
    } else if (this.failure) {
      Text(this.failure).fontColor(this.paper.muted).fontSize(14)
      Button('重试').backgroundColor(this.paper.soft).fontColor(this.paper.accent).onClick(() => this.retry())
    } else if (this.preference.mode !== 'original') {
      Text('本章已有译文  ' + this.progress).fontColor(this.paper.accent).fontSize(14)
    }
    Button('设置或编辑翻译模型').width('100%').fontSize(15)
      .backgroundColor(this.paper.soft).fontColor(this.paper.accent)
      .enabled(!this.pending).onClick(() => this.editModel())
    Divider().color(this.paper.line)
    if (this.preference.mode !== 'original') {
      Button('重新翻译本书').width('100%').fontSize(15)
        .backgroundColor(this.paper.soft).fontColor(this.paper.accent)
        .enabled(!this.pending).onClick(() => this.confirmClear(true))
    }
    Button('清空整本译文').width('100%').fontSize(15)
      .backgroundColor(Color.Transparent).fontColor(this.paper.accent)
      .enabled(!this.pending).onClick(() => this.confirmClear(false))
  }

  build() {
    Scroll() {
      Column({ space: 18 }) {
        if (this.translating) {
          this.translation()
        } else {
          this.formatting()
        }
      }.alignItems(HorizontalAlign.Start).padding(16).width('100%')
    }.width('100%').height('100%').align(Alignment.Top)
  }
}
