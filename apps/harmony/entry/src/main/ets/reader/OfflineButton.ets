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
  @State private paused: boolean = false
  @State private partial: number = -1
  @State private update: boolean = false
  private unsubscribe?: () => void

  aboutToAppear(): void {
    this.unsubscribe = folio.subscribeDownloads((tasks: DownloadState[]) => {
      const task = tasks.find((job: DownloadState) => job.bookId === this.book.id)
      this.percent = task?.percent ?? -1
      this.paused = task?.paused ?? false
      if (!task) {
        this.saved = folio.isOffline(this.book)
        this.partial = this.saved ? -1 : folio.partialPercent(this.book)
        this.update = !this.saved && folio.hasOfflineUpdate(this.book)
      }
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

  private async changePause(pause: boolean): Promise<void> {
    try {
      if (pause) await folio.pauseDownload(this.book.id)
      else await folio.resumeDownload(this.book.id)
    } catch (error) {
      if (this.unsubscribe) notify(this.getUIContext(), (error as Error).message)
    }
  }

  private choose(): void {
    const ui = this.getUIContext()
    if (this.percent >= 0) {
      const pause = !this.paused
      ui.showAlertDialog({
        title: (pause ? '正在缓存' : '下载已暂停') + ' · ' + this.percent + '%',
        message: '暂停会保留已下载部分，取消下载会删除未完成的部分。',
        primaryButton: { value: pause ? '暂停' : '继续下载', action: () => this.changePause(pause) },
        secondaryButton: { value: '取消下载', action: () => folio.cancelDownload(this.book.id) }
      })
    } else if (this.saved) {
      notify(ui, '已缓存整本，可在书籍详情中移除')
    } else {
      this.download()
    }
  }

  private caption(): string {
    if (this.percent >= 0) return this.paused ? '已暂停' : this.percent + '%'
    if (this.partial >= 0) return '续传'
    if (this.update) return '更新'
    return this.saved ? '已缓存' : '离线'
  }

  build() {
    Button(this.caption(), { type: ButtonType.Normal })
      .fontSize(14).fontWeight(FontWeight.Medium).height(42).padding({ left: 6, right: 6 })
      .backgroundColor(Color.Transparent).fontColor(this.paper.accent)
      .accessibilityText(this.percent >= 0 ? this.caption() + '，点按管理下载' :
        this.partial >= 0 ? '已下载 ' + this.partial + '%，点按续传' :
        this.saved ? '已缓存整本' : this.update ? '更新离线版本' : '离线缓存整本').onClick(() => this.choose())
  }
}
