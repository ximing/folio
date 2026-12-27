const storage = new LocalStorage()

@Entry(storage)
@Component
struct ContinueCard {
  @LocalStorageProp('heading') heading: string = '从书架开始'
  @LocalStorageProp('writer') writer: string = '打开 Folio 选择一本书'
  @LocalStorageProp('place') place: string = '我的书架'
  @LocalStorageProp('amount') amount: number = 0
  @LocalStorageProp('coverTone') coverTone: string = '#245449'
  @LocalStorageProp('coverImage') coverImage: string = ''
  @LocalStorageProp('resumeKey') resumeKey: string = ''
  @LocalStorageProp('mini') mini: boolean = false

  @Builder
  private cover() {
    Stack() {
      Column() {
        Text(this.heading).fontFamily('serif').fontSize(this.mini ? 10 : 13)
          .maxLines(3).textAlign(TextAlign.Center).fontWeight(FontWeight.Bold).fontColor('#FFFAE3')
        Divider().strokeWidth(1).color('#E2C692').width('55%').margin({ top: 7 })
      }.width('88%').height('90%').padding(4).justifyContent(FlexAlign.Center)
        .border({ width: 0.6, color: '#88E2C692' })
      if (this.coverImage) {
        Image('memory://' + this.coverImage).objectFit(ImageFit.Cover).width('100%').height('100%')
      }
    }.backgroundColor(this.coverTone).borderRadius(5).clip(true)
      .width(this.mini ? 39 : 62).height(this.mini ? 55 : 88)
  }

  build() {
    Column({ space: 7 }) {
      Row({ space: this.mini ? 9 : 16 }) {
        if (this.resumeKey) {
          this.cover()
        } else {
          Image($r('app.media.logo')).width(this.mini ? 39 : 62).height(this.mini ? 39 : 62)
            .borderRadius(this.mini ? 10 : 15)
        }
        Column({ space: 5 }) {
          Text(this.resumeKey ? (this.mini ? '继续阅读' : 'Folio   ·   继续阅读') : 'Folio').fontSize(12).fontWeight(FontWeight.Medium)
            .maxLines(1).fontColor('#27765E')
          Text(this.heading).fontSize(this.mini ? 16 : 20).fontWeight(FontWeight.Bold)
            .fontColor('#163B31').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (!this.mini) {
            Text(this.writer).fontSize(13).fontColor('#537168').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1)
      Row() {
        Text(this.place).fontSize(12).fontColor('#44685C').layoutWeight(1).maxLines(1)
        Text(this.resumeKey ? this.amount + '%' : '打开  ›').fontSize(13).fontWeight(FontWeight.Medium).fontColor('#116650')
      }.width('100%')
      Progress({ value: this.amount, total: 100, type: ProgressType.Linear })
        .width('100%').color('#19765D').backgroundColor('#CDE1D4').style({ strokeWidth: 4 })
    }.width('100%').height('100%').padding(this.mini ? 12 : 15).backgroundColor('#F2F6EC')
      .onClick(() => {
        postCardAction(this, {
          action: 'router', abilityName: 'EntryAbility', params: { folioContinue: this.resumeKey }
        })
      })
  }
}
