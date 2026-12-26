import { ApiError, Cancellation, folio } from '../data/Folio'
import { Direction, SavedModel } from '../features/ModelForm'
import { fingerprint, nextBatch, segments, Segment } from './Reading'

export interface Preference extends Direction {
  mode: string
  cacheKey: string
  dirty?: boolean
}

export function original(pair?: Direction | null): Preference {
  return {
    mode: 'original', sourceLanguage: pair?.sourceLanguage ?? 'zh',
    targetLanguage: pair?.targetLanguage ?? 'en', cacheKey: ''
  }
}

interface PreferenceInput extends Direction {
  mode: string
}

interface CacheInput extends Direction {
  chapterFingerprint: string
}

interface TranslationInput extends Direction {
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

export async function preferences(book: string, signal: Cancellation, change?: Preference): Promise<Preference> {
  const url = '/api/books/' + encodeURIComponent(book) + '/translation'
  if (change) {
    const body: PreferenceInput = {
      mode: change.mode, sourceLanguage: change.sourceLanguage, targetLanguage: change.targetLanguage
    }
    return folio.request<Preference>(url, 'PUT', body, signal)
  }
  const saved = await folio.request<Preference | null>(url, 'GET', undefined, signal)
  if (saved) return saved
  if (signal.cancelled) throw new Error('已取消')
  // Inherit the direction only. Never save a book preference or start a paid
  // translation just because the account has a model configured.
  const model = await folio.request<SavedModel | null>('/api/me/translation', 'GET', undefined, signal)
  return original(model)
}

// Server DELETE rotates the cache version and switches the book to original.
// Mirror this state before any fallible work so a failed PUT cannot replay
// the previous model or show a stale local translation.
export async function resetTranslations(book: string, previous: Preference, restart: () => boolean,
  signal: Cancellation): Promise<Preference> {
  const owner = folio.user
  await folio.request<void>('/api/books/' + encodeURIComponent(book) + '/translations', 'DELETE', undefined, signal)
  if (owner !== folio.user) throw new Error('账号已切换')
  const cleared = original(previous)
  remember(book, cleared)
  try {
    await folio.clearTranslations(book)
  } catch (_) {
    throw new Error('云端译文已清空，本机清理失败，请重试')
  }
  if (!restart() || previous.mode === 'original' || signal.cancelled || owner !== folio.user) return cleared
  try {
    return await preferences(book, signal, previous)
  } catch (error) {
    throw new Error('译文已清空，未能重新开启翻译。' + (error as Error).message)
  }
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
  private presented: boolean = false
  private loaded: boolean = false
  private offline: boolean
  private cacheOnly: boolean
  private update: (lines: (string | null)[], failure: string) => boolean
  private signal: Cancellation = new Cancellation()

  constructor(book: string, chapter: number, rows: string[], pref: Preference, offline: boolean,
    update: (lines: (string | null)[], failure: string) => boolean, cacheOnly: boolean = false) {
    this.base = '/api/books/' + encodeURIComponent(book) + '/chapters/' + chapter
    this.pref = pref
    this.parts = segments(rows)
    this.checksum = fingerprint(rows)
    this.key = 'translation-' + book + '-' + chapter + '-' + this.checksum + '-' + pref.cacheKey
    this.update = update
    this.offline = offline
    this.cacheOnly = cacheOnly
    this.lines = new Array<string | null>(rows.length).fill(null)
    try {
      const raw = folio.read(this.key)
      if (raw) {
        const local = JSON.parse(raw) as Cache
        if (this.valid(local)) this.lines = local.lines
      }
    } catch (_) {}
  }

  private valid(cache: Cache): boolean {
    return !!cache.cacheKey && cache.cacheKey === this.pref.cacheKey &&
      Array.isArray(cache.lines) && cache.lines.length === this.lines.length &&
      cache.lines.every((row: string | null) => row === null || (typeof row === 'string' && !!row.trim()))
  }

  cancel(): void {
    this.signal.cancel()
  }

  focus(first: number, last: number): void {
    this.first = first
    this.last = Math.max(first, last)
    if (this.pending || this.signal.cancelled) return
    // Both local and server translations may change which paragraphs fit on
    // the current page. After a layout change, wait for the next focus call
    // from Surface instead of sending paragraphs from the old page.
    if (!this.presented) {
      this.presented = true
      if (this.update(this.lines.slice(), '')) return
    }
    this.pump()
  }

  private publish(): boolean {
    const cache: Cache = { lines: this.lines, cacheKey: this.pref.cacheKey }
    try {
      folio.write(this.key, JSON.stringify(cache))
    } catch (_) {}
    return this.update(this.lines.slice(), '')
  }

  private async pump(): Promise<void> {
    this.pending = true
    try {
      if (!this.loaded) {
        if (this.offline) {
          if (this.cacheOnly || this.lines.every((line: string | null) => !!line)) return
          throw new Error('当前仅显示本机缓存的译文')
        }
        const query: CacheInput = {
          chapterFingerprint: this.checksum,
          sourceLanguage: this.pref.sourceLanguage, targetLanguage: this.pref.targetLanguage
        }
        const cache = await folio.request<Cache>(this.base + '/translations', 'POST', query, this.signal)
        if (this.signal.cancelled) return
        if (!this.valid(cache)) throw new Error('章节或翻译设置已更改，请重新加载')
        this.lines = cache.lines
        this.loaded = true
        if (this.publish()) return
      }
      // Search jumps may inspect existing bilingual rows, but must never
      // send new text to the model merely because a result was selected.
      if (this.cacheOnly) return
      while (!this.signal.cancelled) {
        const batch = nextBatch(this.parts, this.lines, this.partial, this.first, this.last)
        if (!batch) return
        const input: TranslationInput = {
          sourceLanguage: this.pref.sourceLanguage, targetLanguage: this.pref.targetLanguage,
          start: batch.start, paragraphs: batch.paragraphs, cacheKey: this.pref.cacheKey
        }
        const result = await folio.request<TranslationResponse>(this.base + '/translate', 'POST', input, this.signal)
        if (this.signal.cancelled) return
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
        if (this.publish()) return
      }
    } catch (err) {
      if (!this.signal.cancelled) {
        this.cancel()
        const complete = this.lines.every((line: string | null) => !!line)
        const cached = complete && (err as ApiError).status === 0
        this.update(this.lines.slice(), cached ? '' : (err as Error).message || '未能加载译文')
      }
    } finally {
      this.pending = false
    }
  }
}
