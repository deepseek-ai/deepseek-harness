/**
 * Permission preference row: the default preset for subsequently created
 * sessions. Options come from the host catalog and are labeled through the
 * `permissionModes` registry, so dynamically registered modes (such as Auto)
 * appear here automatically and share the single confirmation host.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PendingPermissionConfirmation, PermissionConfirmationAnswer } from './confirmation.ts'
import type { PermissionSettingsKey } from './locales.ts'
import { isModeSelectable, resolveModePresentation, type PermissionModeMap } from './registry.ts'
import type { PermissionSettingsState } from './settings-store.ts'
import css from './PermissionRow.module.css'

/** Registration-side business face for the host-backed preference. */
export interface PermissionRowInjected {
  hooks: {
    /** Permission settings snapshot bound by the renderer as usePermission. */
    permission: SnapshotStore<PermissionSettingsState>
    /** Registered mode presentation resolvers. */
    permissionModes: HostObservable<PermissionModeMap>
    /** Active confirmation waiting for user input, or null when closed. */
    pendingConfirmation: HostObservable<PendingPermissionConfirmation | null>
  }
  /** Load the descriptor when the row first renders. */
  load: () => Promise<void>
  /** Persist one advertised preset, optionally opting out of future confirmations atomically. */
  select: (preset: string, options?: { readonly rememberSkip?: boolean }) => Promise<void>
  /** Ask the shared confirmation host about a new default; a `remember` answer is saved through `select`. */
  confirm: (preset: string) => Promise<PermissionConfirmationAnswer>
  /** Decline the open default-target confirmation (for example when settings lock). */
  cancelConfirmation: () => void
}

/** Full component props. */
export type PermissionRowProps =
  PropsRuntime<'settings.general.group.display.item'>
  & PropsLocale<'settings.permission'>
  & InjectFace<PermissionRowInjected>

/**
 * Render the new-session Permission default selector.
 * @param props - composed slot props.
 * @returns the row, or null when the host does not expose permission settings.
 */
export function PermissionRow({
  cancelConfirmation,
  confirm,
  load,
  select,
  t,
  usePendingConfirmation,
  usePermission,
  usePermissionModes,
}: PermissionRowProps) {
  const state = usePermission(snapshot => snapshot)
  const modes = usePermissionModes(map => map)
  const confirming = usePendingConfirmation(item => item?.request.target === 'default')
  const [open, setOpen] = useState(false)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (state.writable && state.status !== 'unavailable') return
    setOpen(false)
    cancelConfirmation()
  }, [cancelConfirmation, state.status, state.writable])

  const closeMenu = useCallback(() => { setOpen(false) }, [])
  const toggleMenu = useCallback(() => { setOpen(value => !value) }, [])
  const selectPreset = useCallback((id: string): void => {
    setOpen(false)
    // The shown value is a fallback while the saved preset is not offered; picking it then saves it.
    const saved = state.savedValue === undefined || state.savedValue === state.currentValue
    if (id === state.currentValue && saved) return
    void confirm(id).then((answer) => {
      if (answer.confirmed) void select(id, { rememberSkip: answer.remember })
    })
  }, [confirm, select, state.currentValue, state.savedValue])

  // `t` changes with the locale, which the mode resolvers read when called.
  const items = useMemo<MenuEntry[]>(() => state.options.map((option) => {
    const { label, badge } = resolveModePresentation(modes, option)
    return {
      id: option.value,
      ...isModeSelectable(modes, option, 'default') ? {} : { disabled: true },
      label: badge === undefined
        ? label
        : (
          <span className={css.optionLabel} aria-label={`${label} ${badge}`}>
            <span className={css.optionLabelText}>{label}</span>
            <span className={css.badge}>{badge}</span>
          </span>
        ),
    }
  }), [modes, state.options, t])

  if (state.status === 'unavailable') return null
  const selected = state.options.find(option => option.value === state.currentValue)
  const busy = state.status === 'loading' || state.status === 'saving' || confirming
  let label: string
  if (selected !== undefined) {
    label = resolveModePresentation(modes, selected).label
  } else if (busy) {
    label = t('loading')
  } else {
    label = t('unavailable')
  }
  const description: string = state.error ?? t('description')

  return (
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.title}>{t('title')}</div>
        <div className={css.desc} role={state.error === null ? undefined : 'alert'}>{description}</div>
      </div>
      <Menu
        open={open}
        onClose={closeMenu}
        items={items}
        selectedId={state.currentValue}
        onSelect={selectPreset}
        align="end"
        portal
        anchor={(
          <button
            type="button"
            className={css.selector}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={busy || !state.writable || state.options.length === 0}
            onClick={toggleMenu}
          >
            {label}
            <IconChevronDownOutlineRegular className={css.chevron} />
          </button>
        )}
      />
    </div>
  )
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Permission row copy. */
    'settings.permission': PermissionSettingsKey
  }
}
