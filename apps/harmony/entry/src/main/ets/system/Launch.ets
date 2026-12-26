import { Want } from '@kit.AbilityKit'
import { systemShare } from '@kit.ShareKit'
import { describeText, SelectedText } from '../features/ImportFile'

export const INBOX = 'folioInbox'

export interface Launch {
  file: SelectedText | null
  ticket: string
  error: string
}

// An exported Ability can be invoked explicitly, bypassing skill matching.
// Accept only the URI of an external provider, never an internal sandbox path.
export function sharedDocument(uri: string): boolean {
  if (uri.length > 8192 || /[\x00-\x1f\\?#]/.test(uri)) return false
  const match = /^file:\/\/([a-zA-Z0-9_.-]+)\/(.+)$/i.exec(uri)
  if (!match || match[1].toLowerCase() === 'plus.aimo.folio' || !/^[a-z0-9_]/i.test(match[1])) return false
  try {
    const path = decodeURIComponent(match[2])
    return !/[\x00-\x1f\\]/.test(path) && !/(^|\/)\.{1,2}(\/|$)/.test(path) && /\.txt$/i.test(path)
  } catch (_) {
    return false
  }
}

export async function sharedText(want: Want): Promise<SelectedText> {
  let uri = want.uri ?? ''
  if (want.action === 'ohos.want.action.sendData') {
    let records: systemShare.SharedRecord[] = []
    try {
      records = (await systemShare.getSharedData(want)).getRecords()
    } catch (_) {
      throw new Error('系统未提供可读取的分享文件')
    }
    if (records.length !== 1) throw new Error('请选择一个 TXT 文件')
    uri = records[0].uri ?? ''
  } else if (want.action !== 'ohos.want.action.viewData') {
    throw new Error('不支持此打开方式')
  }
  if (!sharedDocument(uri)) throw new Error('请选择一个 TXT 文档')
  return describeText(uri)
}

// Keep file grants in memory only, including while waiting for authentication.
// One signal drives both cold starts and onNewWant on a running singleton.
class Inbox {
  private revision: number = 0
  private pending: Launch | null = null

  take(): Launch | null {
    const value = this.pending
    this.pending = null
    return value
  }

  clear(): void {
    this.revision++
    this.pending = null
  }

  async receive(want: Want): Promise<void> {
    const ticket = want.parameters?.['folioContinue']
    const share = want.action === 'ohos.want.action.sendData' ||
      (want.action === 'ohos.want.action.viewData' && !!want.uri?.startsWith('file:'))
    if (!share && typeof ticket !== 'string') return
    this.clear()
    const seq = this.revision
    const launch: Launch = { file: null, ticket: '', error: '' }
    if (share) {
      try {
        launch.file = await sharedText(want)
      } catch (_) {
        launch.error = '无法打开分享的文件，请分享单个非空 TXT 文档，或在找书页重新选择'
      }
    } else if (typeof ticket === 'string') {
      launch.ticket = ticket
    }
    if (seq !== this.revision) return
    this.pending = launch
    AppStorage.setOrCreate(INBOX, seq)
  }
}

export const inbox = new Inbox()
