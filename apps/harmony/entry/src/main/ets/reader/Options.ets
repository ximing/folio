import { LayoutPreset, layoutPresets, matchingPreset, Paper, papers, Typesetting, withPaper, withPreset } from './Paper'
import { Preference } from './Translation'
import { languageIds as languages, languageNames as labels } from '../features/ModelForm'

const modes: string[] = ['original', 'bilingual', 'translated']

@Component
export struct Options {
  @Require @Prop paper: Paper
  @Require @Prop @Watch('syncPair') preference: Preference
  @Link settings: Typesetting
  @Prop translating: boolean = false
  @Prop preview: boolean = false
  @Prop maxScrollHeight: number = 0
  @Prop cacheOnly: boolean = false
  @Prop pending: boolean = false
  @Prop failure: string = ''
  @Prop progress: string = ''
  @State private source: number = 0
  @State private target: number = 1
  @State private customOpen: boolean = false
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

  // Keep builder callbacks to a single call. ArkTS miscompiles ternaries, || and ! inside them.
  private customTitle(): string {
    return this.customOpen ? '收起' : '自定义'
  }

  private customSelected(): boolean {
    return this.customOpen || matchingPreset(this.settings) < 0
  }

  private toggleCustom(): void {
    this.customOpen = !this.customOpen
  }

  private scrolling(): boolean {
    return !this.settings.paged
  }

  private modeOn(index: number): boolean {
    const mode = this.cacheOnly && this.preference.mode === 'translated' ? 'bilingual' : this.preference.mode
    return mode === modes[index]
  }

  private pickMode(index: number): void {
    this.change(modes[index], languages[this.source], languages[this.target])
  }

  private leadingLabel(): string {
    return this.settings.leading.toFixed(1)
  }

  private canReduceLeading(): boolean {
    return this.settings.leading > 1.3
  }

  private canIncreaseLeading(): boolean {
    return this.settings.leading < 2.5
  }

  private reduceLeading(): void {
    const next = Math.round((this.settings.leading - 0.1) * 10) / 10
    this.settings.leading = next < 1.3 ? 1.3 : next
  }

  private increaseLeading(): void {
    const next = Math.round((this.settings.leading + 0.1) * 10) / 10
    this.settings.leading = next > 2.5 ? 2.5 : next
  }

  private gapLabel(): string {
    return this.settings.gap.toString()
  }

  private canReduceGap(): boolean {
    return this.settings.gap > 0
  }

  private canIncreaseGap(): boolean {
    return this.settings.gap < 32
  }

  private reduceGap(): void {
    const next = this.settings.gap - 2
    this.settings.gap = next < 0 ? 0 : next
  }

  private increaseGap(): void {
    const next = this.settings.gap + 2
    this.settings.gap = next > 32 ? 32 : next
  }

  private marginLabel(): string {
    return this.settings.margin.toString()
  }

  private canReduceMargin(): boolean {
    return this.settings.margin > 8
  }

  private canIncreaseMargin(): boolean {
    return this.settings.margin < 48
  }

  private reduceMargin(): void {
    const next = this.settings.margin - 2
    this.settings.margin = next < 8 ? 8 : next
  }

  private increaseMargin(): void {
    const next = this.settings.margin + 2
    this.settings.margin = next > 48 ? 48 : next
  }

  @Builder
  private segment(title: () => string, selected: () => boolean, action: () => void) {
    Button(title(), { type: ButtonType.Normal }).fontSize(14).layoutWeight(1).height(36).borderRadius(10)
      .padding({ left: 6, right: 6 })
      .fontWeight(selected() ? FontWeight.Medium : FontWeight.Normal)
      .backgroundColor(selected() ? this.paper.accent : this.paper.soft)
      .fontColor(selected() ? this.paper.bg : this.paper.ink)
      .onClick(() => action())
  }

  @Builder
  private adjust(label: string, value: () => string, canDec: () => boolean, canInc: () => boolean, onDec: () => void, onInc: () => void) {
    Row({ space: 8 }) {
      Text(label).fontColor(this.paper.ink).fontSize(14).layoutWeight(1)
      Button('−', { type: ButtonType.Normal }).width(38).height(34).borderRadius(10)
        .fontColor(this.paper.accent).backgroundColor(this.paper.soft)
        .enabled(canDec()).opacity(canDec() ? 1 : 0.4).onClick(() => onDec())
      Text(value()).width(40).fontSize(14).fontColor(this.paper.ink).textAlign(TextAlign.Center)
      Button('＋', { type: ButtonType.Normal }).width(38).height(34).borderRadius(10)
        .fontColor(this.paper.accent).backgroundColor(this.paper.soft)
        .enabled(canInc()).opacity(canInc() ? 1 : 0.4).onClick(() => onInc())
    }.width('100%')
  }

