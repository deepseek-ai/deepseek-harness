/**
 * Auto mode settings on the bundle's Plugins page: review model and reasoning
 * effort, max output tokens, the safe-call shortcut, the tool-result switch,
 * and the optional denial rules. Each control saves its field to the
 * `auto-review` row configuration as soon as it changes.
 */
import { useState, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, Input, Menu, Switch, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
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
  readonly maxOutputTokens: number
  /** Stored safe-call choice; the Host ignores it while `denySecretReads` is on. */
  readonly safeCalls: boolean
  readonly omitToolResults: boolean
  readonly denyPotentialHarm: boolean
  readonly denyForbidden: boolean
  readonly denyUnrequested: boolean
  readonly denySecretReads: boolean
}

/** Fields edited by one switch each. */
type SwitchField = 'safeCalls' | 'omitToolResults' | 'denyPotentialHarm' | 'denyForbidden' | 'denyUnrequested' | 'denySecretReads'

/** One field write. */
export type AutoReviewSettingsWrite =
  | { readonly field: 'model'; readonly value: AutoReviewRoute | null }
  | { readonly field: 'maxOutputTokens'; readonly value: number }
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

/**
 * Parse the max-output-tokens draft.
 * @param draft - typed text.
 * @returns a positive safe integer, or undefined when the text is not one.
 */
export function parseTokens(draft: string): number | undefined {
  const text = draft.trim()
  if (!/^\d+$/u.test(text)) return undefined
  const value = Number(text)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function sameRoute(left: AutoReviewRoute | null, right: AutoReviewRoute | null): boolean {
  if (left === null || right === null) return left === right
  return left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}

/** The optional denial rules in page order: the configuration field of each and the name its locale keys use. */
const RULES = [
  { field: 'denyPotentialHarm', locale: 'potentialHarm' },
  { field: 'denyForbidden', locale: 'forbidden' },
  { field: 'denyUnrequested', locale: 'unrequested' },
  { field: 'denySecretReads', locale: 'secretReads' },
] as const

/** Shared save state of one control: the value shown while saving, and whether the last save failed. */
function useSaving<T>(save: (value: T) => Promise<boolean>) {
  const [pending, setPending] = useState<{ value: T } | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const commit = async (value: T): Promise<void> => {
    setPending({ value })
    setFailed(false)
    const ok = await save(value)
    setPending(undefined)
    setFailed(!ok)
  }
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
  const [menu, setMenu] = useState<'model' | 'effort' | null>(null)
  const { pending, failed, commit } = useSaving((value: AutoReviewRoute | null) => save({ field: 'model', value }))
  const stored = settings.model ?? null
  const route = pending === undefined ? stored : pending.value
  const found = findModel(catalog.value, route)
  const efforts = found?.reasoning?.efforts ?? []
  const pick = (next: AutoReviewRoute | null): void => {
    setMenu(null)
    if (!sameRoute(next, stored)) void commit(next)
  }
  const locked = disabled || pending !== undefined
  const modelTrigger = (
    <button
      type="button"
      className={css.selector}
      disabled={locked}
      aria-haspopup="menu"
      aria-expanded={menu === 'model'}
      aria-labelledby="auto-review-model-label"
      title={route === null ? undefined : `${route.provider}/${route.model}`}
      onClick={() => { setMenu(menu === 'model' ? null : 'model') }}
    >
      <span className={css.value}>{route === null ? t('settings.model.session') : found?.name ?? route.model}</span>
      <IconChevronDownOutlineRegular className={css.chevron} />
    </button>
  )
  const effortName = efforts.find(effort => effort.id === route?.reasoningEffort)?.name ?? t('settings.effort.default')
  const effortTrigger = (
    <button
      type="button"
      className={css.selector}
      disabled={locked || route === null || efforts.length === 0}
      aria-haspopup="menu"
      aria-expanded={menu === 'effort'}
      aria-label={t('settings.effort.label')}
      onClick={() => { setMenu(menu === 'effort' ? null : 'effort') }}
    >
      <span className={css.value}>{effortName}</span>
      <IconChevronDownOutlineRegular className={css.chevron} />
    </button>
  )
  const models = catalog.value?.groups.reduce((total, group) => total + group.models.length, 0) ?? 0
  return (
    <div className={css.row}>
      <div className={css.text}>
        <div className={css.label} id="auto-review-model-label">{t('settings.model.label')}</div>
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
        {route === null && <p className={css.hint}>{t('settings.effort.sessionHint')}</p>}
        {failed && <p className={css.warn} role="alert">{t('settings.saveFailed')}</p>}
      </div>
      <div className={css.controls}>
        <Menu
          open={menu === 'model'}
          anchor={modelTrigger}
          items={modelMenuItems(catalog.value, t)}
          portal
          minWidthFromAnchor
          align="end"
          selectedId={route === null ? SESSION_MODEL : routeKey(route)}
          onSelect={(id) => { pick(routeFromMenu(id)) }}
          onClose={() => { setMenu(null) }}
        />
        <Menu
          open={menu === 'effort' && route !== null}
          anchor={effortTrigger}
          items={[{ id: '', label: t('settings.effort.default') }, ...efforts.map(effort => ({ id: effort.id, label: effort.name }))]}
          portal
          align="end"
          selectedId={route?.reasoningEffort ?? ''}
          onSelect={(id) => {
            /* v8 ignore next -- the menu opens only for a fixed route. */
            if (route === null) return
            pick(id === '' ? { provider: route.provider, model: route.model } : { provider: route.provider, model: route.model, reasoningEffort: id })
          }}
          onClose={() => { setMenu(null) }}
        />
      </div>
    </div>
  )
}

function TokensRow({ settings, save, disabled, t }: {
  settings: AutoReviewSettings
  save: ReviewSettingsInjected['save']
  disabled: boolean
  t: Translate
}): ReactNode {
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const { pending, failed, commit } = useSaving((value: number) => save({ field: 'maxOutputTokens', value }))
  const text = draft ?? String(pending?.value ?? settings.maxOutputTokens)
  const invalid = draft !== undefined && parseTokens(draft) === undefined
  const submit = (): void => {
    if (draft === undefined) return
    const value = parseTokens(draft)
    if (value === undefined) return
    setDraft(undefined)
    if (value === settings.maxOutputTokens) return
    void commit(value)
  }
  return (
    <div className={css.row}>
      <div className={css.text}>
        <label className={css.label} htmlFor="auto-review-max-output-tokens">{t('settings.tokens.label')}</label>
        <p className={css.desc}>{t('settings.tokens.hint')}</p>
        {invalid && <p className={css.warn} role="alert">{t('settings.tokens.invalid')}</p>}
        {failed && <p className={css.warn} role="alert">{t('settings.saveFailed')}</p>}
      </div>
      <div className={css.controls}>
        <span className={css.number}>
          <Input
            id="auto-review-max-output-tokens"
            inputMode="numeric"
            value={text}
            disabled={disabled || pending !== undefined}
            aria-invalid={invalid || undefined}
            onChange={(event) => { setDraft(event.target.value) }}
            onBlur={submit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit()
              else if (event.key === 'Escape') setDraft(undefined)
            }}
          />
        </span>
      </div>
    </div>
  )
}

