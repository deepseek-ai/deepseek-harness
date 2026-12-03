/**
 * The account surfaces the Plugins page shows for registered connector accounts: a bundle's section with the
 * confirmation a button asks for, the title tag, the activation prompt, and the notice, plus the Factory that shows one
 * account by key elsewhere. Each reads this browser's state and calls the Host through the injected callbacks.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconWarningOutlineRegular, Modal, StateDot, Tag, Toast, type StateDotState, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ConnectorAccountButton, ConnectorAccountCommand, ConnectorAccountConfirmation, ConnectorAccountEntry, ConnectorAccountPhase } from '../types.ts'
import css from './ConnectorAccount.module.css'
import type { ConnectorAccountKey } from './locales.ts'
import { openAuthorizationPage } from './state.ts'
import type { ConnectorAccountFace, ConnectorAccountFactoryInput, ConnectorAccountsState, ConnectorBundleAccountFace } from './types.ts'

type FaceProps = InjectFace<ConnectorAccountFace> & { t: Translate<ConnectorAccountKey> }
type BundleFaceProps = InjectFace<ConnectorBundleAccountFace> & { t: Translate<ConnectorAccountKey> }

const TONE: Record<ConnectorAccountPhase, StateDotState> = {
  checking: 'ongoing', connecting: 'ongoing', connected: 'done', disconnected: 'idle', unavailable: 'warning',
}

const BADGE_TONE: Record<ConnectorAccountPhase, TagTone> = {
  checking: 'outline', connecting: 'info', connected: 'success', disconnected: 'outline', unavailable: 'warning',
}

/**
 * Run a button's command against the Host: start and cancel call the face's callbacks, and open shows the
 * operation's authorization page again in this browser.
 * @param face - the Host callbacks and the browser state the commands read and report to.
 * @returns whether a call this surface made has not answered, whether the Host stream is delivering, and the runner of
 *   one account's command.
 */
function useAccountCommand(
  face: Pick<FaceProps, 'useConnectorAccounts' | 'start' | 'cancel' | 'follow' | 'failed'>,
): {
  readonly busy: boolean
  readonly linked: boolean
  readonly run: (entry: ConnectorAccountEntry, command: ConnectorAccountCommand) => void
} {
  const linked = face.useConnectorAccounts(state => state.linked)
  const [busy, setBusy] = useState(false)
  // A second click before the re-render still finds the first call pending.
  const pending = useRef(false)
  // `operation` resolves to whether the Host accepted the call.
  const call = useCallback((operation: () => Promise<boolean>): void => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    // The Host keeps the diagnostic; the page reports one retryable outcome.
    void operation()
      .then((accepted) => { if (!accepted) face.failed() })
      .catch(() => { face.failed() })
      .finally(() => { pending.current = false; setBusy(false) })
  }, [face])
  const run = useCallback((entry: ConnectorAccountEntry, command: ConnectorAccountCommand): void => {
    const { key } = entry
    switch (command.kind) {
      case 'start':
        call(async () => {
          const started = await face.start(key, command.operation)
          if (started.ok) face.follow(key, started.value)
          return started.ok
        })
        return
      case 'cancel': {
        const operation = entry.operation
        if (operation !== undefined) call(async () => (await face.cancel(key, operation.id)).ok)
        return
      }
      case 'open':
        openAuthorizationPage(entry.operation?.authorizationUrl)
        return
      /* v8 ignore next -- closed command union */
      default: assertNever(command)
    }
  }, [call, face])
  return { busy, linked, run }
}

/** Ask before an action that changes the account outside DSH; the dialog closes before it confirms. */
function Confirm(props: {
  readonly t: Translate<ConnectorAccountKey>
  readonly title: string
  readonly body: string
  readonly label: string
  readonly disabled: boolean
  readonly onClose: () => void
  readonly onConfirm: () => void
}): ReactNode {
  const { t, title, body, label, disabled, onClose, onConfirm } = props
  const confirm = useCallback((): void => {
    onClose()
    onConfirm()
  }, [onClose, onConfirm])
  return (
    <Modal open title={title} closeLabel={t('close')} onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('action.cancel')}</Button>
        <Button variant="primary" data-modal-autofocus disabled={disabled} onClick={confirm}>{label}</Button>
      </>}>
      <p>{body}</p>
    </Modal>
  )
}

/** Runner of one account's command against the Host. */
type AccountRun = (entry: ConnectorAccountEntry, command: ConnectorAccountCommand) => void

