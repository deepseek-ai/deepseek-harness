/** Body of a `create_personalized_page` card: location choice, creation progress, undo and restore. */
import { useCallback, useId, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { Button, IconChevronDownOutlineRegular, IconWarningTriangleOutlineRegular, Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ActionCardBodyProps } from '@deepseek-ai/dsh-client-ui-action-cards/client'
import type { CreationSlot, PageData, PageDetails, PageVerb } from '@deepseek-ai/dsh-creation-recommendations/types'
import type { RecommendationKey } from './locales.ts'
import css from './Card.module.css'

/** Body props: the frame's card props plus this browser's cost-notice preference. */
export type PageCardProps = ActionCardBodyProps<'creationRecommendations'> & { readonly infoDismissed: SnapshotStore<boolean> }

type LocationChoice = CreationSlot | 'custom'
type CardVerb = PageVerb | 'dismiss'

const slotSchema = z.enum(['sidebar-right', 'page', 'sidebar-left'])
const detailsSchema = z.object({ slot: slotSchema, initialContent: z.string().optional() }) satisfies z.ZodType<PageDetails>
const dataSchema = z.object({
  slot: slotSchema, customLocation: z.string().optional(), bundleName: z.string().optional(),
  application: z.enum(['applied', 'restart-required', 'overridden', 'failed', 'cancelled']).optional(),
}) satisfies z.ZodType<PageData>

/** Phases with their own status copy. */
const PHASE_KEYS: readonly RecommendationKey[] = [
  'dismissed', 'creating', 'installing', 'cancelled', 'installed', 'kept', 'removed', 'failed', 'interrupted', 'unconfirmed',
]
/** Refusal reasons with their own copy; any other reason reads as unavailable. */
const REASON_KEYS: readonly RecommendationKey[] = [
  'unknown', 'access-denied', 'not-live-root', 'closing', 'unavailable', 'invalid-location', 'read-only', 'source-missing',
]

/** Application outcomes have their own copy; the phase copy of failed and cancelled describes creation instead. */
const APPLICATION_KEYS: Readonly<Record<Exclude<NonNullable<PageData['application']>, 'applied'>, RecommendationKey>> = {
  'restart-required': 'restart-required', overridden: 'overridden', failed: 'applicationFailed', cancelled: 'applicationCancelled',
}

function keyOf(keys: readonly RecommendationKey[], value: string): RecommendationKey | undefined {
  return keys.find(key => key === value)
}

function LocationPicker({ value, disabled, onChange, t }: {
  value: LocationChoice
  disabled: boolean
  onChange: (value: LocationChoice) => void
} & PropsLocale<'creationRecommendations'>) {
  const [open, setOpen] = useState(false)
  const closeMenu = useCallback(() => { setOpen(false) }, [])
  const selectLocation = useCallback((id: string) => { onChange(id as LocationChoice); setOpen(false) }, [onChange])
  const toggleMenu = useCallback(() => { setOpen(current => !current) }, [])
  return <Menu open={open && !disabled} portal autoFocus compact
    listClassName={css.locationMenu} selectedId={value}
    onClose={closeMenu}
    onSelect={selectLocation}
    items={(['sidebar-right', 'page', 'sidebar-left', 'custom'] as const).map(id => ({
      id, label: <span className={css.locationOption}><span>{t(id)}</span><span>{t(`${id}Hint`)}</span></span>,
    }))}
    anchor={<Button variant="outline" size="sm" disabled={disabled} className={css.locationButton}
      aria-label={`${t('location')}: ${t(value)}`} aria-haspopup="menu" aria-expanded={open && !disabled}
      onClick={toggleMenu}>
      {t(value)}<IconChevronDownOutlineRegular size={14} />
    </Button>} />
}

/** Creation controls: placement choice, dismiss, and the primary verb labelled for its pending state. */
function OfferControls({
  location, busy, customLocation, customId, createKey, setSelected, setCustom, onDismiss, onCreate, t,
}: {
  readonly location: LocationChoice
  readonly busy: boolean
  readonly customLocation: string
  readonly customId: string
  readonly createKey: RecommendationKey
  readonly setSelected: (value: LocationChoice) => void
  readonly setCustom: (value: string) => void
  readonly onDismiss: () => void
  readonly onCreate: () => void
} & PropsLocale<'creationRecommendations'>) {
  return <div className={css.controls}>
    <div className={css.locationRow}>
      <span className={css.locationLabel}>{t('location')}</span>
      <LocationPicker value={location} disabled={busy} onChange={setSelected} t={t} />
    </div>
    {location === 'custom' && <div className={css.customLocation}>
      <label htmlFor={customId} className={css.locationLabel}>{t('customLabel')}</label>
      <textarea id={customId} value={customLocation} rows={2} maxLength={1000} disabled={busy}
        placeholder={t('customPlaceholder')} onChange={(event) => { setCustom(event.target.value) }} />
    </div>}
    <footer className={css.footer}>
      <div className={css.actions}>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onDismiss}>{t('dismiss')}</Button>
        <Button variant="primary" size="sm" disabled={busy || location === 'custom' && customLocation.trim() === ''}
          onClick={onCreate}>
          {t(createKey)}
        </Button>
      </div>
    </footer>
  </div>
}

