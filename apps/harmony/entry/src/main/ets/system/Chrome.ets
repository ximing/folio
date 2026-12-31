import { common, ConfigurationConstant } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'

export interface WindowChrome {
  background: string
  ink: string
  lightIcons: boolean
}

const LIGHT: WindowChrome = { background: '#F7F7F2', ink: '#203630', lightIcons: false }
const DARK: WindowChrome = { background: '#14201F', ink: '#E0EBE5', lightIcons: true }

let pending: Promise<void> = Promise.resolve()

// The page is laid out inside the safe area. The status bar, navigation bar,
// and the window behind them stay on the launch color until painted explicitly.
export function paintWindow(context: common.Context, chrome: WindowChrome): void {
  pending = pending.then(async () => {
    const screen = await window.getLastWindow(context)
    screen.setWindowBackgroundColor(chrome.background)
    await screen.setWindowSystemBarProperties({
      statusBarColor: chrome.background,
      navigationBarColor: chrome.background,
      statusBarContentColor: chrome.ink,
      navigationBarContentColor: chrome.ink,
      isStatusBarLightIcon: chrome.lightIcons,
      isNavigationBarLightIcon: chrome.lightIcons
    })
  }).catch(() => {})
}

export function themeChrome(context: common.Context, index: number): WindowChrome {
  if (index === 1) return LIGHT
  if (index === 2) return DARK
  try {
    const background = context.resourceManager.getColorByNameSync('canvas')
    const ink = context.resourceManager.getColorByNameSync('ink')
    return { background: hex(background), ink: hex(ink), lightIcons: darkBackground(background) }
  } catch {
    const ability = context as common.UIAbilityContext
    return ability.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK ? DARK : LIGHT
  }
}

function hex(argb: number): string {
  return '#' + (argb >>> 0).toString(16).padStart(8, '0')
}

function darkBackground(argb: number): boolean {
  const red = (argb >>> 16) & 0xff
  const green = (argb >>> 8) & 0xff
  const blue = argb & 0xff
  return red * 299 + green * 587 + blue * 114 < 128000
}
