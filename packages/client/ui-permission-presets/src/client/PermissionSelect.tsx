import { useCallback, useEffect, useState } from 'react'
import clsx from 'clsx'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the conversation-owned permission slot declaration and
// the standard session projection hook into this package's Client face.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PermissionCatalogState } from './catalog.ts'
import type { PendingPermissionConfirmation } from './confirmation.ts'
import type { PERMISSION_ACCESS_NS } from './locales.ts'
import { isModeSelectable, resolveModePresentation, type PermissionModeMap } from './registry.ts'
import css from './PermissionSelect.module.css'

/** Business face injected by the permission package's slot registration. */
export interface PermissionSelectInjected {
  hooks: {
    /** One process catalog shared with the slash popup. */
    permissionCatalog: HostObservable<PermissionCatalogState>
    /** Registered mode presentation resolvers. */
    permissionModes: HostObservable<PermissionModeMap>
    /** Active confirmation waiting for user input, or null when closed. */
    pendingConfirmation: HostObservable<PendingPermissionConfirmation | null>
  }
  /** Warm the host settings mirror so skipConfirmations and writability are ready before pick. */
  ensureSettings: () => void
  /** Ask the shared confirmation host about switching this Session; resolves whether the switch may proceed. */
  confirm: (preset: string) => Promise<boolean>
  /** Decline this Session's open confirmation. */
  cancelConfirmation: () => void
  /** Submit one current-session preset through the existing command writer. */
  select: (preset: string) => Promise<boolean>
}

/** Complete props derived from the conversation slot, injected hooks, and locale. */
export type PermissionSelectProps =
  PropsRuntime<'conversation.input.permission'>
  & InjectFace<PermissionSelectInjected>
  & PropsLocale<typeof PERMISSION_ACCESS_NS>

export function PermissionSelect({
  cancelConfirmation,
  confirm,
  ensureSettings,
  locked,
  select,
  sessionId,
  t,
  usePendingConfirmation,
  usePermissionCatalog,
  usePermissionModes,
  useProjection,
}: PermissionSelectProps) {
  const selection = useProjection('permissions')
  const catalog = usePermissionCatalog(state => state.value)
  const modes = usePermissionModes(map => map)
  // Another Session's composer or slash popup may own the open dialog.
  const confirming = usePendingConfirmation(item =>
    item?.request.target === 'session' && item.request.sessionId === sessionId)
  const [pick, setPick] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    ensureSettings()
  }, [ensureSettings])

  const unavailable = locked || selection === undefined || catalog === null
  useEffect(() => {
    if (!unavailable) return
    setOpen(false)
    if (confirming) cancelConfirmation()
  }, [cancelConfirmation, confirming, unavailable])

  const submit = useCallback((id: string): void => {
    setPick(id)
    void select(id)
      .catch(() => false)
      .then(() => { setPick(null) })
  }, [select])

  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const toggleMenu = useCallback((): void => { setOpen(value => !value) }, [])

  const choose = useCallback((id: string): void => {
    /* v8 ignore next -- the menu renders only after the selection and catalog load */
    if (selection === undefined) return
    setOpen(false)
    if (id === selection.currentValue) return
    void confirm(id).then((confirmed) => {
      if (confirmed) submit(id)
    })
  }, [confirm, selection, submit])

  if (selection === undefined || catalog === null) return null

  // Resolve on render rather than memoizing only on [catalog, modes]: mode
  // resolvers read the active locale lazily, so live locale switches arrive via
  // a fresh `t` prop without replacing the registry map reference.
  const items: MenuEntry[] = catalog.options.map((option) => {
    const presentation = resolveModePresentation(modes, option)
    const MenuIcon = presentation.icons?.menu
    return {
      id: option.value,
      label: presentation.badge === undefined
        ? presentation.label
        : (
          <span className={css.optionLabel} aria-label={`${presentation.label} ${presentation.badge}`}>
            <span className={css.optionLabelText}>{presentation.label}</span>
            <span className={css.badge}>{presentation.badge}</span>
          </span>
        ),
      ...MenuIcon === undefined ? {} : { icon: <MenuIcon /> },
      ...isModeSelectable(modes, option, 'session') ? {} : { disabled: true },
    }
  })

  const currentValue = pick !== null && catalog.options.some(option => option.value === pick)
    ? pick : selection.currentValue
  const current = catalog.options.find(option => option.value === currentValue)
  const currentPresentation = resolveModePresentation(
    modes,
    current ?? { value: currentValue, name: currentValue },
  )
  const TriggerIcon = currentPresentation.icons?.trigger
  const busy = pick !== null || confirming

  return (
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
          aria-label={t('mode', { name: currentPresentation.label })}
          title={current === undefined ? undefined : currentPresentation.description}
          disabled={locked || busy}
          onClick={toggleMenu}
        >
          {TriggerIcon !== undefined && (
            <span className={css.triggerIcon} aria-hidden><TriggerIcon /></span>
          )}
          <span className={css.triggerLabel}>{currentPresentation.label}</span>
          <span className={clsx(css.chevron, open && css.chevronOpen)} aria-hidden>
            <IconChevronDownOutlineRegular />
          </span>
        </button>
      }
    />
  )
}
