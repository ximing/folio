export interface Paper {
  name: string
  bg: string
  ink: string
  muted: string
  line: string
  soft: string
  accent: string
  highlight: string
}

export const papers: Paper[] = [
  { name: '纸白', bg: '#FFFFFF', ink: '#203630', muted: '#586C65', line: '#DCE4DD', soft: '#E3EFE8', accent: '#196550', highlight: '#F9E2B3' },
  { name: '暖纸', bg: '#F4ECD8', ink: '#382C1E', muted: '#76644F', line: '#DDD0B5', soft: '#E5D4B6', accent: '#196550', highlight: '#E7C47A' },
  { name: '夜读', bg: '#1C2A28', ink: '#D8E2DB', muted: '#A6BAB0', line: '#354B45', soft: '#234037', accent: '#8ACDB1', highlight: '#714B16' }
]

export class Typesetting {
  paper: number = 0
  font: number = 19
  leading: number = 1.7
  margin: number = 22
  gap: number = 12
  paged: boolean = false
  awake: boolean = false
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
