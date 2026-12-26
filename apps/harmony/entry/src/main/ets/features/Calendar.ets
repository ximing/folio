export interface Summary {
  today: string
  todayActiveSeconds: number
  totalActiveSeconds: number
  monthActiveSeconds: number
  yearActiveSeconds: number
  readingDays: number
  bookCount: number
  year: number
  month: number
}

export interface CalendarDay {
  date: string
  activeSeconds: number
}

export interface Month {
  year: number
  month: number
  days: CalendarDay[]
}

export interface DayCell extends CalendarDay {
  day: number
}

export interface ReadingBook {
  bookId: string
  title: string
  author: string
  activeSeconds: number
  sessions?: number
  readingDays?: number
  lastReadOn?: string
}

export interface Day extends CalendarDay {
  books: ReadingBook[]
}

export interface MonthTotal {
  month: number
  activeSeconds: number
}

export interface Year {
  year: number
  totalActiveSeconds: number
  months: MonthTotal[]
  books: ReadingBook[]
  readingDays: number
  bookCount: number
}

export function monthGrid(data: Month): DayCell[] {
  const blanks = new Date(Date.UTC(data.year, data.month - 1, 1)).getUTCDay()
  const length = new Date(Date.UTC(data.year, data.month, 0)).getUTCDate()
  const prefix = data.year + '-' + String(data.month).padStart(2, '0') + '-'
  const cells: DayCell[] = []
  for (let i = 0; i < blanks; i++) {
    cells.push({ date: '', day: 0, activeSeconds: 0 })
  }
  for (let day = 1; day <= length; day++) {
    const date = prefix + String(day).padStart(2, '0')
    const found = data.days.find((item: CalendarDay) => item.date === date)
    cells.push({ day: day, date: date, activeSeconds: found?.activeSeconds ?? 0 })
  }
  return cells
}

export function duration(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours) return hours + ' 小时' + (minutes ? ' ' + minutes + ' 分' : '')
  return minutes ? minutes + ' 分钟' : seconds + ' 秒'
}
