import { common } from '@kit.AbilityKit'
import { BusinessError, request } from '@kit.BasicServicesKit'
import { Cancellation } from './Transport'

export interface TransferResult {
  status: number
  complete: boolean
}

export function forgetTask(id: string): void {
  if (id) request.agent.remove(id).catch(() => {})
}

// A system task can finish while the ability is suspended or its process is
// gone. Attach listeners before reading the current state to close that race.
export class AgentTransfer extends Cancellation {
  private active?: request.agent.Task
  private finish?: (complete: boolean) => void
  private progress: (bytes: number, paused: boolean) => void
  private offset: number = 0
  private received: number = 0

  constructor(progress: (bytes: number, paused: boolean) => void) {
    super()
    this.progress = progress
  }

  cancel(): void {
    super.cancel()
    if (this.active) forgetTask(this.active.tid)
    this.finish?.(false)
  }

  async pause(paused: boolean): Promise<void> {
    const task = this.active
    if (!task) throw new Error('正在准备或校验文件，请稍后再试')
    try {
      if (paused) await task.pause()
      else await task.resume()
      if (this.active === task) this.progress(this.offset + this.received, paused)
    } catch (_) {
      throw new Error(paused ? '暂时无法暂停下载' : '暂时无法继续下载')
    }
  }

  async check(): Promise<void> {
    const task = this.active
    if (!task) return
    try {
      const info = await request.agent.show(task.tid)
      if (this.active !== task) return
      const progress = info.progress
      if (progress.state === request.agent.State.COMPLETED) this.finish?.(true)
      else if (progress.state === request.agent.State.FAILED || progress.state === request.agent.State.REMOVED ||
        progress.state === request.agent.State.STOPPED) this.finish?.(false)
      else if (progress.state === request.agent.State.INITIALIZED) await task.start()
      else this.report(progress.processed, progress.state === request.agent.State.PAUSED)
    } catch (error) {
      // A transient service outage is not a failed transfer. Keep listening.
      if (this.active === task && (error as BusinessError).code === 21900006) this.finish?.(false)
    }
  }

  private report(bytes: number, paused: boolean): void {
    if (this.cancelled) return
    this.received = bytes
    this.progress(this.offset + bytes, paused)
  }

  async run(context: common.UIAbilityContext, url: string, token: string, path: string, sha: string,
    offset: number, id: string, previousStatus: number, record: (id: string, status: number) => void): Promise<TransferResult> {
    this.ensureActive()
    this.offset = offset
    this.received = 0
    let task: request.agent.Task
    const headers: Record<string, string> = {}
    headers['Authorization'] = 'Bearer ' + token
    headers['Accept-Encoding'] = 'identity'
    if (offset) headers['If-Range'] = '"' + sha + '"'
    const config: request.agent.Config = {
      action: request.agent.Action.DOWNLOAD, mode: request.agent.Mode.BACKGROUND,
      url: url, saveas: path, headers: headers, redirect: false,
      title: 'Folio 离线下载', retry: true, gauge: true, metered: true, roaming: false
    }
    if (offset) config.begins = offset
    try {
      task = id ? await request.agent.getTask(context, id) : await request.agent.create(context, config)
    } catch (error) {
      if (id && (error as BusinessError).code === 21900006) {
        // A task record can expire even after the file has landed.
        return { status: previousStatus, complete: false }
      }
      throw new Error('无法访问系统下载任务，请稍后重试')
    }
    if (id && (task.config.url !== url || task.config.saveas !== path)) {
      record('', 0)
      throw new Error('系统下载记录不匹配，请重新下载')
    }
    if (this.cancelled) {
      forgetTask(task.tid)
      this.ensureActive()
    }

    this.active = task
    let status = previousStatus
    try {
      if (!id) record(task.tid, 0)
      const complete = await new Promise<boolean>((resolve, reject) => {
        this.finish = resolve
        task.on('response', (response: request.agent.HttpResponse) => {
          if (this.active !== task || this.cancelled) return
          status = response.statusCode
          if (status === 200) this.offset = 0
          try {
            record(task.tid, status)
          } catch (_) {
            reject(new Error('无法保存续传位置，请检查可用空间'))
          }
        })
        task.on('completed', () => resolve(true))
        task.on('failed', () => resolve(false))
        task.on('remove', () => resolve(false))
        task.on('progress', (p: request.agent.Progress) => {
          if (this.active === task) this.report(p.processed, p.state === request.agent.State.PAUSED)
        })
        task.on('pause', (p: request.agent.Progress) => {
          if (this.active === task) this.report(p.processed, true)
        })
        task.on('resume', (p: request.agent.Progress) => {
          if (this.active === task) this.report(p.processed, false)
        })
        if (id) this.check().catch(() => resolve(false))
        else task.start().catch(() => resolve(false))
      })
      this.ensureActive()
      return { status: status, complete: complete }
    } catch (error) {
      forgetTask(task.tid)
      throw error as Error
    } finally {
      this.finish = undefined
      this.active = undefined
      try {
        task.off('response')
        task.off('completed')
        task.off('failed')
        task.off('remove')
        task.off('pause')
        task.off('resume')
        task.off('progress')
      } catch (_) {
        // A removed task no longer accepts listener changes.
      }
    }
  }
}
