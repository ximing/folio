import { common } from '@kit.AbilityKit'
import { util } from '@kit.ArkTS'
import { fileIo as fs, fileUri, hash, picker } from '@kit.CoreFileKit'
import { ApiError, Cancellation, folio } from '../data/Folio'
import { Book } from '../data/Models'

export interface SelectedText {
  uri: string
  filename: string
  size: number
  duplicateDigest?: string
}

export interface SuggestedTitle {
  title: string
  author: string
}

// Keep the suggestions editable, consistent with the Web upload form.
export function suggestTitle(filename: string): SuggestedTitle {
  const stem = filename.replace(/\.txt$/i, '').trim()
  const match = stem.match(/^《([^》]+)》\s*(?:(?:作者|著)\s*[：:]\s*|[-—–_]\s*|by\s+)?(.*)$/i) ??
    stem.match(/^(.+?)\s*[（(]([^)）]+)[)）]$/) ?? stem.match(/^(.+?)\s*[-—–_]\s*(.+)$/)
  const title = (match ? match[1] : stem).trim().replace(/^《|》$/g, '').trim()
  const author = match ? match[2].trim().replace(/^(?:作者|著)\s*[：:]\s*/, '').trim() : ''
  return { title: title.slice(0, 200).replace(/[\uD800-\uDBFF]$/, ''),
    author: author.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '') }
}

async function inspect(uri: string, path: string = '', expectedSize: number = 0): Promise<number> {
  try {
    const source = await fs.open(uri, fs.OpenMode.READ_ONLY)
    try {
      const info = await fs.stat(source.fd)
      if (!info.isFile() || info.size <= 0) throw new Error('文件为空或无法读取，请重新选择')
      if (path) {
        if (info.size !== expectedSize) throw new Error('文件已变化，请重新选择')
        await fs.copyFile(source.fd, path)
        const copied = await fs.stat(path)
        if (copied.size !== expectedSize) throw new Error('文件复制不完整，请重新选择')
      }
      return info.size
    } finally {
      await fs.close(source)
    }
  } catch (_) {
    throw new Error(path ? '无法复制所选文件，请检查剩余空间并重新选择' : '文件为空或无法读取，请重新选择')
  }
}

export async function chooseText(context: common.UIAbilityContext): Promise<SelectedText | null> {
  const options = new picker.DocumentSelectOptions()
  options.fileSuffixFilters = ['文本文件|.txt']
  options.maxSelectNumber = 1
  const uris = await new picker.DocumentViewPicker(context).select(options)
  if (uris.length !== 1 || !uris[0]) return null
  return describeText(uris[0])
}

export async function describeText(uri: string): Promise<SelectedText> {
  if (!uri.startsWith('file://')) throw new Error('请选择有效的 TXT 文件')
  const filename = new fileUri.FileUri(uri).name
  if (!/\.txt$/i.test(filename) || /[\/\\"\x00-\x1f\x7f]/.test(filename)) {
    throw new Error('请选择有效的 TXT 文件')
  }
  return { uri: uri, filename: filename, size: await inspect(uri) }
}

async function fingerprint(path: string): Promise<string> {
  try {
    return await hash.hash(path, 'sha256')
  } catch (_) {
    throw new Error('无法校验所选文件，请重新选择')
  }
}

export async function importText(cacheDir: string, file: SelectedText, title: string, author: string,
  signal: Cancellation, onDuplicate: string = 'error'): Promise<Book> {
  const owner = folio.user
  signal.ensureActive()
  if (!owner) throw new Error('请先登录')
  const path = cacheDir + '/folio-import-' + util.generateRandomUUID() + '.txt'
  try {
    await inspect(file.uri, path, file.size)
    // A provider can change a document without changing its URI or byte count.
    // Never apply a conflict decision to bytes the user did not submit.
    if (onDuplicate !== 'error' && (!file.duplicateDigest || await fingerprint(path) !== file.duplicateDigest)) {
      throw new Error('文件内容已变化，请重新选择并确认')
    }
    signal.ensureActive()
    if (owner !== folio.user) throw new Error('账号已切换')
    try {
      return await folio.uploadText(path, file.filename, title, author, signal, onDuplicate)
    } catch (error) {
      if ((error as ApiError).errorCode === 'DUPLICATE_BOOK') {
        file.duplicateDigest = await fingerprint(path)
        signal.ensureActive()
        if (owner !== folio.user) throw new Error('账号已切换')
      }
      throw error as Error
    }
  } finally {
    // Only the private copy is ours. The selected document is always read-only.
    try {
      await fs.unlink(path)
    } catch (_) {
      // A failed copy or cache eviction can leave no file to remove.
    }
  }
}
