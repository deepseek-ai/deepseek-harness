/**
 * Shared risk confirmation modal host for every permission switch surface
 * (composer picker, `/permission` slash popup, and General settings default).
 * Renders the title, risk description, optional preset-owned middle content via
 * the `permission.confirmation.content` keyed slot, the consent checkbox, and
 * the persistent "don't ask again" checkbox.
 */
import { useCallback, useMemo, useState } from 'react'
import { RiskConfirmation } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PendingPermissionConfirmation, PermissionSkipState } from './confirmation.ts'
import type { PERMISSION_ACCESS_NS } from './locales.ts'
import { resolveModeConfirmation, type PermissionModeMap } from './registry.ts'

/** Owner props passed into the `permission.confirmation.content` keyed slot. */
export interface PermissionConfirmationContentOwnerProps {
  /** Machine preset id being confirmed (for example `'auto'`). */
  readonly preset: string
  /** Whether the user is switching a live session or the new-session default. */
  readonly target: 'session' | 'default'
  /** Dismiss the confirmation dialog without switching modes (for actions such as opening settings). */
  readonly dismiss: () => void
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /**
     * Optional middle content rendered inside the permission confirmation
     * dialog between its description and the acknowledgement checkbox.
     * Keyed by permission preset id.
     */
    'permission.confirmation.content': {
      kind: 'keyed'
      scope: 'root'
      owner: PermissionConfirmationContentOwnerProps
    }
  }
}

/** Business face injected into {@link PermissionConfirmationHost}. */
export interface PermissionConfirmationHostInjected {
  hooks: {
    /** Active confirmation waiting for user input, or null when closed. */
    pendingConfirmation: HostObservable<PendingPermissionConfirmation | null>
    /** Registered mode presentation resolvers. */
    permissionModes: HostObservable<PermissionModeMap>
    /** Host-persisted skip-confirmation state and writability. */
    permissionSkip: HostObservable<PermissionSkipState>
  }
  /** Confirm the active dialog; `remember` asks to skip this preset's confirmation from now on. */
  confirm: (remember: boolean) => void
  /** Cancel or dismiss the active dialog without switching modes. */
  cancel: () => void
}

/** Checkbox answers tied to the dialog they were made in. */
interface DialogChecks {
  readonly pending: PendingPermissionConfirmation
  readonly acknowledged: boolean
  readonly remembered: boolean
}

/** Complete props for {@link PermissionConfirmationHost}. */
export type PermissionConfirmationHostProps =
  PropsRuntime<'shell.overlay'>
  & PropsRenderSlots<'permission.confirmation.content'>
  & PropsLocale<typeof PERMISSION_ACCESS_NS>
  & InjectFace<PermissionConfirmationHostInjected>

/** Body of one open confirmation dialog; mounted only while a pending request has confirmation copy. */
function OpenConfirmationDialog({
  pending,
  confirmation,
  writable,
  cancel,
  confirm,
  renderSlot,
  t,
}: {
  readonly pending: PendingPermissionConfirmation
  readonly confirmation: NonNullable<ReturnType<typeof resolveModeConfirmation>>
  readonly writable: boolean
  readonly cancel: () => void
  readonly confirm: (remember: boolean) => void
  readonly renderSlot: PermissionConfirmationHostProps['renderSlot']
  readonly t: PermissionConfirmationHostProps['t']
}) {
  const [checks, setChecks] = useState<DialogChecks | null>(null)
  // A replacement dialog starts unchecked in its first frame instead of reading the previous answers.
  const current = checks?.pending === pending ? checks : null
  const acknowledged = current?.acknowledged ?? false
  const remembered = current?.remembered ?? false

  const updateChecks = useCallback((change: Partial<Pick<DialogChecks, 'acknowledged' | 'remembered'>>): void => {
    setChecks((previous) => {
      const base = previous?.pending === pending ? previous : { pending, acknowledged: false, remembered: false }
      return { ...base, ...change }
    })
  }, [pending])
  const onAcknowledgedChange = useCallback((value: boolean): void => {
    updateChecks({ acknowledged: value })
  }, [updateChecks])
  const onRememberedChange = useCallback((value: boolean): void => {
    updateChecks({ remembered: value })
  }, [updateChecks])

  const onConfirm = useCallback((): void => {
    confirm(remembered)
  }, [confirm, remembered])

  const allowSkip = confirmation.allowSkip !== false && writable
  const rememberLabel = t('confirm.dontRemind')
  const remember = useMemo(
    () => (allowSkip ? { label: rememberLabel, checked: remembered, onChange: onRememberedChange } : undefined),
    [allowSkip, rememberLabel, remembered, onRememberedChange],
  )

  const { preset, target } = pending.request
  const middle = renderSlot('permission.confirmation.content', { preset, target, dismiss: cancel }, { entryKey: preset })

  return (
    <RiskConfirmation
      open
      title={confirmation.title}
      description={confirmation.description}
      acknowledgeLabel={confirmation.acknowledgeLabel ?? t('confirm.acknowledge')}
      remember={remember}
      cancelLabel={confirmation.cancelLabel ?? t('confirm.cancel')}
      closeLabel={t('close')}
      confirmLabel={confirmation.confirmLabel}
      acknowledged={acknowledged}
      onAcknowledgedChange={onAcknowledgedChange}
      onCancel={cancel}
      onConfirm={onConfirm}
    >
      {middle}
    </RiskConfirmation>
  )
}

/**
 * Render the single shared permission confirmation dialog while a switch is pending.
 * @param props - overlay slot props, confirmation state hooks, and callbacks.
 * @returns the confirmation modal when open, or null when idle.
 */
export function PermissionConfirmationHost({
  cancel,
  confirm,
  renderSlot,
  t,
  usePendingConfirmation,
  usePermissionModes,
  usePermissionSkip,
}: PermissionConfirmationHostProps) {
  const pending = usePendingConfirmation(state => state)
  const modes = usePermissionModes(map => map)
  const skipState = usePermissionSkip(state => state)
  const confirmation = pending === null
    ? undefined
    : resolveModeConfirmation(modes, pending.option, pending.request.target)

  if (pending === null || confirmation === undefined) return null

  return (
    <OpenConfirmationDialog
      pending={pending}
      confirmation={confirmation}
      writable={skipState.writable}
      cancel={cancel}
      confirm={confirm}
      renderSlot={renderSlot}
      t={t}
    />
  )
}
