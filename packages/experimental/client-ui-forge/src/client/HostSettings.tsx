/** A provider row's page on the Plugins page: the hosts the provider serves, each with its sign-in state. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Button, IconRefreshOutlineRegular, IconTrashOutlineRegular, SettingsForm, StateDot, Tooltip, type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ForgePanelKey, NS } from './locales.ts'
import { CopyCommandButton } from './CopyCommandButton.tsx'
import type { HostFormActions, HostFormState, HostProblem } from './host-settings-form.ts'
import type { HostSignIn } from './host-sign-in.ts'
import { GITHUB_TOOL, GITLAB_TOOL, toolMissingText } from './forge-tools.ts'
import { rowFormLabels } from './row-form-labels.ts'
import type { StreamSnapshot } from './source.ts'
import css from './HostSettings.module.css'

/** The forge family of a provider row that has a host page. */
export type HostForge = 'github' | 'gitlab'

/** Registration-side face of a provider row's host page. */
export interface HostSettingsInjected extends HostFormActions {
  readonly hooks: {
    /** The saved and staged host lists. */
    readonly hostForm: SnapshotStore<HostFormState>
    /** Sign-in state by listed host. */
    readonly signIn: SnapshotStore<ReadonlyMap<string, HostSignIn>>
    /** The lowercase hosts each provider serves now, by forge family. */
    readonly providerHosts: HostObservable<StreamSnapshot<ReadonlyMap<string, readonly string[]>>>
  }
  /** Which provider the row mounts. */
  readonly forge: HostForge
  /** Read the sign-in state of the listed hosts; `visibly` shows each host as being checked until its read answers. */
  readonly checkSignIn: (hosts: readonly string[], visibly: boolean) => void
  /** Copy a sign-in command and report the outcome. */
  readonly copyCommand: (command: string) => void
}

export type HostSettingsProps = PropsRuntime<'plugins.row.config'> & PropsLocale<typeof NS> & InjectFace<HostSettingsInjected>

type Translate = HostSettingsProps['t']

/** What differs between the two rows' pages. */
interface ForgeCopy {
  /** Key of what the provider's hosts call a change request. */
  readonly noun: ForgePanelKey
  /** The CLI the provider signs in with. */
  readonly cli: string
  /** A host name the field shows as its placeholder and a refusal names as an example. */
  readonly example: string
  /** Key of the refusal of a host the other provider serves. */
  readonly taken: ForgePanelKey
}

const FORGES: Record<HostForge, ForgeCopy> = {
  github: { noun: 'noun.pullRequest', cli: GITHUB_TOOL.command, example: 'github.example.com', taken: 'hosts.taken.gitlab' },
  gitlab: { noun: 'noun.mergeRequest', cli: GITLAB_TOOL.command, example: 'gitlab.example.com', taken: 'hosts.taken.github' },
}

const STATES: Record<HostSignIn['state'], { readonly dot: StateDotState; readonly key: ForgePanelKey }> = {
  ready: { dot: 'done', key: 'hosts.state.ready' },
  unauthenticated: { dot: 'warning', key: 'hosts.state.unauthenticated' },
  'tool-missing': { dot: 'error', key: 'hosts.state.unavailable' },
  unavailable: { dot: 'error', key: 'hosts.state.unavailable' },
  checking: { dot: 'ongoing', key: 'hosts.state.checking' },
}

const CHECKING: HostSignIn = { state: 'checking' }

function problemText(problem: HostProblem, forge: HostForge, t: Translate): string {
  switch (problem.kind) {
    case 'invalid': return t('hosts.invalid', { example: FORGES[forge].example })
    case 'duplicate': return t('hosts.duplicate', { host: problem.host })
    case 'taken': return t(FORGES[forge].taken, { host: problem.host })
    /* v8 ignore next -- closed union. */
    default: return assertNever(problem, 'HostProblem')
  }
}

/** Why a saved host could not be checked: the tool to install when the provider's was not found, else what the check reported. */
function reasonOf(signIn: HostSignIn | undefined, forge: HostForge, t: Translate): string | null {
  if (signIn === undefined || signIn.state === 'checking' || signIn.state === 'ready') return null
  if (signIn.state === 'tool-missing') return toolMissingText(t, forge, signIn.message ?? '')
  return signIn.message
}

/**
 * One host of the list: its name, its sign-in state once the provider serves it, and its removal. A host that needs
 * sign-in shows the provider's command to copy; a host that could not be checked shows why.
 */
