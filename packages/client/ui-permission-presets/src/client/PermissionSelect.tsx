import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconChevronDownOutlineRegular, Menu, PermissionIconAutoReviewMedium, PermissionIconAutoReviewRegular,
  PermissionIconFullAccessMedium, PermissionIconFullAccessRegular, PermissionIconReadOnlyMedium,
  PermissionIconReadOnlyRegular, PermissionIconWorkspaceWriteMedium, PermissionIconWorkspaceWriteRegular,
  RiskConfirmation,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PresetOption } from '@deepseek-ai/dsh-permission-presets/client'
// Type-only: pulls the conversation-owned permission slot declaration and
// the standard session projection hook into this package's Client face.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PermissionCatalogState } from './catalog.ts'
import { PERMISSION_ACCESS_NS } from './locales.ts'
import {
  AUTO_REVIEW_PRESET as AUTO_REVIEW,
  confirmationFor,
  displayPermissionPreset,
  FULL_ACCESS_PRESET,
  reminderOf,
} from './presentation.ts'
import css from './PermissionSelect.module.css'

/* Permission glyphs follow currentColor so the trigger and menu rows tint the
   shared product artwork with their own text color. */

const permissionGlyphs = new Map<string, { menu: ReactNode; trigger: ReactNode }>([
  ['read-only', { menu: <PermissionIconReadOnlyRegular />, trigger: <PermissionIconReadOnlyMedium /> }],
  ['workspace-write', { menu: <PermissionIconWorkspaceWriteRegular />, trigger: <PermissionIconWorkspaceWriteMedium /> }],
  [FULL_ACCESS_PRESET, { menu: <PermissionIconFullAccessRegular />, trigger: <PermissionIconFullAccessMedium /> }],
  [AUTO_REVIEW, { menu: <PermissionIconAutoReviewRegular />, trigger: <PermissionIconAutoReviewMedium /> }],
])

/** Glyph for a permission value and surface; host-configured names outside the design set get none. */
function permissionGlyph(value: string, surface: 'menu' | 'trigger'): ReactNode | undefined {
  return permissionGlyphs.get(value)?.[surface]
}

function permissionLabel(
  value: string,
  name: string,
  t: PermissionSelectProps['t'],
): string {
  if (value === AUTO_REVIEW) return t('auto.label')
  return displayPermissionPreset(value, name, key => t(key))
}

function optionBadge(value: string, t: PermissionSelectProps['t']): string | undefined {
  return value === AUTO_REVIEW ? t('auto.badge') : undefined
}

/** Resolve locale-owned copy for the shipped Auto option; preserve host copy for other presets. */
function optionDescription(
  option: PresetOption,
  t: PermissionSelectProps['t'],
): string | undefined {
  return option.value === AUTO_REVIEW ? t('auto.description') : option.description
}

/** Business face injected by the permission package's slot registration. */
export interface PermissionSelectInjected {
  hooks: {
    /** One process catalog shared with the slash popup. */
    permissionCatalog: HostObservable<PermissionCatalogState>
    /** Whether Auto mode settings navigation is available to the current Peer. */
    autoSettingsAvailable: HostObservable<boolean>
    /** Review model display name of Auto mode settings; null follows the Session's model, undefined while unknown. */
    reviewModel: HostObservable<string | null | undefined>
    /** The Auto settings switch that skips the Auto confirmation, and its writability; undefined while unknown or unavailable. */
    autoConfirmationSetting: HostObservable<{ readonly skipped: boolean; readonly writable: boolean } | undefined>
  }
  /** Turn on the Auto settings choice that skips the Auto confirmation. */
  skipAutoConfirmation: () => void
  /** Open Auto permission mode settings on the Plugins page. */
  openAutoSettings: () => void
  /** Submit one current-session preset through the existing command writer. */
  select: (preset: string) => Promise<boolean>
}

/** Complete props derived from the conversation slot, injected hooks, and locale. */
export type PermissionSelectProps =
  PropsRuntime<'conversation.input.permission'>
  & InjectFace<PermissionSelectInjected>
  & PropsLocale<typeof PERMISSION_ACCESS_NS>

