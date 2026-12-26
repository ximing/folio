import { common } from '@kit.AbilityKit'
import { preferences } from '@kit.ArkData'
import { DEFAULT_SERVER, folio } from '../data/Folio'
import { User } from '../data/Models'
import { loginOrigin, normalizeBase, registrationProblem } from '../data/Rules'
import { callbackCode } from '../components/Library'

@Component
export struct Login {
  onLogin: (user: User) => void = () => {}
  @StorageLink('loginCallback') @Watch('consume') callback: string = ''
  @State server: string = folio.baseUrl
  @State email: string = ''
  @State nickname: string = ''
  @State password: string = ''
  @State confirmation: string = ''
  @State token: string = ''
  @State message: string = ''
  @State mode: number = 0
  @State showServer: boolean = false
  @State oidc: boolean = false
  @State register: boolean = false
  @State busy: boolean = false
  @State wide: boolean = false
  private attempt?: preferences.Preferences
  private checkId: number = 0

  aboutToAppear(): void {
    try {
      this.attempt = preferences.getPreferencesSync(this.getUIContext().getHostContext()!, { name: 'oidc_attempt' })
      this.consume()
    } catch {
      this.message = '无法读取统一登录状态，请使用邮箱或访问令牌'
    }
    this.check()
  }

  private editServer(value: string): void {
    this.checkId++
    this.server = value
    this.oidc = false
    this.register = false
    this.mode = 0
    this.password = ''
    this.confirmation = ''
    this.nickname = ''
    this.token = ''
    this.message = ''
  }

  private async check(): Promise<void> {
    const request = ++this.checkId
    this.oidc = false
    this.register = false
    try {
      const origin = loginOrigin(this.server)
      const status = await folio.status(origin)
      if (request !== this.checkId) return
      this.server = origin
      this.message = ''
      this.oidc = status.enabled
      this.register = status.registrationEnabled === true
      this.showServer = false
    } catch (error) {
      if (request === this.checkId && this.showServer) this.message = (error as Error).message
    }
  }

  private async consume(): Promise<void> {
    if (!this.callback || !this.attempt || this.busy) return
    const uri = this.callback
    this.callback = ''
    this.busy = true
    try {
      const elapsed = Date.now() - Number(this.attempt.getSync('at', 0))
      const origin = this.attempt.getSync('origin', '') as string
      this.attempt.clearSync()
      await this.attempt.flush()
      if (!origin || elapsed < 0 || elapsed > 600000) throw new Error('请从 Folio 重新发起统一登录')
      const code = callbackCode(uri)
      if (!code) throw new Error('授权未完成，请确认账号已绑定后再试')
      this.onLogin(await folio.exchange(normalizeBase(origin), code))
    } catch (error) {
      this.message = (error as Error).message
    } finally {
      this.busy = false
    }
  }

  private async openBrowser(): Promise<void> {
    if (this.busy || !this.attempt) return
    this.busy = true
    this.message = ''
    try {
      const origin = loginOrigin(this.server)
      this.attempt.putSync('origin', origin)
      this.attempt.putSync('at', Date.now())
      await this.attempt.flush()
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext
      await context.openLink(origin + '/api/auth/oidc/start?client=mobile')
    } catch {
      try {
        this.attempt.clearSync()
        await this.attempt.flush()
      } catch {
        this.attempt = undefined
      }
      this.message = '无法打开统一登录，请检查浏览器或选用其他方式'
    } finally {
      this.busy = false
      this.consume()
    }
  }