  @Builder
  private formatting() {
    if (this.preview) {
      Column({ space: this.settings.gap }) {
        ForEach(['山风吹过竹林。', '归舟停在岸边。'], (sample: string) => {
          Text(sample).width('100%').fontSize(this.settings.font + 'vp')
            .lineHeight(Math.round(this.settings.font * this.settings.leading) + 'vp')
            .fontColor(this.paper.ink)
        })
      }.width('100%').padding({ left: this.settings.margin, right: this.settings.margin, top: 14, bottom: 14 })
        .borderRadius(14).border({ width: 1, color: this.paper.line }).backgroundColor(this.paper.bg)
    }

    Row({ space: 8 }) {
      Text('字号').fontColor(this.paper.muted).fontSize(13).width(32)
      Button('A−', { type: ButtonType.Normal }).width(42).height(36).borderRadius(10).fontSize(14)
        .fontWeight(FontWeight.Medium).fontColor(this.paper.ink).backgroundColor(this.paper.soft)
        .enabled(this.settings.font > 14).opacity(this.settings.font > 14 ? 1 : 0.4)
        .accessibilityText('减小字号')
        .onClick(() => { this.settings.font = Math.max(14, this.settings.font - 1) })
      Slider({ value: this.settings.font, min: 14, max: 34, step: 1 })
        .layoutWeight(1).height(36).trackThickness(3).blockColor(this.paper.accent)
        .trackColor(this.paper.line).selectedColor(this.paper.accent)
        .accessibilityText('字号 ' + this.settings.font)
        .onChange((value: number) => {
          const next = Math.max(14, Math.min(34, Math.round(value)))
          if (next !== this.settings.font) this.settings.font = next
        })
      Button('A+', { type: ButtonType.Normal }).width(42).height(36).borderRadius(10).fontSize(14)
        .fontWeight(FontWeight.Medium).fontColor(this.paper.ink).backgroundColor(this.paper.soft)
        .enabled(this.settings.font < 34).opacity(this.settings.font < 34 ? 1 : 0.4)
        .accessibilityText('增大字号')
        .onClick(() => { this.settings.font = Math.min(34, this.settings.font + 1) })
      Text(this.settings.font.toString()).width(26).fontSize(13).fontColor(this.paper.muted).textAlign(TextAlign.End)
    }.width('100%').alignItems(VerticalAlign.Center)

    Row({ space: 8 }) {
      Text('纸色').fontColor(this.paper.muted).fontSize(13).width(32)
      ForEach(papers, (item: Paper, i: number) => {
        Button((this.settings.paper === i ? '✓ ' : '') + item.name, { type: ButtonType.Normal })
          .layoutWeight(1).height(38).borderRadius(12).fontSize(14).padding({ left: 4, right: 4 })
          .fontWeight(this.settings.paper === i ? FontWeight.Medium : FontWeight.Normal)
          .backgroundColor(item.bg).fontColor(item.ink)
          .border({
            width: this.settings.paper === i ? 2 : 1,
            color: this.settings.paper === i ? this.paper.accent : this.paper.line
          })
          .accessibilityText('切换至' + item.name)
          .onClick(() => { this.settings = withPaper(this.settings, i) })
      })
    }.width('100%').alignItems(VerticalAlign.Center)

    Row({ space: 6 }) {
      Text('间距').fontColor(this.paper.muted).fontSize(13).width(32)
      ForEach(layoutPresets, (preset: LayoutPreset, i: number) => {
        this.segment(() => preset.name, () => matchingPreset(this.settings) === i, () => {
          this.settings = withPreset(this.settings, i)
          this.customOpen = false
        })
      })
      this.segment(() => this.customTitle(), () => this.customSelected(), () => this.toggleCustom())
    }.width('100%').alignItems(VerticalAlign.Center)

    Row({ space: 8 }) {
      Text('翻页').fontColor(this.paper.muted).fontSize(13).width(32)
      this.segment(() => '上下滚动', () => this.scrolling(), () => { this.settings.paged = false })
      this.segment(() => '左右翻页', () => this.settings.paged, () => { this.settings.paged = true })
    }.width('100%').alignItems(VerticalAlign.Center)

    if (this.customOpen) {
      Column({ space: 12 }) {
        Divider().color(this.paper.line)
        this.adjust('行距', () => this.leadingLabel(), () => this.canReduceLeading(), () => this.canIncreaseLeading(),
          () => this.reduceLeading(), () => this.increaseLeading())
        this.adjust('段间距', () => this.gapLabel(), () => this.canReduceGap(), () => this.canIncreaseGap(),
          () => this.reduceGap(), () => this.increaseGap())
        this.adjust('页边距', () => this.marginLabel(), () => this.canReduceMargin(), () => this.canIncreaseMargin(),
          () => this.reduceMargin(), () => this.increaseMargin())
        Row() {
          Text('阅读时保持屏幕常亮').fontSize(14).fontColor(this.paper.ink).layoutWeight(1)
          Toggle({ type: ToggleType.Switch, isOn: this.settings.awake }).selectedColor(this.paper.accent)
            .onChange((checked: boolean) => { this.settings.awake = checked })
        }.width('100%')
        Button('恢复默认排版', { type: ButtonType.Normal }).fontSize(14).height(38).borderRadius(10)
          .width('100%').fontColor(this.paper.accent).backgroundColor(this.paper.soft)
          .onClick(() => {
            this.settings = new Typesetting()
            this.customOpen = false
          })
      }.width('100%')
    }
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
        .fontSize(13).lineHeight(20).fontColor(this.paper.accent)
    }

