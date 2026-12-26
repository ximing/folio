import { display, window } from '@kit.ArkUI'

export interface FoldGap {
  top: number
  bottom: number
}

export interface FoldScreen {
  width: number
  height: number
  rotation: number
}

export interface Viewport {
  x: number
  y: number
  width: number
  height: number
  density: number
}

// Display rectangles and window origins are in pixels. Only a horizontal
// crease spanning this reader's own viewport can split it into two panes.
export function horizontalGap(rects: display.Rect[], screen: FoldScreen, view: Viewport): FoldGap {
  const scale = view.density
  const empty: FoldGap = { top: 0, bottom: 0 }
  if (!(scale > 0) || view.width <= 0 || view.height <= 0) return empty
  for (const rect of rects) {
    let x = rect.left
    let y = rect.top
    let w = rect.width
    let h = rect.height
    // Some panels report natural-orientation coordinates even when rotated.
    // Never rotate a vertical crease that already spans the display height.
    if (screen.rotation % 2 === 1 && h > w &&
      Math.abs(h - screen.width) < Math.abs(h - screen.height)) {
      y = screen.rotation === 1 ? rect.left : screen.height - rect.left - rect.width
      x = rect.top
      w = rect.height
      h = rect.width
    }
    if (w <= h || x > view.x + scale || x + w < view.x + view.width * scale - scale) continue
    const top = Math.floor((y - view.y) / scale) - 4
    const bottom = Math.ceil((y + h - view.y) / scale) + 4
    if (top >= 160 && view.height - bottom >= 140) return { top: top, bottom: bottom }
  }
  return empty
}

export class Folding {
  private target?: window.Window
  private changed: () => void = () => {}

  start(target: window.Window, callback: () => void): void {
    this.target = target
    this.changed = callback
    try {
      if (!display.isFoldable()) return
      display.on('foldStatusChange', callback)
      display.on('change', callback)
      target.on('windowRectChange', callback)
    } catch (_) {
      // Area changes still provide a fallback on devices without fold events.
    }
  }

  stop(): void {
    if (!this.target) return
    try { display.off('foldStatusChange', this.changed) } catch (_) {}
    try { display.off('change', this.changed) } catch (_) {}
    try { this.target.off('windowRectChange', this.changed) } catch (_) {}
    this.target = undefined
    this.changed = () => {}
  }

  locate(ui: UIContext, area?: Area): FoldGap {
    const none: FoldGap = { top: 0, bottom: 0 }
    try {
      if (!area || !this.target || !display.isFoldable() ||
        display.getFoldStatus() !== display.FoldStatus.FOLD_STATUS_HALF_FOLDED) return none
      const crease = display.getCurrentFoldCreaseRegion()
      const props = this.target.getWindowProperties()
      if (props.displayId !== crease.displayId) return none
      const screen = display.getDisplayByIdSync(crease.displayId)
      const viewport: Viewport = {
        x: props.windowRect.left + ui.vp2px(Number(area.globalPosition.x) || 0),
        y: props.windowRect.top + ui.vp2px(Number(area.globalPosition.y) || 0),
        width: Number(area.width), height: Number(area.height), density: ui.vp2px(1)
      }
      return horizontalGap(crease.creaseRects, { width: screen.width, height: screen.height,
        rotation: screen.rotation }, viewport)
    } catch (_) {
      return none
    }
  }
}
