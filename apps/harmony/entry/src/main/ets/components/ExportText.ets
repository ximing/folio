import { common } from '@kit.AbilityKit'
import { picker } from '@kit.CoreFileKit'
import { folio } from '../data/Folio'
import { Book } from '../data/Models'

export function textFilename(title: string): string {
  const safe = title.trim().replace(/\.txt$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[. ]+/, '')
  // Keep even a title made entirely of four-byte characters within 255 bytes.
  const stem = Array.from(safe).slice(0, 62).join('').replace(/[. ]+$/, '')
  return (stem || 'Folio') + '.txt'
}

export async function saveText(context: common.UIAbilityContext, book: Book, current: () => boolean): Promise<boolean> {
  const owner = folio.user
  if (!owner || owner.id !== book.userId) throw new Error('账号已切换')
  await folio.download(book)
  if (!current() || owner !== folio.user || AppStorage.get<boolean>('active') === false) return false

  let uris: string[]
  try {
    const options = new picker.DocumentSaveOptions()
    options.newFileNames = [textFilename(book.title)]
    options.fileSuffixChoices = ['文本文档|.txt']
    uris = await new picker.DocumentViewPicker(context).save(options)
  } catch (_) {
    throw new Error('无法选择保存位置，请稍后重试')
  }
  if (!current() || owner !== folio.user || uris.length !== 1 || !uris[0]) return false
  await folio.exportText(book, uris[0])
  return true
}
