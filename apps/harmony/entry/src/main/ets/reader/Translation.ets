import { folio } from '../data/Folio'
import { fingerprint, nextBatch, segments, Segment } from './Reading'

export interface Preference {
  mode: string
  sourceLanguage: string
  targetLanguage: string
  cacheKey: string
  dirty?: boolean
}

export function original(): Preference {
  return { mode: 'original', sourceLanguage: 'zh', targetLanguage: 'en', cacheKey: '' }
}

interface PreferenceInput {
  mode: string
  sourceLanguage: string
  targetLanguage: string
}

interface CacheInput {
  sourceLanguage: string
  targetLanguage: string
  chapterFingerprint: string
}

interface TranslationInput {
  sourceLanguage: string
  targetLanguage: string
  cacheKey: string
  start: number
  paragraphs: string[]
}

interface Cache {
  lines: (string | null)[]
  cacheKey: string
}

interface TranslationResponse {
  translations: string[]
}

export function localPreference(book: string): Preference {
  try {
    const stored = folio.read('translation-mode-' + book)
    if (stored) return JSON.parse(stored) as Preference
  } catch (_) {}
  return original()
}

export function remember(book: string, preference: Preference): void {
  folio.write('translation-mode-' + book, JSON.stringify(preference))
}

export async function preferences(book: string, change?: Preference): Promise<Preference> {
  const url = '/api/books/' + encodeURIComponent(book) + '/translation'
  if (change) {
    const body: PreferenceInput = {
      mode: change.mode, sourceLanguage: change.sourceLanguage, targetLanguage: change.targetLanguage
    }
    return folio.request<Preference>(url, 'PUT', body)
  }
  return (await folio.request<Preference | null>(url)) ?? original()
}

// Only the currently displayed chapter owns a queue. Check cancelled after
// every await so closing the book cannot start another paid batch.
export class Translation {
  private base: string
  private pref: Preference
  private parts: Segment[]
  private partial: string[] = []
  private lines: (string | null)[] = []
  private checksum: string
  private key: string
  private first: number = 0
  private last: number = 0
  private pending: boolean = false
  private loaded: boolean = false
  private offline: boolean
  private update: (lines: (string | null)[], failure: string) => void
  cancelled: boolean = false

  constructor(book: string, chapter: number, rows: string[], pref: Preference, offline: boolean,
    update: (lines: (string | null)[], failure: string) => void) {
    this.base = '/api/books/' + encodeURIComponent(book) + '/chapters/' + chapter
    this.pref = pref
    this.parts = segments(rows)
    this.checksum = fingerprint(rows)
    this.key = 'translation-' + book + '-' + chapter + '-' + this.checksum + '-' + pref.cacheKey
    this.update = update
    this.offline = offline
    this.lines = new Array<string | null>(rows.length).fill(null)
    try {
      const raw = folio.read(this.key)
      if (raw) {
        const local = JSON.parse(raw) as Cache
        if (this.valid(local)) this.lines = local.lines
      }
    } catch (_) {}
    this.update(this.lines.slice(), '')
  }

  private valid(cache: Cache): boolean {
    return !!cache.cacheKey && cache.cacheKey === this.pref.cacheKey &&
      Array.isArray(cache.lines) && cache.lines.length === this.lines.length &&
      cache.lines.every((row: string | null) => row === null || (typeof row === 'string' && !!row.trim()))
  }

  focus(first: number, last: number): void {
    this.first = first
    this.last = Math.max(first, last)
    if (!this.pending && !this.cancelled) this.pump()
  }

  private publish(): void {
    const cache: Cache = { lines: this.lines, cacheKey: this.pref.cacheKey }
    this.update(this.lines.slice(), '')
    try {
      folio.write(this.key, JSON.stringify(cache))
    } catch (_) {}
  }

  private async pump(): Promise<void> {
    this.pending = true
    try {
      if (!this.loaded) {
        if (this.offline) throw new Error('当前仅显示本机缓存的译文')
        const query: CacheInput = {
          chapterFingerprint: this.checksum,
          sourceLanguage: this.pref.sourceLanguage, targetLanguage: this.pref.targetLanguage
        }
        const cache = await folio.request<Cache>(this.base + '/translations', 'POST', query)
        if (this.cancelled) return
        if (!this.valid(cache)) throw new Error('章节或翻译设置已更改，请重新加载')
        this.lines = cache.lines
        this.loaded = true
        this.publish()
      }
      while (!this.cancelled) {
        const batch = nextBatch(this.parts, this.lines, this.partial, this.first, this.last)
        if (!batch) return
        const input: TranslationInput = {
          sourceLanguage: this.pref.sourceLanguage, targetLanguage: this.pref.targetLanguage,
          start: batch.start, paragraphs: batch.paragraphs, cacheKey: this.pref.cacheKey
        }
        const result = await folio.request<TranslationResponse>(this.base + '/translate', 'POST', input)
        if (this.cancelled) return
        if (result.translations.length !== input.paragraphs.length ||
          result.translations.some((line: string) => !line.trim())) throw new Error('译文段落不完整')
        result.translations.forEach((line: string, offset: number) => {
          const i = offset + input.start
          const paragraph = this.parts[i].paragraph
          this.partial[i] = line.trim()
          if (this.parts[i + 1]?.paragraph === paragraph) return
          let start = i
          while (start > 0 && this.parts[start - 1].paragraph === paragraph) start--
          const spacer = ['zh', 'ja'].includes(input.targetLanguage) ? '' : ' '
          this.lines[paragraph] = this.partial.slice(start, i + 1).join(spacer)
        })
        this.publish()
      }
    } catch (err) {
      if (!this.cancelled) {
        this.cancelled = true
        this.update(this.lines.slice(), (err as Error).message || '未能加载译文')
      }
    } finally {
      this.pending = false
    }
  }
}
