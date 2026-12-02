/**
 * Auto mode settings on the bundle's Plugins page: review model and, for a
 * fixed model that offers a choice, reasoning effort; the safe-call shortcut;
 * the switch that skips the Auto confirmation; and the unstable tool-result
 * switch. Each control saves its field to the `auto-review` row
 * configuration as soon as it changes.
 */
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu, Switch, Tag, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ModelCatalog, ModelCatalogModel } from '@deepseek-ai/dsh-api-remotes/client'
import type { AutoReviewRoute } from '../types.ts'
import type { CatalogState } from './catalog-source.ts'
import type { NS } from './locales.ts'
import css from './ReviewSettings.module.css'

type Translate = TranslateNS<typeof NS>

/** Fields of the `auto-review` row configuration this page edits, as the Host's settings form reports them. */
export interface AutoReviewSettings {
  /** Fixed review route; null or absent follows the reviewed Session's model. The Host omits a field that was never set. */
  readonly model?: AutoReviewRoute | null
  readonly safeCalls: boolean
  readonly omitToolResults: boolean
  /** Switch to Auto without the permission pickers' confirmation. */
  readonly skipConfirmation: boolean
}

/** Fields edited by one switch each. */
type SwitchField = 'safeCalls' | 'omitToolResults' | 'skipConfirmation'

/** One field write. */
export type AutoReviewSettingsWrite =
  | { readonly field: 'model'; readonly value: AutoReviewRoute | null }
  | { readonly field: SwitchField; readonly value: boolean }

/** Business face of the settings page. */
export interface ReviewSettingsInjected {
  readonly hooks: {
    /** Host configuration of the row; bound as `useSettings`. */
    readonly settings: HostObservable<ConfigFormSnapshot<AutoReviewSettings>>
    /** Model catalog the conversation picker reads; bound as `useCatalog`. */
    readonly catalog: HostObservable<CatalogState>
  }
  /**
   * Save one field.
   * @returns whether the Host accepted it; a rejected transport resolves false.
   */
  readonly save: (write: AutoReviewSettingsWrite) => Promise<boolean>
  /** Load the catalog again after a failure. */
  readonly retryCatalog: () => void
}

/** Full props of the settings page. */
export type ReviewSettingsProps = InjectFace<ReviewSettingsInjected> & PropsLocale<typeof NS>

/** Menu id of the session-model option; route ids are JSON arrays, so it cannot collide. */
const SESSION_MODEL = 'session'

/**
 * Stable menu id of one route.
 * @param route - provider and model.
 * @returns the id.
 */
export function routeKey(route: Pick<AutoReviewRoute, 'provider' | 'model'>): string {
  return JSON.stringify([route.provider, route.model])
}

/**
 * Find a route's catalog entry.
 * @param catalog - loaded catalog, or null.
 * @param route - configured route, or null.
 * @returns the entry, or undefined when the route is null or not listed.
 */
export function findModel(catalog: ModelCatalog | null, route: AutoReviewRoute | null): ModelCatalogModel | undefined {
  if (catalog === null || route === null) return undefined
  return catalog.groups.find(group => group.id === route.provider)?.models.find(model => model.id === route.model)
}

/**
 * Display name of a fixed route.
 * @param catalog - loaded catalog, or null.
 * @param route - fixed route.
 * @returns the catalog name, or the model id while the catalog does not list it.
 */
export function routeName(catalog: ModelCatalog | null, route: AutoReviewRoute): string {
  return findModel(catalog, route)?.name ?? route.model
}

/**
 * Build the grouped model menu: the session model first, then each provider's models.
 * @param catalog - loaded catalog, or null before the first load.
 * @param t - Auto mode translator.
 * @returns menu entries.
 */
export function modelMenuItems(catalog: ModelCatalog | null, t: Translate): MenuEntry[] {
  const items: MenuEntry[] = [
    { type: 'label', id: 'group:session', text: t('settings.model.group') },
    { id: SESSION_MODEL, label: t('settings.model.session') },
  ]
  for (const group of catalog?.groups ?? []) {
    items.push({ type: 'label', id: `group:${group.id}`, text: group.name })
    for (const model of group.models) items.push({ id: routeKey({ provider: group.id, model: model.id }), label: model.name })
  }
  return items
}

/**
 * The route a model-menu pick stores. A picked model uses its default reasoning
 * effort until the effort menu overrides it.
 * @param id - picked menu id.
 * @returns null for the session model, or the fixed route without an effort.
 */
export function routeFromMenu(id: string): AutoReviewRoute | null {
  if (id === SESSION_MODEL) return null
  const [provider, model] = JSON.parse(id) as [string, string]
  return { provider, model }
}

