export interface Paper {
  name: string
  bg: string
  panel: string
  ink: string
  muted: string
  line: string
  soft: string
  accent: string
  highlight: string
}

export const NIGHT_PAPER: number = 2

export const papers: Paper[] = [
  { name: '纸白', bg: '#FFFFFF', panel: '#F7F9F8', ink: '#203630', muted: '#586C65', line: '#DCE4DD', soft: '#E3EFE8', accent: '#196550', highlight: '#F9E2B3' },
  { name: '暖纸', bg: '#F4ECD8', panel: '#EFE5CE', ink: '#382C1E', muted: '#76644F', line: '#DDD0B5', soft: '#E5D4B6', accent: '#196550', highlight: '#E7C47A' },
  { name: '夜读', bg: '#1C2A28', panel: '#15211F', ink: '#D8E2DB', muted: '#A6BAB0', line: '#354B45', soft: '#234037', accent: '#8ACDB1', highlight: '#714B16' }
]

export interface LayoutPreset {
  name: string
  leading: number
  gap: number
  margin: number
}

export const layoutPresets: LayoutPreset[] = [
  { name: '紧凑', leading: 1.5, gap: 6, margin: 16 },
  { name: '适中', leading: 1.7, gap: 12, margin: 22 },
  { name: '宽松', leading: 2.0, gap: 18, margin: 30 }
]

interface StoredTypesetting {
  paper?: number
  dayPaper?: number
  font?: number
  leading?: number
  margin?: number
  gap?: number
  paged?: boolean
  awake?: boolean
}

export class Typesetting {
  paper: number = 0
  dayPaper: number = 0
  font: number = 19
  leading: number = 1.7
  margin: number = 22
  gap: number = 12
  paged: boolean = false
  awake: boolean = false
}

export function cloneTypesetting(source: Typesetting): Typesetting {
  const copy = new Typesetting()
  copy.paper = source.paper
  copy.dayPaper = source.dayPaper
  copy.font = source.font
  copy.leading = source.leading
  copy.margin = source.margin
  copy.gap = source.gap
  copy.paged = source.paged
  copy.awake = source.awake
  return copy
}

export function readTypesetting(raw: string): Typesetting {
  const result = new Typesetting()
  if (!raw) return result
  try {
    const parsed = JSON.parse(raw) as StoredTypesetting
    if (typeof parsed.paper === 'number' && parsed.paper >= 0 && parsed.paper < papers.length) {
      result.paper = Math.floor(parsed.paper)
    }
    if (typeof parsed.dayPaper === 'number' && parsed.dayPaper >= 0 && parsed.dayPaper < NIGHT_PAPER) {
      result.dayPaper = Math.floor(parsed.dayPaper)
    } else if (result.paper < NIGHT_PAPER) {
      result.dayPaper = result.paper
    }
    if (typeof parsed.font === 'number' && parsed.font >= 14 && parsed.font <= 34) {
      result.font = Math.round(parsed.font)
    }
    if (typeof parsed.leading === 'number' && parsed.leading >= 1.3 && parsed.leading <= 2.5) {
      result.leading = Math.round(parsed.leading * 10) / 10
    }
    if (typeof parsed.margin === 'number' && parsed.margin >= 8 && parsed.margin <= 48) {
      result.margin = Math.round(parsed.margin)
    }
    if (typeof parsed.gap === 'number' && parsed.gap >= 0 && parsed.gap <= 32) {
      result.gap = Math.round(parsed.gap)
    }
    if (typeof parsed.paged === 'boolean') result.paged = parsed.paged
    if (typeof parsed.awake === 'boolean') result.awake = parsed.awake
  } catch (_) {}
  return result
}

export function matchingPreset(settings: Typesetting): number {
  return layoutPresets.findIndex((preset: LayoutPreset) =>
    Math.abs(settings.leading - preset.leading) < 0.05 &&
    settings.gap === preset.gap &&
    settings.margin === preset.margin
  )
}

export function withPreset(settings: Typesetting, index: number): Typesetting {
  const preset = layoutPresets[index]
  const next = cloneTypesetting(settings)
  if (!preset) return next
  next.leading = preset.leading
  next.gap = preset.gap
  next.margin = preset.margin
  return next
}

export function withPaper(settings: Typesetting, index: number): Typesetting {
  const next = cloneTypesetting(settings)
  if (index < 0 || index >= papers.length) return next
  next.paper = index
  if (index < NIGHT_PAPER) next.dayPaper = index
  return next
}

export function isNightPaper(settings: Typesetting): boolean {
  return settings.paper === NIGHT_PAPER
}

export function withNightToggle(settings: Typesetting): Typesetting {
  const next = cloneTypesetting(settings)
  if (next.paper === NIGHT_PAPER) {
    next.paper = next.dayPaper >= 0 && next.dayPaper < NIGHT_PAPER ? next.dayPaper : 0
  } else {
    next.dayPaper = next.paper
    next.paper = NIGHT_PAPER
  }
  return next
}

export class Items<T> implements IDataSource {
  private data: T[] = []
  private listeners: DataChangeListener[] = []

  replace(items: T[]): void {
    this.data = items
    this.listeners.forEach((listener: DataChangeListener) => listener.onDataReloaded())
  }

  totalCount(): number {
    return this.data.length
  }

  getData(i: number): T {
    return this.data[i]
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    this.listeners.push(listener)
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    this.listeners = this.listeners.filter((item: DataChangeListener) => item !== listener)
  }
}