export function PermissionSelect({
  locked, openAutoSettings, select, skipAutoConfirmation, useAutoConfirmationSetting, useAutoSettingsAvailable,
  usePermissionCatalog, useProjection, useReviewModel, t,
}: PermissionSelectProps) {
  const selection = useProjection('permissions')
  const catalog = usePermissionCatalog(state => state.value)
  const navigable = useAutoSettingsAvailable(present => present)
  const reviewModel = useReviewModel(name => name)
  const autoConfirmationSetting = useAutoConfirmationSetting(setting => setting)
  const [pick, setPick] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [confirmation, setConfirmation] = useState<string | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [remembered, setRemembered] = useState(false)

  useEffect(() => {
    if (!locked && selection !== undefined && catalog !== null
      && (confirmation === null || catalog.options.some(option => option.value === confirmation))) return
    setOpen(false)
    setAcknowledged(false)
    setRemembered(false)
    setConfirmation(null)
  }, [catalog, confirmation, locked, selection])

  const submit = useCallback((id: string): void => {
    setPick(id)
    void select(id)
      .catch(() => false)
      .then(() => { setPick(null) })
  }, [select])

  const closeMenu = useCallback((): void => { setOpen(false) }, [])

  const closeConfirmation = useCallback((): void => {
    setAcknowledged(false)
    setRemembered(false)
    setConfirmation(null)
  }, [])

  const reminder = useMemo(
    () => reminderOf(autoConfirmationSetting, skipAutoConfirmation),
    [autoConfirmationSetting, skipAutoConfirmation],
  )

  const choose = useCallback((id: string): void => {
    /* v8 ignore next -- the menu renders only after the selection and catalog load */
    if (selection === undefined) return
    setOpen(false)
    if (id === selection.currentValue) return
    if (confirmationFor(id, key => t(key), { reminder }) !== undefined) {
      setAcknowledged(false)
      setRemembered(false)
      setConfirmation(id)
      return
    }
    submit(id)
  }, [reminder, selection, submit, t])

  const autoOptions = {
    settings: navigable ? { reviewModel, open: () => { closeConfirmation(); openAutoSettings() } } : undefined,
    // The dialog stays up for its whole decision even if another view dismisses the reminder meanwhile.
    reminder: reminder === undefined ? undefined : { ...reminder, dismissed: false },
  }
  const activeConfirmation = confirmation === null ? undefined : confirmationFor(confirmation, key => t(key), autoOptions)

  const remember = activeConfirmation?.remember?.onRemember
  const confirmSelection = useCallback((): void => {
    /* v8 ignore next -- the dialog renders only while a confirmation is open */
    if (confirmation === null) return
    if (remembered) remember?.()
    closeConfirmation()
    submit(confirmation)
  }, [closeConfirmation, confirmation, remember, remembered, submit])

  if (selection === undefined || catalog === null) return null

  const currentValue = pick !== null && catalog.options.some(option => option.value === pick)
    ? pick : selection.currentValue
  const current = catalog.options.find(option => option.value === currentValue)
  const currentLabel = current === undefined
    ? permissionLabel(currentValue, currentValue, t)
    : permissionLabel(current.value, current.name, t)
  const busy = pick !== null || confirmation !== null

  const items: MenuEntry[] = catalog.options.map((option) => {
    const icon = permissionGlyph(option.value, 'menu')
    const label = permissionLabel(option.value, option.name, t)
    const badge = optionBadge(option.value, t)
    return {
      id: option.value,
      label: badge === undefined
        ? label
        : (
          <span className={css.optionLabel} aria-label={`${label} ${badge}`}>
            <span className={css.optionLabelText}>{label}</span>
            <span className={css.badge}>{badge}</span>
          </span>
        ),
      ...icon === undefined ? {} : { icon },
    }
  })

  return (
    <>
      <Menu
        open={open}
        items={items}
        selectedId={currentValue}
        onSelect={choose}
        onClose={closeMenu}
        side="top"
        portal
        anchor={
          <button
            type="button"
            className={css.trigger}
            aria-label={t('mode', { name: currentLabel })}
            title={current === undefined ? undefined : optionDescription(current, t)}
            disabled={locked || busy}
            onClick={() => { setOpen(!open) }}
          >
            {permissionGlyph(currentValue, 'trigger') !== undefined && (
              <span className={css.triggerIcon} aria-hidden>{permissionGlyph(currentValue, 'trigger')}</span>
            )}
            <span className={css.triggerLabel}>{currentLabel}</span>
            <span className={clsx(css.chevron, open && css.chevronOpen)} aria-hidden>
              <IconChevronDownOutlineRegular />
            </span>
          </button>
        }
      />
      {confirmation !== null && activeConfirmation !== undefined && (
        <RiskConfirmation
          open
          title={activeConfirmation.title}
          description={activeConfirmation.description}
          detail={activeConfirmation.detail === undefined
            ? undefined
            : {
              label: activeConfirmation.detail.label,
              value: activeConfirmation.detail.value,
              action: { label: activeConfirmation.detail.action.label, onAction: activeConfirmation.detail.action.onSelect },
            }}
          note={activeConfirmation.note}
          remember={activeConfirmation.remember === undefined
            ? undefined
            : { label: activeConfirmation.remember.label, checked: remembered, onChange: setRemembered }}
          acknowledgeLabel={activeConfirmation.acknowledgeLabel}
          cancelLabel={activeConfirmation.cancelLabel}
          closeLabel={t('close')}
          confirmLabel={activeConfirmation.confirmLabel}
          acknowledged={acknowledged}
          disabled={locked}
          onAcknowledgedChange={setAcknowledged}
          onCancel={closeConfirmation}
          onConfirm={confirmSelection}
        />
      )}
    </>
  )
}