/** One account button, running its own command or asking its own confirmation. */
function AccountButton({ item, label, disabled, entry, run, setConfirming }: {
  readonly item: ConnectorAccountButton
  readonly label: string
  readonly disabled: boolean
  readonly entry: ConnectorAccountEntry
  readonly run: AccountRun
  readonly setConfirming: (item: ConnectorAccountButton) => void
}) {
  const onClick = useCallback((): void => {
    if (item.confirm === undefined) run(entry, item.command)
    else setConfirming(item)
  }, [entry, item, run, setConfirming])
  return <Button variant={item.variant ?? 'outline'} size="sm" disabled={disabled} onClick={onClick}>{label}</Button>
}

/** The confirmation one account button asked for; the dialog closes before it confirms. */
function AccountConfirm({ item, confirm, disabled, entry, run, resolveText, t, onDismiss }: {
  readonly item: ConnectorAccountButton
  readonly confirm: ConnectorAccountConfirmation
  readonly disabled: boolean
  readonly entry: ConnectorAccountEntry
  readonly run: AccountRun
  readonly resolveText: BundleFaceProps['resolveText']
  readonly t: Translate<ConnectorAccountKey>
  readonly onDismiss: () => void
}) {
  const confirmed = useCallback((): void => { run(entry, item.command) }, [entry, item, run])
  return (
    <Confirm t={t} title={resolveText(confirm.title)} body={resolveText(confirm.body)} label={resolveText(confirm.label)}
      disabled={disabled} onClose={onDismiss} onConfirm={confirmed} />
  )
}

/**
 * The `plugins.bundle.config` entry: the account section on its bundle's page.
 * @param props - the bundle's face and the translator.
 * @returns the title, status line, buttons, detail, notes, failure, hint, and the confirmation a button asked for, or
 *   null before the Host lists the account.
 */
export function ConnectorAccountSectionEntry(props: BundleFaceProps): ReactNode {
  const { useConnectorAccounts, account, resolveText, t } = props
  const entry = useConnectorAccounts(state => state.accounts.get(account))
  const { busy, linked, run } = useAccountCommand(props)
  const disabled = busy || !linked
  const [confirming, setConfirming] = useState<ConnectorAccountButton>()
  const dismissConfirm = useCallback((): void => { setConfirming(undefined) }, [])
  if (entry === undefined) return null
  const { display } = entry
  const details = display.failure?.details ?? []
  const confirm = confirming?.confirm
  return (
    <div className={css.section} data-connector-account={display.phase} data-connector-account-key={entry.key}>
      <h4 className={css.title}>{resolveText(entry.copy.title)}</h4>
      <div className={css.status}>
        <StateDot state={TONE[display.phase]} />
        <span className={css.label}>{resolveText(display.status)}</span>
        <div className={css.actions}>{display.buttons.map(item => (
          <AccountButton key={resolveText(item.label)} item={item} label={resolveText(item.label)} disabled={disabled}
            entry={entry} run={run} setConfirming={setConfirming} />
        ))}</div>
      </div>
      {display.detail === undefined ? null : <p className={css.detail}>{resolveText(display.detail)}</p>}
      {display.notes.map((note) => {
        const text = resolveText(note.text)
        return (
          <div key={text} className={css.status}>
            <span className={css.detail}>{text}</span>
            {note.button === undefined ? null : <div className={css.actions}>
              <AccountButton item={note.button} label={resolveText(note.button.label)} disabled={disabled}
                entry={entry} run={run} setConfirming={setConfirming} />
            </div>}
          </div>
        )
      })}
      {display.failure === undefined ? null : (
        <p className={css.failure} role="alert">
          {resolveText(display.failure.text)}
          {details.length === 0 ? null : <> {t('failure.details', { details: details.join(' · ') })}</>}
        </p>
      )}
      <p className={css.hint}>{resolveText(entry.copy.hint)}</p>
      {confirming === undefined || confirm === undefined ? null : (
        <AccountConfirm item={confirming} confirm={confirm} disabled={disabled} entry={entry} run={run}
          resolveText={resolveText} t={t} onDismiss={dismissConfirm} />
      )}
    </div>
  )
}

