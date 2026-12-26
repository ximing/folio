import { notify } from '../components/Feedback'
import { DownloadState, folio } from '../data/Folio'
import { Book } from '../data/Models'
import { Paper } from './Paper'

@Component
export struct OfflineButton {
  @Require @Prop book: Book
  @Require @Prop paper: Paper
  @State private percent: number = -1
  @State private saved: boolean = false
  private unsubscribe?: () => void

  aboutToAppear(): void {
    this.unsubscribe = folio.subscribeDownloads((tasks: DownloadState[]) => {
      this.percent = tasks.find((job: DownloadState) => job.bookId === this.book.id)?.percent ?? -1
      this.saved = folio.isOffline(this.book)
    })
  }

  aboutToDisappear(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
  }

  private async download(): Promise<void> {
    const owner = folio.user
    try {
      await folio.download(this.book)
      if (this.unsubscribe && owner === folio.user) notify(this.getUIContext(), '整本书已缓存，可离线阅读')
    } catch (error) {
      if (this.unsubscribe && owner === folio.user) notify(this.getUIContext(), (error as Error).message)
    }
  }

  private choose(): void {
    const ui = this.getUIContext()
    if (this.percent >= 0) {
      ui.showAlertDialog({
        title: '停止缓存本书？', message: '其他书的下载会继续。',
        primaryButton: { value: '继续下载', action: () => {} },
        secondaryButton: { value: '停止', action: () => folio.cancelDownload(this.book.id) }
      })
    } else if (this.saved) {
      notify(ui, '已缓存整本，可在书籍详情中移除')
    } else {
      this.download()
    }
  }

  build() {
    Button(this.percent >= 0 ? this.percent + '%' : this.saved ? '已缓存' : '离线', { type: ButtonType.Normal })
      .fontSize(14).fontWeight(FontWeight.Medium).height(42).padding({ left: 6, right: 6 })
      .backgroundColor(Color.Transparent).fontColor(this.paper.accent)
      .accessibilityText(this.percent >= 0 ? '已下载 ' + this.percent + '%，点按取消下载' :
        this.saved ? '已缓存整本' : '离线缓存整本').onClick(() => this.choose())
  }
}