function sameRoute(left: AutoReviewRoute | null, right: AutoReviewRoute | null): boolean {
  if (left === null || right === null) return left === right
  return left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}

/** Shared save state of one control: the value it shows while saving, and whether the last save failed. */
function useSaving<T>(save: (value: T) => Promise<boolean>) {
  const [pending, setPending] = useState<{ value: T } | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const commit = useCallback(async (value: T): Promise<void> => {
    setPending({ value })
    setFailed(false)
    const ok = await save(value)
    setPending(undefined)
    setFailed(!ok)
  }, [save])
  return { pending, failed, commit }
}

function ModelRow({ settings, catalog, save, retryCatalog, disabled, t }: {
  settings: AutoReviewSettings
  catalog: CatalogState
  save: ReviewSettingsInjected['save']
  retryCatalog: () => void
  disabled: boolean
  t: Translate
}): ReactNode {
  const modelLabelId = useId()
  const [menu, setMenu] = useState<'model' | 'effort' | null>(null)
  const stored = settings.model ?? null
  const saveModel = useCallback((value: AutoReviewRoute | null) => save({ field: 'model', value }), [save])
  const { pending, failed, commit } = useSaving(saveModel)
  const route = pending === undefined ? stored : pending.value
  const found = findModel(catalog.value, route)
  const efforts = found?.reasoning?.efforts ?? []
  const closeMenu = useCallback((): void => { setMenu(null) }, [])
  const pick = useCallback((next: AutoReviewRoute | null): void => {
    setMenu(null)
    if (!sameRoute(next, stored)) void commit(next)
  }, [commit, stored])
  /** A model pick: re-picking the current model keeps the effort already chosen for it. */
  const pickModel = useCallback((id: string): void => {
    const next = routeFromMenu(id)
    pick(next !== null && stored !== null && routeKey(next) === routeKey(stored) ? stored : next)
  }, [pick, stored])
  const pickEffort = useCallback((id: string): void => {
    /* v8 ignore next -- the effort menu renders only for a fixed model */
    if (route === null) return
    const { provider, model } = route
    pick(id === '' ? { provider, model } : { provider, model, reasoningEffort: id })
  }, [pick, route])
  const locked = disabled || pending !== undefined
  const activeMenu = locked ? null : menu
  useEffect(() => {
    if (locked) setMenu(null)
  }, [locked])
  const modelTrigger = (
    <button
      type="button"
      className={css.selector}
      disabled={locked}
      aria-haspopup="menu"
      aria-expanded={activeMenu === 'model'}
      aria-labelledby={modelLabelId}
      title={route === null ? undefined : `${route.provider}/${route.model}`}
      onClick={() => { setMenu(activeMenu === 'model' ? null : 'model') }}
    >
      <span className={css.value}>{route === null ? t('settings.model.session') : routeName(catalog.value, route)}</span>
      <IconChevronDownOutlineRegular className={css.chevron} />
    </button>
  )
  const effortId = route?.reasoningEffort
  const effortName = effortId === undefined
    ? t('settings.effort.default')
    : (efforts.find(effort => effort.id === effortId)?.name ?? effortId)
  // Effort is chosen only for a fixed model whose catalog entry offers efforts.
  const effortRoute = efforts.length > 0 ? route : null
  const effortTrigger = (
    <button
      type="button"
      className={css.selector}
      disabled={locked}
      aria-haspopup="menu"
      aria-expanded={activeMenu === 'effort'}
      aria-label={t('settings.effort.label')}
      onClick={() => { setMenu(activeMenu === 'effort' ? null : 'effort') }}
    >
      <span className={css.value}>{effortName}</span>
      <IconChevronDownOutlineRegular className={css.chevron} />
    </button>
  )
  const models = catalog.value?.groups.reduce((total, group) => total + group.models.length, 0) ?? 0
  return (
    <div className={css.row}>
      <div className={css.text}>
        <div className={css.label} id={modelLabelId}>{t('settings.model.label')}</div>
        <p className={css.desc}>{t('settings.model.hint')}</p>
        {catalog.status === 'loading' && catalog.value === null && (
          <p className={css.hint} role="status">{t('settings.catalog.loading')}</p>
        )}
        {catalog.status === 'error' && (
          <div className={css.inline} role="alert">
            <p className={css.warn}>{t('settings.catalog.failed', { error: catalog.error ?? '' })}</p>
            <Button variant="outline" size="sm" onClick={retryCatalog}>{t('settings.catalog.retry')}</Button>
          </div>
        )}
        {catalog.value !== null && catalog.value.failures.length > 0 && (
          <p className={css.hint}>
            {t('settings.catalog.partial', { providers: catalog.value.failures.map(failure => failure.name).join(', ') })}
          </p>
        )}
        {catalog.status === 'ready' && models === 0 && <p className={css.hint}>{t('settings.catalog.empty')}</p>}
        {route !== null && catalog.status === 'ready' && found === undefined && (
          <p className={css.warn} role="alert">{t('settings.model.unavailable')}</p>
        )}
        {failed && <p className={css.warn} role="alert">{t('settings.saveFailed')}</p>}
      </div>
      <div className={css.controls}>
        <Menu
          open={activeMenu === 'model'}
          anchor={modelTrigger}
          items={modelMenuItems(catalog.value, t)}
          portal
          minWidthFromAnchor
          align="end"
          selectedId={route === null ? SESSION_MODEL : routeKey(route)}
          onSelect={pickModel}
          onClose={closeMenu}
        />
        {effortRoute !== null && (
          <Menu
            open={activeMenu === 'effort'}
            anchor={effortTrigger}
            items={[{ id: '', label: t('settings.effort.default') }, ...efforts.map(effort => ({ id: effort.id, label: effort.name }))]}
            portal
            align="end"
            selectedId={effortRoute.reasoningEffort ?? ''}
            onSelect={pickEffort}
            onClose={closeMenu}
          />
        )}
      </div>
    </div>
  )
}

