import { CharacterMap, MapLabel, MapLine, MapNode, MapSegment, NODE_HEIGHT, NODE_WIDTH } from './Notebook'

@Component
export struct RelationshipMap {
  @Require @Prop chart: CharacterMap
  onChoose: (id: string) => void = () => {}

  @Builder
  private connection(link: MapSegment) {
    Line({ width: Math.abs(link.from.x - link.to.x) + 4, height: Math.abs(link.from.y - link.to.y) + 4 })
      .startPoint([Math.max(0, link.from.x - link.to.x) + 2, Math.max(0, link.from.y - link.to.y) + 2])
      .endPoint([Math.max(0, link.to.x - link.from.x) + 2, Math.max(0, link.to.y - link.from.y) + 2])
      .stroke(link.active ? $r('app.color.accent') : $r('app.color.muted'))
      .strokeWidth(link.active ? 2 : 1.5).opacity(link.active ? 0.95 : 0.45)
      .position({ x: Math.min(link.from.x, link.to.x) - 2, y: Math.min(link.from.y, link.to.y) - 2 })
      .hitTestBehavior(HitTestMode.None)
  }

  @Builder
  private node(item: MapNode) {
    Button({ type: ButtonType.Normal }) {
      Text(item.name).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .fontSize(15).fontWeight(FontWeight.Medium)
        .fontColor(item.selected ? $r('app.color.on_accent') : $r('app.color.ink'))
    }.width(NODE_WIDTH).height(NODE_HEIGHT).borderRadius(14).padding({ left: 6, right: 6 })
      .backgroundColor(item.selected ? $r('app.color.accent') :
        item.linked ? $r('app.color.soft') : $r('app.color.canvas'))
      .border({ width: 1, radius: 14, color: item.selected || item.linked ? $r('app.color.accent') : $r('app.color.line') })
      .position({ x: item.x - NODE_WIDTH / 2, y: item.y - NODE_HEIGHT / 2 })
      .accessibilityText('人物 ' + item.name).accessibilitySelected(item.selected)
      .onClick(() => this.onChoose(item.id))
  }

  build() {
    Scroll() {
      Stack({ alignContent: Alignment.TopStart }) {
        ForEach(this.chart.lines, (link: MapLine) => {
          ForEach(link.segments, (segment: MapSegment) => {
            this.connection(segment)
          })
        })
        ForEach(this.chart.labels, (label: MapLabel) => {
          Text(label.text).fontSize(12).fontColor(label.active ? $r('app.color.accent') : $r('app.color.muted'))
            .width(label.width).height(22).textAlign(TextAlign.Center).backgroundColor($r('app.color.card'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .position({ x: label.x - label.width / 2, y: label.y - 11 })
            .hitTestBehavior(HitTestMode.None)
        })
        ForEach(this.chart.nodes, (item: MapNode) => {
          this.node(item)
        })
      }.width(this.chart.width).height(this.chart.height)
    }.width('100%').height(this.chart.height).scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Auto).align(Alignment.Start).backgroundColor($r('app.color.card')).borderRadius(16)
  }
}
