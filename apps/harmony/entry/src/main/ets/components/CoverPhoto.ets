import { util } from '@kit.ArkTS'
import { fileIo as fs } from '@kit.CoreFileKit'
import { image } from '@kit.ImageKit'
import { photoAccessHelper } from '@kit.MediaLibraryKit'
import { Cancellation, folio } from '../data/Folio'
import { Book } from '../data/Models'

export async function choosePhoto(): Promise<string> {
  const options = new photoAccessHelper.PhotoSelectOptions()
  options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE
  options.maxSelectNumber = 1
  try {
    const result = await new photoAccessHelper.PhotoViewPicker().select(options)
    return result.photoUris.length === 1 ? result.photoUris[0] : ''
  } catch (_) {
    throw new Error('无法选择封面，请稍后重试')
  }
}

export function coverSize(width: number, height: number): image.Size {
  if (width < 1 || height < 1) throw new Error('图片尺寸无效')
  const scale = Math.min(1, 1440 / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

async function orientPhoto(source: image.ImageSource, pixels: image.PixelMap): Promise<void> {
  let orientation = ''
  try {
    orientation = await source.getImageProperty(image.PropertyKey.ORIENTATION)
  } catch (_) {
    return
  }
  if (orientation === 'Top-right' || orientation === 'Left-top' || orientation === 'Right-bottom') {
    await pixels.flip(true, false)
  } else if (orientation === 'Bottom-left') {
    await pixels.flip(false, true)
  }
  if (orientation === 'Right-top' || orientation === 'Right-bottom') await pixels.rotate(90)
  if (orientation === 'Bottom-right') await pixels.rotate(180)
  if (orientation === 'Left-bottom' || orientation === 'Left-top') await pixels.rotate(270)
}

async function encodePhoto(source: image.ImageSource, fd: number): Promise<void> {
  const size = (await source.getImageInfo()).size
  const pixels = await source.createPixelMap({ desiredSize: coverSize(size.width, size.height), editable: true })
  try {
    // Bake the camera orientation into the JPEG before discarding EXIF (including location).
    await orientPhoto(source, pixels)
    const packer = image.createImagePacker()
    try {
      await packer.packToFile(pixels, fd, { format: 'image/jpeg', quality: 90, needsPackProperties: false })
    } catch (_) {
      throw new Error('无法生成封面，请检查设备可用空间')
    } finally {
      await packer.release()
    }
  } finally {
    await pixels.release()
  }
}

async function copyPhoto(uri: string, path: string): Promise<void> {
  try {
    const photo = await fs.open(uri, fs.OpenMode.READ_ONLY)
    try {
      const source = image.createImageSource(photo.fd)
      try {
        const output = await fs.open(path, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC)
        try {
          await encodePhoto(source, output.fd)
        } finally {
          await fs.close(output)
        }
      } finally {
        await source.release()
      }
    } finally {
      await fs.close(photo)
    }
  } catch (_) {
    throw new Error('无法处理封面，请重新选择图片或检查可用空间')
  }
}

export async function saveCover(cacheDir: string, uri: string, book: Book, operation: Cancellation): Promise<Book> {
  const owner = folio.user
  operation.ensureActive()
  if (!owner || owner.id !== book.userId) throw new Error('账号已切换')
  const path = cacheDir + '/folio-cover-' + util.generateRandomUUID() + '.jpg'
  try {
    await copyPhoto(uri, path)
    operation.ensureActive()
    if (owner !== folio.user) throw new Error('账号已切换')
    return await folio.uploadCover(book, path, 'cover.jpg', operation)
  } finally {
    try {
      await fs.unlink(path)
    } catch (_) {
      // The selected photo belongs to the user. Only remove our temporary JPEG.
    }
  }
}
