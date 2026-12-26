export interface Hit {
  sourceId: string
  sourceName: string
  title: string
  author: string
  url: string
  latestChapter?: string | null
}

export interface SourceProblem {
  sourceName: string
  message: string
}

export interface Results {
  results: Hit[]
  errors: SourceProblem[]
}

export interface Job {
  id: string
  bookId: string | null
  updatedAt: string
  title: string | null
  author: string | null
  sourceName: string | null
  sourceUrl: string
  status: string
  repairMissing: boolean
  autoRefresh: boolean
  totalChapters: number
  fetchedChapters: number
  failedChapters: number
  errorMessage: string | null
  skippedReason: string | null
}

export interface Jobs {
  items: Job[]
  total: number
}

export interface ImportRequest {
  url: string
  title?: string
  author?: string
  sourceId?: string
}

export interface RetryRequest {
  mode: string
}

export const states: string[] = ['', 'running', 'pending', 'partial_completed', 'failed', 'completed', 'skipped', 'cancelled']
export const stateLabels: string[] = ['全部', '同步中', '排队中', '部分完成', '失败', '已完成', '已跳过', '已取消']
export const pageSize = 20

export function hasWork(job: Job): boolean {
  return job.status === 'running' || job.status === 'pending'
}

export function validLink(link: string): boolean {
  return link.length <= 1000 && /^https?:\/\/[^\s/?#]+(?:[/?#]\S*)?$/i.test(link)
}

export function jobPercent(job: Job): number {
  if (job.totalChapters === 0) return job.status === 'completed' ? 100 : 0
  return Math.min(100, Math.round(100 * job.fetchedChapters / job.totalChapters))
}

export function updatedLabel(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const time = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  return '更新于 ' + date.getFullYear() + '-' + month + '-' + day + ' ' + time
}