  private async submit(): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.message = ''
    try {
      const origin = loginOrigin(this.server)
      const register = this.mode === 2
      if (register && !this.register) throw new Error('服务器未开放注册')
      if (this.mode === 1 ? !this.token.trim() : (!this.email.trim() || !this.password)) {
        throw new Error('请先填写完整的登录信息')
      }
      if (register) {
        const problem = registrationProblem(this.password, this.confirmation, this.nickname)
        if (problem) throw new Error(problem)
      }
      try {
        this.attempt?.clearSync()
        await this.attempt?.flush()
      } catch {
        this.attempt = undefined
      }
      const user = this.mode === 1 ? await folio.pat(origin, this.token.trim()) :
        await folio.login(origin, this.email.trim(), this.password, register, register ? this.nickname.trim() : '')
      this.password = ''
      this.confirmation = ''
      this.token = ''
      this.onLogin(user)
    } catch (error) {
      this.message = (error as Error).message || '无法登录，请稍后重试'
    } finally {
      this.busy = false
    }
  }

  @Builder
  private welcome() {
    Column({ space: 12 }) {
      Image($r('app.media.logo')).width(64).height(64).borderRadius(16)
      Text('Folio').fontSize(this.wide ? 54 : 40).fontWeight(FontWeight.Bold).fontFamily('serif')
        .fontColor($r('app.color.ink'))
      Text('私人书库  ·  双语阅读').fontSize(15).fontColor($r('app.color.muted'))
    }.padding({ top: 20, bottom: 26 })
  }

  @Builder
  private changeMode(mode: number, label: string) {
    Button(label).fontSize(14).backgroundColor(Color.Transparent).fontColor($r('app.color.accent'))
      .padding({ left: 8, right: 8 }).onClick(() => {
        this.message = ''
        this.mode = mode
        this.password = ''
        this.confirmation = ''
        this.nickname = ''
        this.token = ''
      })
  }

  @Builder
  private form() {
    Scroll() {
      Column({ space: 14 }) {
        if (!this.wide) {
          this.welcome()
        }
        Column({ space: 14 }) {
          Text(['登录书库', '访问令牌登录', '创建账号'][this.mode]).fontSize(23).fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.ink')).width('100%').margin({ bottom: 4 })
          if (this.mode === 1) {
            TextInput({ text: this.token, placeholder: '个人访问令牌' }).type(InputType.Password)
              .height(50).borderRadius(12).onChange(value => { this.token = value }).onSubmit(() => this.submit())
          } else {
            TextInput({ text: this.email, placeholder: '邮箱' }).type(InputType.Email).maxLength(255)
              .height(50).borderRadius(12).onChange(value => { this.email = value })
            if (this.mode === 2) {
              TextInput({ text: this.nickname, placeholder: '昵称（选填）' }).maxLength(64)
                .height(50).borderRadius(12).onChange(value => { this.nickname = value })
            }
            TextInput({ text: this.password, placeholder: this.mode === 2 ? '密码，至少 8 位' : '密码' })
              .type(InputType.Password).maxLength(128).height(50).borderRadius(12)
              .onChange(value => { this.password = value }).onSubmit(() => { if (this.mode === 0) this.submit() })
            if (this.mode === 2) {
              TextInput({ text: this.confirmation, placeholder: '再次输入密码' }).type(InputType.Password)
                .maxLength(128).height(50).borderRadius(12)
                .onChange(value => { this.confirmation = value }).onSubmit(() => this.submit())
            }
          }
          if (this.message) {
            Text(this.message).fontColor($r('app.color.danger')).fontSize(14).width('100%')
          }
          Button(this.busy ? '请稍候…' : this.mode === 2 ? '注册并登录' : '登录').width('100%').height(48)
            .borderRadius(12).backgroundColor($r('app.color.accent')).fontColor($r('app.color.on_accent'))
            .onClick(() => this.submit())
          if (this.mode === 0 && this.oidc && this.attempt) {
            Button('统一账号登录').width('100%').height(48).borderRadius(12)
              .backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
              .onClick(() => this.openBrowser())
          }
          Row() {
            if (this.mode === 0) {
              this.changeMode(1, '访问令牌登录')
              if (this.register) {
                Blank()
                this.changeMode(2, '注册账号')
              }
            } else {
              this.changeMode(0, '返回邮箱登录')
            }
          }.width('100%')
          if (this.showServer) {
            TextInput({ text: this.server, placeholder: 'https://…' }).type(InputType.URL)
              .borderRadius(12).onChange(value => this.editServer(value)).onSubmit(() => this.check())
            Row({ space: 6 }) {
              Button('恢复默认').layoutWeight(1).fontSize(14).backgroundColor(Color.Transparent)
                .fontColor($r('app.color.accent')).onClick(() => {
                  this.editServer(DEFAULT_SERVER)
                  this.check()
                })
              Button('检查连接').layoutWeight(1).fontSize(14).backgroundColor($r('app.color.soft'))
                .fontColor($r('app.color.accent')).onClick(() => this.check())
            }.width('100%')
          } else {
            Text('服务器   ' + this.server.replace('https://', '') + '   ›').maxLines(2)
              .fontSize(14).fontColor($r('app.color.muted')).padding(8).onClick(() => {
                this.showServer = true
                this.editServer(this.server)
              })
          }
        }.width('100%').backgroundColor($r('app.color.card')).borderRadius(24)
          .padding(this.wide ? 32 : 20).enabled(!this.busy)
      }.width('100%').constraintSize({ maxWidth: 464 }).padding(18)
    }.height('100%').layoutWeight(1).scrollBar(BarState.Off)
  }

  build() {
    Stack() {
      Image($r('app.media.river')).objectFit(ImageFit.Cover).opacity(0.45).height('100%').width('100%')
      Row() {
        if (this.wide) {
          Column() { this.welcome() }.width('43%')
        }
        this.form()
      }.width('100%').height('100%').constraintSize({ maxWidth: 1080 })
    }.width('100%').height('100%').backgroundColor($r('app.color.canvas'))
      .onAreaChange((_, area) => { this.wide = Number(area.width) >= 760 })
  }
}
