/** The authenticated device directory and its device-specific sign-out confirmations. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import {
  Button, IconGlobeOutlineRegular, IconRemoteConnectionOutlineRegular, isBehindModal, Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DeviceInfo } from '@deepseek-ai/dsh-device-hub/types'
import type {} from '@deepseek-ai/dsh-device-hub/client'
import type { DeviceOperationsFace } from './device-operations.ts'
import type {} from './device-locales.ts'
import type { RemoteConnectionExtensionProps } from './slots.ts'
import css from './DeviceSection.module.css'
import panel from './RemoteConnectionSection.module.css'

type Copy = PropsLocale<'remoteDevices'>
type Props = Copy & Pick<RemoteConnectionExtensionProps, 'useResource'>
  & Pick<InjectFace<DeviceOperationsFace>, 'useDeviceLogout' | 'logoutDevice'>
  & InjectFace<{ hooks: { locale: ObservableSnapshot<LocaleSnapshot> } }>

const platforms = new Map([
  ['macos', 'macOS'], ['ios', 'iOS'], ['android', 'Android'], ['windows', 'Windows'], ['linux', 'Linux'], ['chromeos', 'Chrome OS'],
])

function identity(device: DeviceInfo, t: Copy['t']) {
  const { model, browser } = device
  const platform = device.platform && (platforms.get(device.platform) ?? device.platform)
  const kind = t(device.kind === 'phone' || device.kind === 'browser' || device.kind === 'desktop' ? device.kind : 'unknownDevice')
  if (model !== undefined) return model
  if (browser && platform) return t('browserOnPlatform', { browser: browser.name, platform })
  if (browser) return browser.name
  if (platform) return t('kindOnPlatform', { kind, platform })
  return kind
}

function presenceOf(states: DeviceInfo['states']) {
  const [admission] = states
  if (states.length === 1 && admission?.source === 'dsh/admission') {
    if (admission.status === 'pending') return 'pairing'
    if (admission.status === 'preparing') return 'waitingForConnection'
  }
  if (states.some(state => state.source === 'dsh/gateway' && state.status === 'live')) return 'live'
  return states.length > 0 && states.every(state => state.source === 'dsh/gateway' && state.status === 'disconnected')
    ? 'disconnected' : 'unknownPresence'
}

function preventRepeat(event: KeyboardEvent) {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
}

/**
 * Show device information, connection state and available sign-out actions in Remote connection settings.
 * @param props - Directory reader, device operations and active locale supplied by the client.
 * @returns The device list, loading indicator, or directory read error.
 */
export function DeviceSection({ useResource, useDeviceLogout, logoutDevice, useLocale, t }: Props) {
  const title = useId()
  const order = useId()
  const [retry, setRetry] = useState(0)
  const directory = useResource<'device-hub'>(`dsh-resource://device-hub/devices?retry=${String(retry)}`)
  const list = directory.status === 'live' ? directory.value : undefined
  const available = useDeviceLogout(state => state.available)
  const pending = useDeviceLogout(state => state.pending)
  const locale = useLocale(state => state.active)
  const date = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }), [locale])
  const currentId = list?.currentDeviceId
  const devices = useMemo(() => list?.devices.toSorted((a, b) =>
    Number(b.id === currentId) - Number(a.id === currentId) ||
    (b.lastLoginAt ?? -Infinity) - (a.lastLoginAt ?? -Infinity)), [list, currentId])
  const heading = useRef<HTMLHeadingElement>(null)
  const section = useRef<HTMLElement>(null)
  const retryFocus = useRef(false)
  const reloadDevices = useCallback(() => {
    retryFocus.current = true
    heading.current?.focus()
    setRetry(value => value + 1)
  }, [])
  useEffect(() => {
    if (!retryFocus.current || directory.status === 'loading') return
    if (heading.current === document.activeElement) {
      const target = section.current?.querySelector<HTMLElement>('button:enabled') ?? section.current?.querySelector<HTMLElement>('li[tabindex]')
      target?.focus()
    }
    retryFocus.current = false
  }, [directory.status])

  if (devices?.length === 0) return null
  return <section ref={section} className={`${panel.section} ${css.section}`} aria-labelledby={title}>
    <h3 ref={heading} id={title} className={panel.methodTitle} tabIndex={-1}>{t('title')}</h3>
    {directory.status === 'loading' && <div role="status" aria-label={t('loading')} aria-busy="true" className={`${panel.cardSurface} ${css.collection}`}>
      <div className={css.skeleton} aria-hidden="true"><i /><i /><i /></div>
    </div>}
    {(directory.status === 'failed' || directory.status === 'none') && <div className={`${panel.cardSurface} ${css.state}`}>
      <p className={panel.description} role="alert">{t('loadFailed')}</p>
      <Button size="sm" variant="outline" className={css.reload} onClick={reloadDevices}>{t('reload')}</Button>
    </div>}
    {devices && <div className={`${panel.cardSurface} ${css.collection}`}>
      <p className={css.visuallyHidden} id={order}>{t('order')}</p>
      <ul key={list?.hostId} className={css.list} role="list" aria-label={t('list')} aria-describedby={order}>
        {devices.map(device => <DeviceRow key={device.id} device={device} current={device.id === currentId}
          canLogout={available && currentId != null && currentId !== device.id} pending={pending.has(device.id)}
          heading={heading} t={t} date={date} logoutDevice={logoutDevice} />)}
      </ul>
    </div>}
  </section>
}

