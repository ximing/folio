import { Book } from '../data/Models'
import { coverColor } from './Library'

@Component
export struct BookCover {
  @Require @Prop book: Book
  @Prop coverSize: number = 100
  @Prop hideImage: boolean = false
  @State failedUrl: string = ''

  build() {
    Stack() {
      Column() {
        Text(this.book.title).fontSize(this.coverSize * 0.154).lineHeight(this.coverSize * 0.224)
          .fontFamily('serif').fontWeight(FontWeight.Bold).fontColor('#FFF9E8')
          .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis }).textAlign(TextAlign.Center)
        Text(this.book.author || '佚名').fontSize(this.coverSize * 0.093).fontColor('#EDE1CB')
          .margin({ top: 6 }).maxLines(1)
        Blank()
        Path().commands('M0 33 Q20 41 40 29 T75 24 T105 12 M0 37 Q20 45 40 33 T75 28 T105 16 M0 41 Q20 49 40 37 T75 32 T105 20 M0 45 Q20 53 40 41 T75 36 T105 24 M0 49 Q20 57 40 45 T75 40 T105 28 M62 16a7 7 0 1 1 .1 0')
          .width(100).height(54).fill('transparent').stroke('#DABF93').strokeWidth(1)
          .scale({ x: this.coverSize / 100, y: this.coverSize / 100, centerY: '100%' })
      }.width('100%').height('100%').padding({ top: this.coverSize * 0.16, left: 8, right: 6, bottom: 5 }).clip(true)
      Row().width('88%').height('92%').border({ color: '#88E7C994', width: 0.8 })
      Row().width('4%').height('100%').backgroundColor('#44202120').position({ x: 0, y: 0 })
      if (!this.hideImage && this.book.coverUrl?.startsWith('https://') && this.book.coverUrl !== this.failedUrl) {
        Image(this.book.coverUrl).width('100%').height('100%').objectFit(ImageFit.Cover)
          .onError(() => { this.failedUrl = this.book.coverUrl ?? '' })
      }
    }
    .width(this.coverSize).height(this.coverSize * 1.42).backgroundColor(coverColor(this.book.title))
    .clip(true).borderRadius({ topLeft: 3, bottomLeft: 3, topRight: 7, bottomRight: 7 })
    .accessibilityGroup(true).accessibilityText(this.book.title)
  }
}