    Row({ space: 8 }) {
      ForEach(['原文', '双语', '译文'], (title: string, i: number) => {
        this.segment(() => title,
          () => this.modeOn(i),
          () => this.pickMode(i))
      })
    }.width('100%').enabled(!this.pending && this.source !== this.target)

    Row({ space: 8 }) {
      Text('语向').fontColor(this.paper.muted).fontSize(13).width(32)
      Select(labels.map((label: string): SelectOption => { return { value: label } }))
        .selected(this.source).value(labels[this.source]).fontColor(this.paper.ink)
        .backgroundColor(this.paper.soft).layoutWeight(1).onSelect((i: number) => {
          if (this.target === i) this.target = this.source
          this.source = i
        })
      Text('→').fontColor(this.paper.muted).fontSize(15)
      Select(labels.map((label: string): SelectOption => { return { value: label } }))
        .selected(this.target).value(labels[this.target]).fontColor(this.paper.ink)
        .backgroundColor(this.paper.soft).layoutWeight(1).onSelect((i: number) => {
          if (this.source === i) this.source = this.target
          this.target = i
        })
    }.width('100%').alignItems(VerticalAlign.Center)

    if (this.pending) {
      Row({ space: 8 }) {
        LoadingProgress().width(20).height(20).color(this.paper.accent)
        Text('正在应用翻译设置…').fontColor(this.paper.muted).fontSize(13)
      }.width('100%')
    } else if (this.failure) {
      Row({ space: 8 }) {
        Text(this.failure).fontColor(this.paper.muted).fontSize(13).layoutWeight(1)
        Button('重试', { type: ButtonType.Normal }).height(32).borderRadius(8).fontSize(13)
          .padding({ left: 12, right: 12 }).backgroundColor(this.paper.soft).fontColor(this.paper.accent)
          .onClick(() => this.retry())
      }.width('100%').alignItems(VerticalAlign.Center)
    } else if (this.preference.mode !== 'original') {
      Text('本章已有译文  ' + this.progress + ' · 从当前屏译至章末，未缓存段落可能计费')
        .fontColor(this.paper.muted).fontSize(12).lineHeight(18)
    } else {
      Text(this.source === this.target ? '原文和译文需选择不同语言' :
        '切换双语或译文后生效，从当前可见段落译至章末，未缓存内容可能计费。')
        .fontSize(12).lineHeight(18).fontColor(this.paper.muted)
    }

    Row({ space: 8 }) {
      Button('模型设置', { type: ButtonType.Normal }).layoutWeight(1).height(36).borderRadius(10).fontSize(13)
        .backgroundColor(this.paper.soft).fontColor(this.paper.accent)
        .enabled(!this.pending).onClick(() => this.editModel())
      if (this.preference.mode !== 'original') {
        Button('重新翻译', { type: ButtonType.Normal }).layoutWeight(1).height(36).borderRadius(10).fontSize(13)
          .backgroundColor(this.paper.soft).fontColor(this.paper.accent)
          .enabled(!this.pending).onClick(() => this.confirmClear(true))
      }
      Button('清空译文', { type: ButtonType.Normal }).layoutWeight(1).height(36).borderRadius(10).fontSize(13)
        .backgroundColor(Color.Transparent).fontColor(this.paper.muted)
        .border({ width: 1, color: this.paper.line })
        .enabled(!this.pending).onClick(() => this.confirmClear(false))
    }.width('100%')
  }

  build() {
    if (this.maxScrollHeight > 0) {
      Scroll() {
        Column({ space: 14 }) {
          if (this.translating) {
            this.translation()
          } else {
            this.formatting()
          }
        }.alignItems(HorizontalAlign.Start).padding({ left: 16, right: 16, top: 8, bottom: 18 }).width('100%')
      }.width('100%').constraintSize({ maxHeight: this.maxScrollHeight }).align(Alignment.Top)
    } else {
      Scroll() {
        Column({ space: 14 }) {
          if (this.translating) {
            this.translation()
          } else {
            this.formatting()
          }
        }.alignItems(HorizontalAlign.Start).padding({ left: 16, right: 16, top: 8, bottom: 18 }).width('100%')
      }.width('100%').height('100%').align(Alignment.Top)
    }
  }
}
