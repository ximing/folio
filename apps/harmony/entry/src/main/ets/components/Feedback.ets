export function notify(ui: UIContext, message: string): void {
  try {
    ui.getPromptAction().showToast({ message: message })
  } catch {
    // The originating window may have closed during an async operation.
  }
}
