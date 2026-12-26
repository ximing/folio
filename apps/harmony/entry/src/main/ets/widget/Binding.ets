import { formBindingData, formInfo, formProvider } from '@kit.FormKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { CardView, Recent } from './Recent'

export const WIDGET = 'FolioContinue'
export const STATE = '/folio-continue.json'
export const PICTURE = '/folio-continue.jpg'

export function readRecent(dir: string): Recent | null {
  try {
    return JSON.parse(fs.readTextSync(dir + STATE)) as Recent | null
  } catch (_) {
    return null
  }
}

export async function sendCard(dir: string, id: string, compact: boolean): Promise<void> {
  const state = readRecent(dir)
  const view = new CardView(state, compact)
  let imageFile: fs.File | undefined
  try {
    if (state?.cover && fs.accessSync(dir + PICTURE)) {
      imageFile = fs.openSync(dir + PICTURE, fs.OpenMode.READ_ONLY)
      view.coverImage = 'cover' + Date.now()
      const images: Record<string, number> = {}
      images[view.coverImage] = imageFile.fd
      view.formImages = images
    }
  } catch (_) {
    // A freshly selected book can be awaiting its cover thumbnail.
  }
  try {
    await formProvider.updateForm(id, formBindingData.createFormBindingData(view))
  } catch (_) {
    // A form removed after enumeration must not block updates to other forms.
  } finally {
    if (imageFile) {
      try { fs.closeSync(imageFile) } catch (_) {}
    }
  }
}

export async function refreshCard(dir: string, id: string): Promise<void> {
  try {
    const form = await formProvider.getPublishedRunningFormInfoById(id)
    if (form.formName === WIDGET) await sendCard(dir, id, form.dimension === formInfo.FormDimension.Dimension_2_2)
  } catch (_) {
    // This form may already have been removed from the desktop.
  }
}
