/**
 * Body of an `enable_official_plugin` card: the plugin's catalog text, its details link, the user's choice and its
 * outcome, and the account connection of an enabled official connector.
 */
import { useCallback, useEffect, useId, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { CONNECTOR_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { Button, IconWarningOutlineRegular, PluginArtworkDefault, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LocalizedText } from '@deepseek-ai/dsh-package-manifest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ActionCardId } from '@deepseek-ai/dsh-action-cards/types'
import type { ActionCardBodyProps } from '@deepseek-ai/dsh-client-ui-action-cards/client'
import type { PluginDetails, RecommendationDetails } from '@deepseek-ai/dsh-plugin-recommendations/types'
import type { RecommendationKey } from './locales.ts'
import css from './Card.module.css'

/** Catalog text the Host returned for an installed or installable plugin. */
export type CatalogDetails = Exclude<RecommendationDetails, { readonly status: 'refused' }>

/** Plugin-lifetime services the body uses besides the frame's props. */
export interface PluginCardServices {
  /** Catalog text by plugin name, kept for this plugin's lifetime so later cards of the same plugin render it at once. */
  readonly catalog: SnapshotStore<Readonly<Record<string, CatalogDetails>>>
  /**
   * Read the current catalog text of a card's plugin.
   * @param sessionId - the displayed Session.
   * @param cardId - the card's id.
   * @returns the Host's answer, or undefined when the reply was lost.
   */
  readonly describe: (sessionId: SessionId, cardId: ActionCardId) => Promise<RecommendationDetails | undefined>
  /** Refresh the visible card when the Host connection is re-established. */
  readonly subscribeReset: (listener: () => void) => () => void
  /** Preview an official connector only while the Connectors section supplies its detail view. */
  readonly useConnectorPreview: () => ((packageName: string) => void) | undefined
  /** Open the plugin's details page without enabling it; an official connector's page also connects its account. */
  readonly openDetails: (packageName: string) => void
  /** Whether a request can reach the host on the current connection. */
  readonly connected: () => boolean
  /** Announce a failed attempt only to the user who initiated it. */
  readonly reportFailure: (key: 'enableFailedToast' | 'installFailedToast' | 'dismissFailedToast' | 'transport' | 'closing') => void
  /** Pick the interface language's text. */
  readonly resolveText: (text: LocalizedText) => string
}

/** Body props: the frame's card props plus the plugin-lifetime services. */
export type PluginCardProps = ActionCardBodyProps<'pluginRecommendations'> & PluginCardServices

type CardVerb = 'enable' | 'approve' | 'dismiss'

const detailsSchema = z.object({ name: z.string() }) satisfies z.ZodType<PluginDetails>
/** Recorded decision data the body reads; see `PluginData` for its meaning. */
const dataSchema = z.object({
  application: z.literal('restart-required').optional(), errorCode: z.string().optional(), pendingBuilds: z.array(z.string()).min(1).optional(),
})
type CardData = z.infer<typeof dataSchema>

/** Phases that still allow a retry; any other recorded phase is settled. */
const OPEN_PHASES: readonly string[] = ['failed', 'unconfirmed']
/** Refusal reasons with their own copy; any other reason reads as unavailable. */
const REASON_KEYS: readonly RecommendationKey[] = ['unknown', 'unavailable', 'access-denied', 'not-live-root', 'closing']

function reasonKey(reason: string): RecommendationKey {
  return REASON_KEYS.find(key => key === reason) ?? 'unavailable'
}

/**
 * Status copy of a recorded phase; `restart-required` refines enabled, and a failed connector installation names its
 * blocked install scripts or its own recovery.
 */
function statusKey(phase: string, data: CardData, installable: boolean): RecommendationKey | undefined {
  switch (phase) {
    case 'failed': return !installable ? phase : data.pendingBuilds === undefined ? 'install-failed' : 'builds-blocked'
    case 'unconfirmed': return phase
    // A recorded enable action can outlive the plugin's current selection or runtime state.
    case 'enabled': return data.application === 'restart-required' ? 'restart-required' : undefined
    default: return undefined
  }
}

/** Alert copy of a failed change's management error; a failed installation's status already names its recovery. */
function failureKey(data: CardData, installable: boolean): RecommendationKey | undefined {
  if (data.errorCode === undefined) return undefined
  if (data.errorCode === 'incompatible-version') return 'version-error'
  return installable ? undefined : 'management-error'
}

/** Copy of the primary action: an official connector installs, or allows its blocked scripts, before it is enabled. */
function primaryKey(installable: boolean, approving: boolean, pending: boolean, phase: string | undefined): RecommendationKey {
  if (installable) return pending ? 'installing' : approving ? 'approveBuilds' : 'install'
  return pending ? 'working' : phase === undefined ? 'enable' : 'retry'
}

/** The card's primary action, running the card's current primary verb. */
function PrimaryAction({ verb, busy, loading, installable, pending, phase, run, t }: {
  readonly verb: 'enable' | 'approve'
  readonly busy: boolean
  readonly loading: boolean
  readonly installable: boolean
  readonly pending: CardVerb | undefined
  readonly phase: string | undefined
  readonly run: (verb: CardVerb) => Promise<void>
  readonly t: PluginCardProps['t']
}) {
  const act = useCallback((): void => { void run(verb) }, [run, verb])
  return <Button variant="primary" size="sm" disabled={busy || loading} onClick={act}>
    {t(primaryKey(installable, verb === 'approve', pending === verb, phase))}
  </Button>
}

const ARTWORK_SIZE = 30

/** Decorative artwork shares the title's existing click target when details are available. */
function PluginTitle({ title, icon, official }: { title: string; icon: string | undefined; official: string }) {
  const [failedIcon, setFailedIcon] = useState<string>()
  return <>
    <span className={css.icon} aria-hidden="true">
      {icon === undefined || icon === failedIcon
        ? <PluginArtworkDefault size={ARTWORK_SIZE} />
        : <img src={icon} alt="" width={ARTWORK_SIZE} height={ARTWORK_SIZE} onError={() => { setFailedIcon(icon) }} />}
    </span>
    <span className={css.title}>
      <strong className={css.name}>{title}</strong>
      <Tag tone="info" className={css.badge}>{official}</Tag>
    </span>
  </>
}

/** The account connection of an enabled official connector whose details page holds it. */
function ConnectAction({ name, openDetails, t }: {
  readonly name: string
  readonly openDetails: PluginCardServices['openDetails']
  readonly t: PluginCardProps['t']
}) {
  const open = useCallback((): void => { openDetails(name) }, [name, openDetails])
  return <Button variant="primary" size="sm" onClick={open}>{t('connect')}</Button>
}

/**
 * Display one plugin card: its current catalog title and description, the user's choice and its outcome.
 * Until the plugin's first catalog lookup returns, a placeholder line and the disabled actions hold the final layout;
 * after each action the card looks the plugin up again and keeps its current text until the answer arrives.
 * A lost lookup preserves cached details and actions. Without cached details, the card shows its identity alone.
 * An unnamed card shows the frame's fallback. Installed connectors open their bundle details even when Connectors is off. Only the
 * pre-installation preview requires Connectors. A failed installation that reported blocked install scripts offers to allow them. An
 * enabled official connector offers its account connection beside the plugin details, unless the card was dismissed or
 * its last decision failed.
 * @param props - card, state, actions and plugin-lifetime services.
 * @returns the card body.
 */
export function PluginCardBody({
  proposal, decision, sessionId, fallback, act, catalog, describe, subscribeReset, openDetails,
  useConnectorPreview, connected, reportFailure, resolveText, t,
}: PluginCardProps) {
  const details = detailsSchema.safeParse(proposal.details)
  const name = details.success ? details.data.name : undefined
  const preview = useConnectorPreview()
  const subscribe = useCallback((listener: () => void) => catalog.subscribe(listener), [catalog])
  const cached = useSyncExternalStore(subscribe, () => {
    const entries = catalog.getSnapshot()
    return name !== undefined && Object.hasOwn(entries, name) ? entries[name] : undefined
  })
  // This card's latest lookup: undefined while loading, null when the reply was lost.
  const [lookup, setLookup] = useState<RecommendationDetails | null>()
  const [attempt, setAttempt] = useState({ recovering: false })
  const [pending, setPending] = useState<CardVerb>()
  const [error, setError] = useState<RecommendationKey>()
  const descriptionId = useId()
  const phase = decision?.phase
  useEffect(() => subscribeReset(() => { setAttempt({ recovering: false }) }), [subscribeReset])
  useEffect(() => {
    if (name === undefined) return undefined
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // The gateway can briefly lose the Remote during a reload. Only repeat the read, never the profile change.
    const delays = attempt.recovering ? [400, 1000, 2000] : []
    const receive = (value: RecommendationDetails | undefined) => {
      if (!current) return
      if (value === undefined || (value.status === 'refused' && value.reason === 'closing')) {
        const delay = delays.shift()
        if (delay !== undefined) {
          timer = setTimeout(read, delay)
          return
        }
      }
      if (value !== undefined && value.status !== 'refused') catalog.set({ ...catalog.getSnapshot(), [name]: value })
      setLookup(value ?? null)
    }
    function read() {
      describe(sessionId, proposal.cardId).then(receive, () => receive(undefined))
    }
    read()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [catalog, describe, sessionId, proposal.cardId, name, phase, attempt])
  // A refusal overrides the catalog. A missing reply leaves the last known presentation intact.
  const current = lookup?.status === 'refused' ? lookup : cached ?? lookup
  const loading = current === undefined || (attempt.recovering && lookup === undefined)
  const available = current?.status === 'available' ? current : undefined
  const uninstalled = current?.status === 'installable' ? current : undefined
  const installable = uninstalled !== undefined
  const run = useCallback(async (verb: CardVerb) => {
    const failed = verb === 'dismiss' ? 'dismissFailedToast' : installable ? 'installFailedToast' : 'enableFailedToast'
    if (!connected()) {
      reportFailure(failed)
      return
    }
    let recovering = false
    setPending(verb)
    setError(undefined)
    try {
      const result = await act(verb)
      if (result === undefined) reportFailure('transport')
      else if (result.status === 'refused' && result.reason === 'closing' && verb !== 'dismiss') {
        recovering = true
        reportFailure('closing')
      } else if (result.status === 'refused') setError(reasonKey(result.reason))
      else if (result.status === 'unconfirmed') setError('unconfirmed')
      else if (verb !== 'dismiss' && result.status === 'settled' && result.decision.phase === 'failed') {
        const fields = result.decision.data
        if (fields?.errorCode !== 'incompatible-version' && !fields?.pendingBuilds) reportFailure(failed)
      }
    } catch {
      // The Host operation may have committed before a connection loss; retry is idempotent.
      reportFailure('transport')
    } finally {
      setPending(undefined)
      // The recorded phase can stay the same while the plugin changed, as after a second failure of an installation that landed.
      if (recovering) setLookup(undefined)
      setAttempt({ recovering })
    }
  }, [act, connected, installable, reportFailure])
  const retryLookup = useCallback(() => {
    setError(undefined)
    setLookup(undefined)
    setAttempt({ recovering: false })
  }, [])
  const dismissCard = useCallback(() => { void run('dismiss') }, [run])
  if (name === undefined) return fallback
  const parsed = dataSchema.safeParse(decision?.data ?? {})
  const data: CardData = parsed.success ? parsed.data : {}
  const settled = phase !== undefined && !OPEN_PHASES.includes(phase)
  // A retry button carries the recorded failure across reloads. Only a live attempt raises a toast.
  const retryableFailure = phase === 'failed' && !installable && available?.enabled !== true
  const status = phase === undefined || retryableFailure ? undefined : statusKey(phase, data, installable)
  // A settled card keeps its recorded outcome; a later catalog change does not reopen or relabel it.
  const offered = !settled && available?.enabled !== true
  const enable = offered && (available !== undefined || installable || loading)
  // The Host allows only the scripts this card's failed installation recorded.
  const builds = installable && phase === 'failed' ? data.pendingBuilds : undefined
  const primary = builds === undefined ? 'enable' : 'approve'
  // A dismissed card stays closed even when its connector was enabled elsewhere afterwards, and a failed one keeps its
  // failure, since the account belongs to a running connector and this one did not start.
  const info = uninstalled ?? available
  const installed = info?.status === 'available' ? info : undefined
  const connect = installed?.connector === true && installed.enabled && phase !== 'dismissed' && phase !== 'failed'
  const lookupProblem = !settled && current?.status === 'refused' ? current.reason : undefined
  const failure = phase === 'failed' && (!retryableFailure || data.errorCode === 'incompatible-version') ? failureKey(data, installable) : undefined
  // A failed follow-up read must not obscure the outcome of the user's action.
  const actionProblem = offered ? error : undefined
  const warning = failure === 'version-error' ? failure : lookupProblem === undefined ? undefined
    : phase === 'unconfirmed' ? 'unconfirmed' : actionProblem ?? lookupProblem
  const alert = actionProblem ?? failure
  const title = info === undefined ? proposal.title : resolveText(info.title)
  // Identify connectors even during the first lookup, before the Host returns the catalog entry.
  const connector = CONNECTOR_BUNDLES.some(bundle => bundle === name)
  const canOpenBundle = !connector || installed !== undefined
  const showDetails = current === null ? undefined : installable ? preview : canOpenBundle ? openDetails : undefined
  const Description = showDetails === undefined ? 'p' : 'span'
  const identity = <>
    <PluginTitle title={title} icon={info?.icon} official={t('official')} />
    {warning !== undefined ? <span id={descriptionId} role="alert" className={css.warning}>
      <IconWarningOutlineRegular size={12} aria-hidden="true" />
      {t(warning)}
    </span> : (loading || info !== undefined) && <Description id={descriptionId} className={css.description}>
      {info === undefined ? <span className={css.placeholder} /> : resolveText(info.description)}
    </Description>}
  </>
  const busy = pending !== undefined
  const actions = offered && current !== null && !connect && <div className={css.actions}>
    {lookupProblem !== undefined ? <Button variant="primary" size="sm" disabled={busy} onClick={retryLookup}>
      {t('retryLookup')}
    </Button> : (!busy || pending === 'dismiss') && <Button variant="ghost" size="sm" className={css.dismiss} disabled={busy || loading} onClick={dismissCard}>
      {t(pending === 'dismiss' ? 'working' : 'dismiss')}
    </Button>}
    {enable && <PrimaryAction verb={primary} busy={busy} loading={loading} installable={installable}
      pending={pending} phase={phase} run={run} t={t} />}
  </div>
  return <div className={css.body} data-turn-card aria-busy={loading || undefined}>
    <div className={css.summary}>
      <div className={css.info}>
        {showDetails === undefined ? identity : <button type="button" className={css.details} onClick={() => { showDetails(name) }}
          aria-label={t('detailsFor', { title })} aria-describedby={info === undefined && warning === undefined ? undefined : descriptionId}>
          {identity}
        </button>}
      </div>
      {builds === undefined && actions}
      {connect && <ConnectAction name={name} openDetails={openDetails} t={t} />}
    </div>
    {warning === undefined && <>
      {status !== undefined && (actionProblem === undefined || builds !== undefined) && <p role="status" className={css.status}>{t(status)}</p>}
      {builds !== undefined && <ul className={css.builds}>{builds.map(build => <li key={build}><code>{build}</code></li>)}</ul>}
      {alert !== undefined && <p role="alert" className={css.status}>{t(alert)}</p>}
    </>}
    {builds !== undefined && actions}
  </div>
}
