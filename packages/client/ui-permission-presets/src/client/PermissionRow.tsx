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
import type { PendingPermissionConfirmation } from './confirmation.ts'
import type { PermissionSettingsKey } from './locales.ts'
import { displayPermissionPreset } from './presentation.ts'
import { resolveModePresentation, type PermissionModeMap } from './registry.ts'
import type { PermissionDefaultOption, PermissionSettingsState } from './settings-store.ts'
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
  /** Gate a default switch behind the shared confirmation host when required. */
  requestConfirmation: (preset: string, onConfirm: (remember: boolean) => void) => boolean
  /** Dismiss any pending default-target confirmation (for example when settings lock). */
  clearConfirmation: () => void
}

/** Full component props. */
export type PermissionRowProps =
  PropsRuntime<'settings.general.group.display.item'>
  & PropsLocale<'settings.permission'>
  & InjectFace<PermissionRowInjected>

function optionPresentation(
  modes: PermissionModeMap,
  option: PermissionDefaultOption,
  t: PermissionRowProps['t'],
): { label: string; badge?: string | undefined } {
  const hostOption = { value: option.id, name: option.label }
  const registered = modes.get(option.id)?.(hostOption)
  if (registered !== undefined) return { label: registered.label, badge: registered.badge }
  const fallback = resolveModePresentation(modes, hostOption)
  return { label: displayPermissionPreset(option.id, fallback.label, t) }
}

/**
 * Render the new-session Permission default selector.
 * @param props - composed slot props.
 * @returns the row, or null when the host does not expose permission settings.
 */
export function PermissionRow({
  clearConfirmation,
  load,
  requestConfirmation,
  select,
  t,
  usePendingConfirmation,
  usePermission,
  usePermissionModes,
}: PermissionRowProps) {
  const state = usePermission(snapshot => snapshot)
  const modes = usePermissionModes(map => map)
  const pending = usePendingConfirmation(item => item)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (state.writable && state.status !== 'unavailable') return
    setOpen(false)
    clearConfirmation()
  }, [clearConfirmation, state.status, state.writable])

  const closeMenu = useCallback(() => { setOpen(false) }, [])
  const toggleMenu = useCallback(() => { setOpen(value => !value) }, [])
  const selectPreset = useCallback((id: string): void => {
    setOpen(false)
    if (id === state.currentValue) return
    requestConfirmation(id, (remember) => { void select(id, { rememberSkip: remember }) })
  }, [requestConfirmation, select, state.currentValue])

  const items = useMemo<MenuEntry[]>(() => state.options.map((option) => {
    const { label, badge } = optionPresentation(modes, option, t)
    return {
      id: option.id,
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
  const selected = state.options.find(option => option.id === state.currentValue)
  const confirming = pending?.target === 'default'
  const busy = state.status === 'loading' || state.status === 'saving' || confirming
  let label: string
  if (selected !== undefined) {
    label = optionPresentation(modes, selected, t).label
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
