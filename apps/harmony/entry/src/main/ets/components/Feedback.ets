import { pasteboard } from '@kit.BasicServicesKit'

export function notify(ui: UIContext, message: string): void {
  try {
    ui.getPromptAction().showToast({ message: message })
  } catch {
    // The originating window may have closed during an async operation.
  }
}

export async function copyText(ui: UIContext, value: string, success: string): Promise<void> {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, value)
    await pasteboard.getSystemPasteboard().setData(data)
    notify(ui, success)
  } catch (_) {
    notify(ui, '无法写入剪贴板，请稍后重试')
  }
}
