import { Want } from '@kit.AbilityKit'
import { formBindingData, FormExtensionAbility, formInfo } from '@kit.FormKit'
import { readRecent, refreshCard } from './Binding'
import { CardView } from './Recent'

export default class ContinueFormAbility extends FormExtensionAbility {
  onAddForm(want: Want): formBindingData.FormBindingData {
    const dir = this.context.filesDir
    const params = want.parameters
    const compact = Number(params?.[formInfo.FormParam.DIMENSION_KEY]) === formInfo.FormDimension.Dimension_2_2
    const id = String(params?.[formInfo.FormParam.IDENTITY_KEY] ?? '')
    const recent = readRecent(dir)
    if (id && recent?.cover) setTimeout(() => refreshCard(dir, id), 200)
    return formBindingData.createFormBindingData(new CardView(recent, compact))
  }

  onUpdateForm(formId: string): void {
    refreshCard(this.context.filesDir, formId)
  }
}