function HostRow({ host, forge, signIn, removable, automatic, disabled, onRemove, onCopy, t }: {
  readonly host: string
  /** The provider the row mounts, whose tool a failed check may ask to install. */
  readonly forge: HostForge
  /** The sign-in state of a host the provider serves, or undefined for a host a save would add. */
  readonly signIn: HostSignIn | undefined
  /** Whether the reader can remove the host: another configured host would remain, and the provider did not add it. */
  readonly removable: boolean
  /** Whether the provider added the host because its tool is signed in to it. */
  readonly automatic: boolean
  readonly disabled: boolean
  readonly onRemove: (host: string) => void
  readonly onCopy: (command: string) => void
  readonly t: Translate
}): ReactNode {
  const command = signIn?.state === 'unauthenticated' ? signIn.signIn?.command : undefined
  const reason = command === undefined ? reasonOf(signIn, forge, t) : null
  // A host that cannot be removed says why on a click as well, since a touch screen has no hover.
  const kept = automatic ? t('hosts.signedIn', { cli: FORGES[forge].cli }) : t('hosts.keepOne')
  return (
    <li className={css.host} data-forge-host={host}>
      <div className={css.row}>
        <span className={css.name}>{host}</span>
        {signIn === undefined
          ? <span className={css.unsaved}>{t('hosts.state.unsaved')}</span>
          : (
            <span className={css.state} data-state={signIn.state}>
              <StateDot state={STATES[signIn.state].dot} />
              {t(STATES[signIn.state].key)}
            </span>
          )}
        <Tooltip label={removable ? t('hosts.remove', { host }) : kept} side="bottom" delayMs={500} openOnClick={!removable}>
          <button type="button" className={css.iconButton} aria-label={t('hosts.remove', { host })} aria-disabled={removable ? undefined : true}
            disabled={disabled} onClick={() => { if (removable) onRemove(host) }}>
            <IconTrashOutlineRegular size={14} />
          </button>
        </Tooltip>
      </div>
      {command !== undefined && (
        <div className={css.command}>
          <code className={css.commandText}>{command}</code>
          <CopyCommandButton command={command} copyText={onCopy} label={t('signin.copyShort')}
            ariaLabel={t('signin.copy')} variant="ghost" />
        </div>
      )}
      {reason !== null && reason !== '' && <p className={css.reason}>{reason}</p>}
    </li>
  )
}

/**
 * Render a provider row's configuration: the hosts it serves, staged until one save, and the sign-in state of each
 * host the provider serves, read when the page shows, after a save, and when the window regains focus. The hosts the
 * provider added itself, because its tool is signed in to them, follow the configured ones and have no removal. The
 * summary view names the list.
 * @param props - the Plugins page view, the staged list with its actions, the provider's hosts, the sign-in states, and copy.
 * @returns the row page's form, or the summary line.
 */
export function HostSettings(props: HostSettingsProps): ReactNode {
  const { t, forge, view, add: addHost } = props
  const labelId = useId()
  const messageId = useId()
  const state = props.useHostForm(value => value)
  const signIn = props.useSignIn(value => value)
  const served = props.useProviderHosts(snapshot => snapshot.state.get(forge))
  // The hosts the provider added itself: the ones it serves that neither the saved nor the staged list names.
  const automatic = useMemo(() => {
    const named = new Set([...state.saved, ...state.draft].map(host => host.toLowerCase()))
    return (served ?? []).filter(host => !named.has(host))
  }, [served, state.saved, state.draft])
  const listed = useMemo(() => [...state.saved, ...automatic], [state.saved, automatic])
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<HostProblem>()
  // The effect reads the latest list and check through refs, so it runs again only when the listed hosts change.
  const checked = useRef(listed)
  checked.current = listed
  const checkSignIn = useRef(props.checkSignIn)
  checkSignIn.current = props.checkSignIn
  const shown = view === 'page' && state.available
  const listedKey = listed.join('\n')
  useEffect(() => {
    if (!shown) return
    const again = (): void => { checkSignIn.current(checked.current, false) }
    again()
    window.addEventListener('focus', again)
    return () => { window.removeEventListener('focus', again) }
  }, [shown, listedKey])
  const add = useCallback((): void => {
    const refused = addHost(text)
    setProblem(refused)
    if (refused === undefined) setText('')
  }, [addHost, text])
  if (view === 'summary') return t('hosts.title')
  const disabled = !state.writable || state.saving
  return (
    <SettingsForm labels={rowFormLabels(t, 'hosts.unavailable')} state={state} onSave={props.save} onDiscard={props.discard}>
      <div className={css.field}>
        <div className={css.head}>
          <span className={css.label} id={labelId}>{t('hosts.title')}</span>
          <Tooltip label={t('hosts.recheck')} side="bottom" delayMs={500}>
            <button type="button" className={css.iconButton} aria-label={t('hosts.recheck')} onClick={() => { props.checkSignIn(listed, true) }}>
              <IconRefreshOutlineRegular size={14} />
            </button>
          </Tooltip>
        </div>
        <ul className={css.hosts} aria-labelledby={labelId}>
          {state.draft.map(host => (
            <HostRow key={host} host={host} forge={forge} signIn={state.saved.includes(host) ? signIn.get(host) ?? CHECKING : undefined}
              removable={state.draft.length > 1} automatic={false} disabled={disabled}
              onRemove={props.remove} onCopy={props.copyCommand} t={t} />
          ))}
          {automatic.map(host => (
            <HostRow key={host} host={host} forge={forge} signIn={signIn.get(host) ?? CHECKING}
              removable={false} automatic disabled={disabled} onRemove={props.remove} onCopy={props.copyCommand} t={t} />
          ))}
        </ul>
        <div className={css.addRow}>
          <input className={css.input} type="text" value={text} placeholder={FORGES[forge].example} aria-label={t('hosts.addLabel')}
            aria-invalid={problem === undefined ? undefined : true} aria-describedby={messageId} disabled={disabled}
            autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={(event) => { setText(event.target.value); setProblem(undefined) }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              add()
            }} />
          <Button variant="outline" className={css.add} disabled={disabled || text.trim() === ''} onClick={add}>{t('hosts.add')}</Button>
        </div>
        {problem === undefined
          ? <p id={messageId} className={css.hint}>{t('hosts.hint', { noun: t(FORGES[forge].noun), cli: FORGES[forge].cli })}</p>
          : <p id={messageId} className={css.invalid} role="alert">{problemText(problem, forge, t)}</p>}
      </div>
    </SettingsForm>
  )
}
