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

/** Auto mode settings that the Auto confirmation shows while the Auto mode browser plugin provides them. */
export interface AutoSettingsLink {
  /** Review model display name; null follows the Session's model, and undefined while the settings are unknown. */
  readonly reviewModel: string | null | undefined
  /** Open Auto mode settings on the Plugins page. */
  readonly open: () => void
}

/** The Auto settings choice to skip the Auto confirmation. */
export interface AutoReminder {
  /** Whether the Auto settings skip the confirmation. */
  readonly dismissed: boolean
  /** Turn that setting on; absent while this client cannot change it, which hides the opt-out. */
  readonly dismiss?: (() => void) | undefined
}

/**
 * Build the reminder from the Auto settings switch.
 * @param setting - the switch and its writability, or undefined while unknown.
 * @param dismiss - turns the switch on.
 * @returns the reminder, or undefined while the switch is unknown.
 */
export function reminderOf(
  setting: { readonly skipped: boolean; readonly writable: boolean } | undefined,
  dismiss: () => void,
): AutoReminder | undefined {
  if (setting === undefined) return undefined
  return { dismissed: setting.skipped, ...(setting.writable ? { dismiss } : {}) }
}

/** Auto-only inputs to {@link confirmationFor}. */
export interface AutoConfirmationOptions {
  /** Settings link; the review-model row appears only when it knows the model. */
  readonly settings?: AutoSettingsLink | undefined
  /** Reminder choice; a dismissed reminder skips the Auto confirmation, and an undismissed one that can dismiss offers the opt-out. */
  readonly reminder?: AutoReminder | undefined
}

/**
 * Build the shared risk confirmation descriptor for Full access or Auto.
 * @param preset - selected preset value.
 * @param t - current-session access translator.
 * @param auto - Auto settings link and reminder choice; ignored for other presets.
 * @returns confirmation copy with any review-model row and opt-out, or undefined when ungated.
 */
export function confirmationFor(
  preset: string,
  t: (key: PermissionAccessKey) => string,
  auto: AutoConfirmationOptions,
): SelectConfirmation | undefined {
  switch (preset) {
    case FULL_ACCESS_PRESET:
      return {
        title: t('confirm.title'),
        description: t('confirm.description'),
        acknowledgeLabel: t('confirm.acknowledge'),
        cancelLabel: t('confirm.cancel'),
        confirmLabel: t('confirm.enable'),
      }
    case AUTO_REVIEW_PRESET: {
      const { settings, reminder } = auto
      if (reminder?.dismissed === true) return undefined
      const reviewModel = settings?.reviewModel
      return {
        title: t('auto.confirm.title'),
        description: t('auto.confirm.description'),
        ...(settings !== undefined && reviewModel !== undefined
          ? {
            detail: {
              label: t('auto.confirm.reviewModel'),
              value: reviewModel ?? t('auto.confirm.reviewModel.session'),
              action: { label: t('auto.confirm.settings'), onSelect: settings.open },
            },
          }
          : {}),
        note: t('auto.confirm.cost'),
        ...(reminder?.dismiss === undefined
          ? {}
          : { remember: { label: t('auto.confirm.dontRemind'), onRemember: reminder.dismiss } }),
        acknowledgeLabel: t('auto.confirm.acknowledge'),
        cancelLabel: t('confirm.cancel'),
        confirmLabel: t('auto.confirm.enable'),
      }
    }
    default:
      return undefined
  }
}