function SwitchRow({ field, value, label, hint, heldOff, nested = false, save, disabled, t }: {
  field: SwitchField
  /** Stored value of the field. */
  value: boolean
  label: string
  hint: string
  /** Why the switch shows off and cannot change whatever its stored value; undefined when it follows that value. */
  heldOff?: string | undefined
  /** Lay the switch out as one option of the row that contains it, instead of a row of its own. */
  nested?: boolean
  save: ReviewSettingsInjected['save']
  disabled: boolean
  t: Translate
}): ReactNode {
  const { pending, failed, commit } = useSaving((next: boolean) => save({ field, value: next }))
  return (
    <div className={nested ? css.option : css.row}>
      <div className={css.text}>
        <div className={nested ? css.optionLabel : css.label}>{label}</div>
        <p className={css.desc}>{hint}</p>
        {heldOff !== undefined && <p className={css.hint}>{heldOff}</p>}
        {failed && <p className={css.warn} role="alert">{t('settings.saveFailed')}</p>}
      </div>
      <div className={css.controls}>
        <Switch
          checked={heldOff === undefined && (pending?.value ?? value)}
          label={label}
          disabled={disabled || pending !== undefined || heldOff !== undefined}
          onChange={(next) => { void commit(next) }}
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
export function ReviewSettings({ useSettings, useCatalog, save, retryCatalog, t }: ReviewSettingsProps): ReactNode {
  const snapshot = useSettings(current => current)
  const catalog = useCatalog(current => current)
  const settings = snapshot.value
  if (snapshot.status !== 'ready' || settings === undefined) {
    return snapshot.status === 'unavailable' ? <p className={css.hint}>{t('settings.unavailable')}</p> : null
  }
  const disabled = !snapshot.writable
  return (
    <div className={css.section} data-auto-review-settings="">
      {disabled && <p className={css.hint}>{t('settings.readOnly')}</p>}
      <ModelRow settings={settings} catalog={catalog} save={save} retryCatalog={retryCatalog} disabled={disabled} t={t} />
      <TokensRow settings={settings} save={save} disabled={disabled} t={t} />
      <SwitchRow
        field="safeCalls"
        value={settings.safeCalls}
        label={t('settings.safe.label')}
        hint={t('settings.safe.hint')}
        heldOff={settings.denySecretReads ? t('settings.safe.overridden') : undefined}
        save={save}
        disabled={disabled}
        t={t}
      />
      <SwitchRow
        field="omitToolResults"
        value={settings.omitToolResults}
        label={t('settings.results.label')}
        hint={t('settings.results.hint')}
        save={save}
        disabled={disabled}
        t={t}
      />
      <div className={css.row}>
        <div className={css.text}>
          <div className={css.label} id="auto-review-rules-label">{t('settings.rules.label')}</div>
          <p className={css.desc}>{t('settings.rules.hint')}</p>
        </div>
        <div className={css.options} role="group" aria-labelledby="auto-review-rules-label">
          {RULES.map(rule => (
            <SwitchRow
              key={rule.field}
              field={rule.field}
              value={settings[rule.field]}
              label={t(`settings.${rule.locale}.label`)}
              hint={t(`settings.${rule.locale}.hint`)}
              nested
              save={save}
              disabled={disabled}
              t={t}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