function SwitchRow({ field, value, label, hint, badge, save, disabled, t }: {
  field: SwitchField
  /** Stored value of the field. */
  value: boolean
  label: string
  hint: string
  /** Tag after the label, such as the mark of an unstable setting. */
  badge?: string | undefined
  save: ReviewSettingsInjected['save']
  disabled: boolean
  t: Translate
}): ReactNode {
  const saveSwitch = useCallback((next: boolean) => save({ field, value: next }), [field, save])
  const { pending, failed, commit } = useSaving(saveSwitch)
  const change = useCallback((next: boolean): void => { void commit(next) }, [commit])
  return (
    <div className={css.row}>
      <div className={css.text}>
        <div className={css.heading}>
          <span className={css.label}>{label}</span>
          {badge !== undefined && <Tag tone="warning">{badge}</Tag>}
        </div>
        <p className={css.desc}>{hint}</p>
        {failed && <p className={css.warn} role="alert">{t('settings.saveFailed')}</p>}
      </div>
      <div className={css.controls}>
        <Switch
          checked={pending?.value ?? value}
          label={label}
          disabled={disabled || pending !== undefined}
          onChange={change}
        />
      </div>
    </div>
  )
}

/**
 * Render the settings section.
 * @param props - row configuration and catalog hooks, the save action, and copy.
 * @returns the settings rows, or the reason they cannot be edited.
 */
export function ReviewSettings({ useSettings, useCatalog, save: saveField, retryCatalog, t }: ReviewSettingsProps): ReactNode {
  const snapshot = useSettings(current => current)
  const catalog = useCatalog(current => current)
  // One write at a time: the form publishes only the latest of overlapping writes, so a
  // second write started meanwhile would show its control's old value until both settle.
  const [saving, setSaving] = useState(0)
  const save = useCallback<ReviewSettingsInjected['save']>(async (write) => {
    setSaving(count => count + 1)
    try {
      return await saveField(write)
    } finally {
      setSaving(count => count - 1)
    }
  }, [saveField])
  const settings = snapshot.value
  if (snapshot.status !== 'ready' || settings === undefined) {
    return snapshot.status === 'unavailable' ? <p className={css.hint}>{t('settings.unavailable')}</p> : null
  }
  const readOnly = !snapshot.writable
  const disabled = readOnly || saving > 0
  return (
    <div className={css.section} data-auto-review-settings="">
      {readOnly && <p className={css.hint}>{t('settings.readOnly')}</p>}
      <ModelRow settings={settings} catalog={catalog} save={save} retryCatalog={retryCatalog} disabled={disabled} t={t} />
      <SwitchRow
        field="safeCalls"
        value={settings.safeCalls}
        label={t('settings.safe.label')}
        hint={t('settings.safe.hint')}
        save={save}
        disabled={disabled}
        t={t}
      />
      <SwitchRow
        field="skipConfirmation"
        value={settings.skipConfirmation}
        label={t('settings.skipConfirmation.label')}
        hint={t('settings.skipConfirmation.hint')}
        save={save}
        disabled={disabled}
        t={t}
      />
      <SwitchRow
        field="omitToolResults"
        value={settings.omitToolResults}
        label={t('settings.results.label')}
        hint={t('settings.results.hint')}
        badge={t('settings.unstable')}
        save={save}
        disabled={disabled}
        t={t}
      />
    </div>
  )
}