/** An account's state dot and status line, as a list row outside its bundle page shows it. */
function ConnectorAccountStatus({ useConnectorAccounts, account, resolveText }: BundleFaceProps): ReactNode {
  const entry = useConnectorAccounts(state => state.accounts.get(account))
  if (entry === undefined) return null
  const { display } = entry
  return (
    <span className={css.row} data-connector-account={display.phase} data-connector-account-key={entry.key}>
      <StateDot state={TONE[display.phase]} />
      <span className={css.label}>{resolveText(display.status)}</span>
    </span>
  )
}

/**
 * The `connector.account` Factory: one account by key, for a surface outside the account's bundle page.
 * @param props - the account key, the presentation, the face, and the translator.
 * @returns the account's section or its status line, or null before the Host lists the account.
 */
export function ConnectorAccountFactory(props: FaceProps & ConnectorAccountFactoryInput): ReactNode {
  return props.presentation === 'status' ? <ConnectorAccountStatus {...props} /> : <ConnectorAccountSectionEntry {...props} />
}

function accountOf(state: ConnectorAccountsState, packageName: string): ConnectorAccountEntry | undefined {
  for (const entry of state.accounts.values()) if (entry.packageName === packageName) return entry
  return undefined
}

/**
 * The `plugins.detail.badge` entry shared by every bundle that owns an account.
 * @param props - the open detail page's subject and the face.
 * @returns the display's tag on the page of an enabled bundle that owns an account, or of one of its rows, or null.
 */
export function ConnectorAccountBadgeEntry(props: FaceProps & Pick<PropsRuntime<'plugins.detail.badge'>, 'subject'>): ReactNode {
  const { useConnectorAccounts, resolveText, subject } = props
  const packageName = subject.kind === 'item' || !subject.pkg.enabled ? undefined : subject.pkg.name
  const entry = useConnectorAccounts(state => packageName === undefined ? undefined : accountOf(state, packageName))
  const badge = entry?.display.badge
  return entry === undefined || badge === undefined ? null : <Tag tone={BADGE_TONE[entry.display.phase]}>{resolveText(badge)}</Tag>
}

/**
 * The `plugins.bundle.activation` entry: guidance after the user switches a bundle on while its account is not
 * connected. Connect opens the bundle page and starts the display's `connect` command.
 * @param props - activation callbacks, the bundle's face, and the translator.
 * @returns a prompt shown while disconnected, or null before the Host lists the account. It waits while the account is
 *   checking or connecting, which may still end disconnected, and dismisses itself once the account is connected or
 *   unavailable.
 */
export function ConnectorAccountActivationEntry(
  props: BundleFaceProps & Pick<PropsRuntime<'plugins.bundle.activation'>, 'onDismiss' | 'onOpenDetails'>,
): ReactNode {
  const { useConnectorAccounts, account, resolveText, onDismiss, onOpenDetails, t } = props
  const entry = useConnectorAccounts(state => state.accounts.get(account))
  const { linked, run } = useAccountCommand(props)
  const phase = entry?.display.phase
  useEffect(() => {
    if (phase === 'connected' || phase === 'unavailable') onDismiss()
  }, [phase, onDismiss])
  const connectAccount = useCallback((): void => {
    onOpenDetails()
    if (entry !== undefined && entry.display.connect !== undefined) run(entry, entry.display.connect)
  }, [entry, onOpenDetails, run])
  if (entry === undefined) return null
  const { activation } = entry.copy
  return (
    <Modal open={phase === 'disconnected'} title={resolveText(activation.title)} closeLabel={t('close')} onClose={onDismiss}
      footer={<>
        <Button variant="ghost" onClick={onDismiss}>{t('activation.later')}</Button>
        <Button variant="primary" data-modal-autofocus disabled={!linked} onClick={connectAccount}>{resolveText(activation.connect)}</Button>
      </>}>
      <p>{resolveText(activation.body)}</p>
    </Modal>
  )
}

/**
 * The `shell.overlay` entry: account outcomes reported outside the Plugins panel's lifetime.
 * @param props - the face and the translator.
 * @returns the toast for the latest notice, or null.
 */
export function ConnectorAccountToastEntry({ useConnectorAccounts, resolveText, dismissNotice, t }: FaceProps): ReactNode {
  const notice = useConnectorAccounts(state => state.notice)
  if (notice === undefined) return null
  return notice.kind === 'action-failed'
    ? <Toast key={notice.seq} text={t('notice.action-failed')} icon={<IconWarningOutlineRegular />} onDone={dismissNotice} />
    : <Toast key={notice.seq} text={resolveText(notice.text)} tone="success" onDone={dismissNotice} />
}
