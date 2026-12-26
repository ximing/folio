@Component
export struct FeatureBar {
  title: string = ''
  onClose: () => void = () => {}

  build() {
    Row({ space: 12 }) {
      Button('返回').fontSize(14).height(38).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
        .onClick(() => this.onClose())
      Text(this.title).fontSize(21).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
        .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.width('100%').height(60).padding({ left: 16, right: 16 })
  }
}

@Component
export struct Chooser {
  @Prop options: string[] = []
  @Prop index: number = 0
  onPick: (index: number) => void = () => {}

  build() {
    Select(this.options.map((label: string): SelectOption => {
      return { value: label }
    }))
      .selected(this.index).value(this.options[this.index] ?? '')
      .font({ size: 15 }).fontColor($r('app.color.ink')).backgroundColor($r('app.color.card'))
      .selectedOptionFontColor($r('app.color.accent')).selectedOptionBgColor($r('app.color.soft'))
      .onSelect((index: number) => this.onPick(index))
  }
}

export function confirmRemoval(ui: UIContext, message: string, remove: () => void): void {
  ui.showAlertDialog({
    title: '确认删除？',
    message: message,
    primaryButton: { value: '取消', action: () => {} },
    secondaryButton: { value: '删除', fontColor: $r('app.color.danger'), action: remove }
  })
}