type RowProps = Copy & {
  device: DeviceInfo
  current: boolean
  heading: RefObject<HTMLHeadingElement | null>
  canLogout: boolean
  pending: boolean
  date: Intl.DateTimeFormat
  logoutDevice: Props['logoutDevice']
}

function DeviceRow({ device, current, canLogout: hasLogoutAccess, pending, heading, t, date, logoutDevice }: RowProps) {
  const id = useId()
  const row = useRef<HTMLLIElement>(null)
  const bindRow = useCallback((item: HTMLLIElement | null) => {
    const previous = row.current
    row.current = item
    // The ref detaches before DOM removal, while the row can still own focus.
    if (item !== null || !previous?.contains(previous.ownerDocument.activeElement)) return
    const fallback = heading.current
    if (fallback?.isConnected && !isBehindModal(fallback)) fallback.focus()
  }, [heading])
  const button = useRef<HTMLButtonElement>(null)
  const [confirming, setConfirming] = useState(false)
  const name = identity(device, t)
  const showConfirmation = useCallback(() => { setConfirming(true) }, [])
  const closeConfirmation = useCallback(() => { setConfirming(false) }, [])
  const confirmLogout = useCallback(() => {
    setConfirming(false)
    void logoutDevice(device.id, name)
  }, [logoutDevice, device.id, name])
  const presence = presenceOf(device.states)
  const canLogout = hasLogoutAccess && presence !== 'pairing'
  const login = device.lastLoginAt === undefined ? null : new Date(device.lastLoginAt)
  if (confirming && !canLogout) setConfirming(false)
  const Icon = device.kind === 'phone' ? IconRemoteConnectionOutlineRegular : IconGlobeOutlineRegular
  useEffect(() => {
    if (!confirming) return
    const trigger = button.current
    const item = row.current
    return () => {
      if (trigger?.isConnected && !trigger.disabled) return
      const fallback = item?.isConnected ? item : heading.current
      if (fallback && !isBehindModal(fallback)) fallback.focus()
    }
  }, [confirming, heading])

  useEffect(() => {
    if (!pending && row.current === document.activeElement) button.current?.focus({ preventScroll: true })
  }, [pending])

  return <li className={css.row} tabIndex={-1} ref={bindRow} aria-labelledby={id} aria-describedby={`${id}-presence`}>
    <div className={css.details}>
      <Icon size={16} aria-hidden="true" className={css.icon} />
      <div className={css.text}>
        <div className={css.titleLine}>
          <span className={css.name} id={id}>{name}</span>
          <span id={`${id}-presence`} className={css.presence} data-live={presence === 'live' || undefined}>{t(presence)}</span>
          {current && <span className={css.current}>{t('current')}</span>}
        </div>
      </div>
    </div>
    {canLogout && <Button size="sm" variant="outline" ref={button} className={css.action}
      aria-label={t('actionFor', { action: t('logout'), name })}
      aria-describedby={`${id}-presence`} disabled={pending} aria-busy={pending || undefined}
      onKeyDown={preventRepeat} onClick={showConfirmation}>{t('logout')}</Button>}
    {login && Number.isFinite(login.getTime()) && <dl className={css.record}><dt>{t('recent')}</dt>
      <dd><time dateTime={login.toISOString()}>{date.format(login)}</time></dd>
    </dl>}
    {confirming && <Modal open title={t('confirm.logout', { name })} closeLabel={t('close')}
      backdropBlur={false} className={css.dialog as string} onKeyDownCapture={preventRepeat} onClose={closeConfirmation}
      footer={<>
        <Button variant="outline" data-modal-autofocus aria-describedby={`${id}-impact`}
          onClick={closeConfirmation}>{t('cancel')}</Button>
        <Button variant="primary" className={css.danger} disabled={pending} onClick={confirmLogout}>{t('logout')}</Button>
      </>}>
      <p id={`${id}-impact`} className={panel.description}>{t('impact.logout')}</p>
    </Modal>}
  </li>
}
