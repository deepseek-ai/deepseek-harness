/** Display names and selectable model metadata shared by chat and settings. */
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'

function priority(id: string): number {
  if (id === 'deepseek-account') return 0
  if (id === 'deepseek-official') return 1
  return 2
}

/**
 * Group models for a picker without dropping provider-advertised effort choices.
 * @param groups - Host catalog with each model's advertised reasoning levels.
 * @param accountName - Localized account label in the current UI language.
 * @returns Account and API-key models first, retaining other providers' order and each model's effort order.
 */
export function pickerGroups(groups: readonly ModelProviderGroup[], accountName: string): ModelProviderGroup[] {
  return groups.toSorted((a, b) => priority(a.id) - priority(b.id))
    .map(group => group.id === 'deepseek-account' ? { ...group, name: accountName } : group)
}