/** Placement summary for a card that no longer offers creation, with its in-flight verbs. */
function PlacementControls({
  data, page, phase, busy, pending, installed, onCancel, onUndo, onRestore, t,
}: {
  readonly data: PageData | undefined
  readonly page: PageDetails
  readonly phase: RecommendationKey | undefined
  readonly busy: boolean
  readonly pending: CardVerb | undefined
  readonly installed: boolean
  readonly onCancel: () => void
  readonly onUndo: () => void
  readonly onRestore: () => void
} & PropsLocale<'creationRecommendations'>) {
  return <div className={css.placement}>
    <p className={css.description}>{t('location')} · {data?.customLocation ?? t(data?.slot ?? page.slot)}</p>
    {phase === 'creating' && <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
      {t(pending === 'cancel' ? 'cancelling' : 'cancel')}
    </Button>}
    {installed && <Button variant="ghost" size="sm" disabled={busy} onClick={onUndo}>{t('undo')}</Button>}
    {phase === 'removed' && <Button variant="primary" size="sm" disabled={busy} onClick={onRestore}>
      {t(pending === 'restore' ? 'restoring' : 'restore')}
    </Button>}
  </div>
}

/**
 * Display creation, persistent installation, reversible removal and restoration below the frame's summary; a card whose
 * fields fail the page schema shows the frame's fallback.
 * @param props - card, state, actions, folded-text component and notice preference.
 * @returns the card body.
 */
export function PageCardBody(props: PageCardProps) {
  const details = detailsSchema.safeParse(props.proposal.details)
  if (!details.success) return props.fallback
  return <CardBody {...props} page={details.data} />
}

