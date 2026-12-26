import { UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { inbox } from '../system/Launch'

export default class EntryAbility extends UIAbility {
  onCreate(want: Want): void {
    this.onNewWant(want)
  }

  onNewWant(want: Want): void {
    const uri = want.uri ?? ''
    if (uri.startsWith('folio://auth/callback?') && uri.length <= 1024) {
      AppStorage.setOrCreate('loginCallback', uri)
    } else {
      inbox.receive(want).catch(() => {})
    }
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      stage.loadContent('pages/Index').catch(() => {
        console.error('Folio failed to load its main page')
      })
    } catch {
      console.error('Folio window stage unavailable')
    }
  }

  onForeground(): void {
    AppStorage.setOrCreate('active', true)
  }

  onBackground(): void {
    AppStorage.setOrCreate('active', false)
  }
}
