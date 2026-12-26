import { util } from '@kit.ArkTS'
import { fileIo as fs } from '@kit.CoreFileKit'
import { formInfo, formProvider } from '@kit.FormKit'
import { image } from '@kit.ImageKit'
import { http } from '@kit.NetworkKit'
import { Book, Progress } from '../data/Models'
import { discard, keyHash, replaceText } from '../data/Storage'
import { PICTURE, readRecent, sendCard, STATE, WIDGET } from './Binding'
import { Recent, recentBook, resumeTarget } from './Recent'

async function thumbnail(url: string): Promise<ArrayBuffer> {
  const request = http.createHttp()
  try {
    const response = await request.request(url, {
      usingCache: false, maxLimit: 6 * 1024 * 1024, connectTimeout: 4000, readTimeout: 5000,
      expectDataType: http.HttpDataType.ARRAY_BUFFER
    })
    if (response.responseCode !== 200 || !(response.result instanceof ArrayBuffer)) throw new Error('封面不可用')
    const source = image.createImageSource(response.result)
    try {
      const pixel = await source.createPixelMap({ desiredSize: { width: 228, height: 324 } })
      try {
        const packer = image.createImagePacker()
        try {
          return await packer.packToData(pixel, { format: 'image/jpeg', quality: 85 })
        } catch (_) {
          throw new Error('无法生成封面缩略图')
        } finally {
          await packer.release()
        }
      } finally {
        await pixel.release()
      }
    } finally {
      await source.release()
    }
  } catch (_) {
    throw new Error('封面不可用')
  } finally {
    request.destroy()
  }
}

function writePicture(path: string, content: ArrayBuffer): void {
  const temp = path + '.part'
  try {
    const file = fs.openSync(temp, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.WRITE_ONLY)
    try {
      if (fs.writeSync(file.fd, content) !== content.byteLength) throw new Error('封面未写完')
    } finally {
      fs.closeSync(file)
    }
    fs.renameSync(temp, path)
  } catch (_) {
    discard(temp)
    throw new Error('封面不可用')
  }
}

// Persist one small display record and one thumbnail. Never open a book ID
// supplied by an external Want. Only a ticket in the current snapshot works.
export class Publisher {
  private dir: string = ''
  private owner: string = ''
  private userId: string = ''
  private record: Recent | null = null
  private pendingCover: string = ''
  private retryCoverAt: number = 0
  private dirty: boolean = false
  private busy: boolean = false

  bind(dir: string, server: string, user: string): void {
    this.dir = dir
    this.userId = user
    this.owner = user ? keyHash(server + '\n' + user) : ''
    this.record = readRecent(dir)
    if (!user || this.record?.owner !== this.owner) this.reset()
    else this.refresh()
  }

  logout(): void {
    this.owner = ''
    this.userId = ''
    this.reset()
  }

  private reset(): void {
    this.pendingCover = ''
    this.retryCoverAt = 0
    this.record = null
    try { discard(this.dir + STATE) } catch (_) {}
    try { discard(this.dir + PICTURE) } catch (_) {}
    this.refresh()
  }

  target(ticket: string): string {
    return resumeTarget(this.record, this.owner, ticket)
  }

  recent(book: Book | null, point?: Progress): void {
    if (!this.owner) return
    if (!book) {
      if (this.record) this.reset()
      return
    }
    if (book.userId !== this.userId) return
    const progress = point ?? book.readingProgress
    if (!progress) return
    try {
      const old = this.record
      const ticket = old?.id === book.id ? old.ticket : util.generateRandomUUID()
      const url = book.coverUrl ?? ''
      const cover = book.coverKey || url ? keyHash(book.id + '\n' + (book.coverKey || url.split('?')[0])) : ''
      const next = recentBook(this.owner, book, progress, ticket, cover)
      if (!point && old && old.updated > next.updated) return
      const changedCover = old?.cover !== cover
      if (changedCover) {
        this.pendingCover = ''
        this.retryCoverAt = 0
        discard(this.dir + PICTURE)
      }
      if (!old || JSON.stringify(old) !== JSON.stringify(next)) {
        replaceText(this.dir + STATE, JSON.stringify(next))
        this.record = next
        if (changedCover || old?.id !== next.id || old.chapter !== next.chapter || old.progress !== next.progress ||
          old.title !== next.title || old.author !== next.author) this.refresh()
      }
      if (cover && Date.now() >= this.retryCoverAt && /^https:\/\/[^\/@\s]+\//i.test(url) && !fs.accessSync(this.dir + PICTURE) && this.pendingCover !== cover) {
        this.pendingCover = cover
        this.fetchPicture(ticket, cover, url)
      }
    } catch (_) {
      // Widget availability or disk pressure must never affect reading progress.
    }
  }

  private async fetchPicture(ticket: string, key: string, url: string): Promise<void> {
    try {
      const content = await thumbnail(url)
      if (this.record?.ticket !== ticket || this.record?.cover !== key) return
      writePicture(this.dir + PICTURE, content)
      this.refresh()
    } catch (_) {
      if (this.record?.ticket === ticket && this.record?.cover === key) this.retryCoverAt = Date.now() + 60000
      // The typographic cover remains usable offline and after signed-URL expiry.
    } finally {
      if (this.pendingCover === key) this.pendingCover = ''
    }
  }

  private async refresh(): Promise<void> {
    this.dirty = true
    if (this.busy) return
    this.busy = true
    try {
      while (this.dirty) {
        this.dirty = false
        const forms = await formProvider.getPublishedRunningFormInfos()
        for (const form of forms) {
          if (form.formName === WIDGET) {
            await sendCard(this.dir, form.formId, form.dimension === formInfo.FormDimension.Dimension_2_2).catch(() => {})
          }
        }
      }
    } catch (_) {
      // No desktop or the form service is temporarily unavailable.
    } finally {
      this.busy = false
    }
  }
}