/** The card body of a page that satisfies the schema; its handlers bind that page and the chosen placement. */
function CardBody({ decision, summary, act, infoDismissed, t, Folded, page }: PageCardProps & { readonly page: PageDetails }) {
  const parsed = decision === undefined ? undefined : dataSchema.safeParse(decision.data)
  const data = parsed?.success === true ? parsed.data : undefined
  const phase = decision === undefined ? undefined : keyOf(PHASE_KEYS, decision.phase)
  const [selected, setSelected] = useState<LocationChoice>()
  const [custom, setCustom] = useState<string>()
  const [info, setInfo] = useState<boolean>()
  const subscribe = useCallback((listener: () => void) => infoDismissed.subscribe(listener), [infoDismissed])
  const noticeDismissed = useSyncExternalStore(subscribe, () => infoDismissed.getSnapshot())
  const infoId = useId()
  const customId = useId()
  const [pending, setPending] = useState<CardVerb>()
  const [error, setError] = useState<RecommendationKey>()
  const offer = decision === undefined || phase === 'cancelled' || phase === 'failed' || phase === 'interrupted' || phase === 'unconfirmed'
  const infoOpen = info ?? (offer && !noticeDismissed)
  const toggleInfo = useCallback(() => {
    setInfo(!infoOpen)
    if (infoOpen) infoDismissed.set(true)
  }, [infoDismissed, infoOpen])
  const busy = pending !== undefined
  const slot = selected !== undefined && selected !== 'custom' ? selected : data?.slot ?? page.slot
  const location = selected ?? (data?.customLocation === undefined ? slot : 'custom')
  const customLocation = custom ?? data?.customLocation ?? ''
  const installed = phase === 'installed' || phase === 'kept'
  let createKey: RecommendationKey = 'retry'
  if (decision === undefined) createKey = 'create'
  if (pending === 'create') createKey = 'starting'
  const run = useCallback(async (verb: CardVerb): Promise<void> => {
    setPending(verb)
    setError(undefined)
    if (verb === 'create' || verb === 'dismiss') { infoDismissed.set(true); setInfo(false) }
    const placement = { slot, ...location === 'custom' ? { customLocation: customLocation.trim() } : {} }
    try {
      const result = await act(verb, verb === 'create' || verb === 'dismiss' ? placement : undefined)
      if (result === undefined) setError('transport')
      else if (result.status === 'refused' || result.status === 'unconfirmed') setError(keyOf(REASON_KEYS, result.reason) ?? 'unavailable')
    } catch {
      // A lost reply does not prove failure; replay supplies the durable decision.
      setError('transport')
    } finally { setPending(undefined) }
  }, [act, customLocation, infoDismissed, location, slot])
  const dismiss = useCallback((): void => { void run('dismiss') }, [run])
  const create = useCallback((): void => { void run('create') }, [run])
  const cancel = useCallback((): void => { void run('cancel') }, [run])
  const undo = useCallback((): void => { void run('undo') }, [run])
  const restore = useCallback((): void => { void run('restore') }, [run])
  return <>
    <header className={css.header}><span className={css.heading}>{t('heading')}
      <Tooltip label={t('creationInfo')} side="top" portal disabled={infoOpen}>
        <Button variant="ghost" size="sm" className={css.infoButton} aria-label={t('creationInfo')}
          aria-expanded={infoOpen} aria-controls={infoId} onClick={toggleInfo}>
          <IconWarningTriangleOutlineRegular size={14} />
        </Button>
      </Tooltip>
    </span>
    {phase !== undefined && <span role="status" className={css.phase} data-phase={phase}>{t(phase)}</span>}
    </header>
    {infoOpen && <div id={infoId} role="note" className={css.info}>
      <p>{t('creationMethod')}</p>
      <p><strong>{t('creationCost')}</strong></p>
      <p>{t('creationBackground')}</p>
      {data?.bundleName !== undefined && <p>{t('sourceRetained')}</p>}
    </div>}
    <div className={css.body}>
      {summary}
      {page.initialContent !== undefined && <div className={css.content}>
        <span className={css.contentLabel}>{t('initialContent')}</span>
        <Folded text={page.initialContent} expandLabel={t('expandContent')} collapseLabel={t('collapseContent')} />
      </div>}
      {data?.application !== undefined && data.application !== 'applied' && phase !== 'failed'
        && <p role="status" className={css.status}>{t(APPLICATION_KEYS[data.application])}</p>}
      {error !== undefined && <p role="alert" className={css.status}>{t(error)}</p>}
      {offer
        ? <OfferControls location={location} busy={busy} customLocation={customLocation} customId={customId}
          createKey={createKey} setSelected={setSelected} setCustom={setCustom} onDismiss={dismiss} onCreate={create} t={t} />
        : <PlacementControls data={data} page={page} phase={phase} busy={busy} pending={pending} installed={installed}
          onCancel={cancel} onUndo={undo} onRestore={restore} t={t} />}
    </div>
  </>
}
