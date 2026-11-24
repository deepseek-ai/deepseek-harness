import type { SelectConfirmation } from '@deepseek-ai/dsh-client-ui-commands/client'
import { en, type PermissionAccessKey } from './locales.ts'

/** Machine value of the preset that requires an explicit GUI risk gate. */
export const FULL_ACCESS_PRESET = 'danger-full-access'

/** Machine value of the experimental current-session review preset. */
export const AUTO_REVIEW_PRESET = 'auto'

/** Locale dictionary key for a built-in permission preset label. */
export type PermissionPresetLabelKey =
  | 'preset.readOnly'
  | 'preset.workspaceWrite'
  | 'preset.fullAccess'

const PRESET_LABEL_KEYS = new Map<string, PermissionPresetLabelKey>([
  ['read-only', 'preset.readOnly'],
  ['workspace-write', 'preset.workspaceWrite'],
  [FULL_ACCESS_PRESET, 'preset.fullAccess'],
])

const DEFAULT_PRESET_LABELS: Record<PermissionPresetLabelKey, string> = {
  'preset.readOnly': en['preset.readOnly'],
  'preset.workspaceWrite': en['preset.workspaceWrite'],
  'preset.fullAccess': en['preset.fullAccess'],
}

/**
 * Convert conventional kebab-case preset names into user-facing title case.
 * @param name - host-supplied preset label or key.
 * @returns the title-cased conventional key, or a non-kebab label unchanged.
 */
export function displayPresetName(name: string): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return name
  return name.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

/**
 * Render a permission preset under its product label.
 * @param value - preset machine value.
 * @param name - host-supplied preset name.
 * @param t - optional locale dictionary lookup for built-in product labels.
 * @returns the built-in product label or the conventional display name.
 */
export function displayPermissionPreset(
  value: string,
  name: string,
  t?: (key: PermissionPresetLabelKey) => string,
): string {
  const key = PRESET_LABEL_KEYS.get(value)
  if (key !== undefined && (name === value || name === DEFAULT_PRESET_LABELS[key])) {
    return t?.(key) ?? DEFAULT_PRESET_LABELS[key]
  }
  return displayPresetName(name)
}

/**
 * Build the shared risk confirmation descriptor for Full access or Auto.
 * @param preset - selected preset value.
 * @param t - current-session access translator.
 * @param openAutoSettings - optional callback to open Auto mode settings.
 * @returns confirmation copy and optional settings action, or undefined when ungated.
 */
export function confirmationFor(
  preset: string,
  t: (key: PermissionAccessKey) => string,
  openAutoSettings?: () => void,
): SelectConfirmation | undefined {
  if (preset !== FULL_ACCESS_PRESET && preset !== AUTO_REVIEW_PRESET) return undefined
  const isAuto = preset === AUTO_REVIEW_PRESET
  return {
    title: t(isAuto ? 'auto.confirm.title' : 'confirm.title'),
    description: t(isAuto ? 'auto.confirm.description' : 'confirm.description'),
    acknowledgeLabel: t(isAuto ? 'auto.confirm.acknowledge' : 'confirm.acknowledge'),
    cancelLabel: t('confirm.cancel'),
    confirmLabel: t(isAuto ? 'auto.confirm.enable' : 'confirm.enable'),
    ...(isAuto && openAutoSettings !== undefined
      ? { secondaryAction: { label: t('auto.confirm.settings'), onSelect: openAutoSettings } }
      : {}),
  }
}
