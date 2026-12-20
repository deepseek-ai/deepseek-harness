/** Auxiliary model and reasoning choices for the active tasks in Settings. */
import { useState } from 'react'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import type { ModelsOperations, SettingsWriteOutcome } from './operations.ts'
import type { AuxiliarySettings, ModelsSettingsStore } from './store.ts'
import css from './ModelsSection.module.css'

type Route = { provider: string; model: string }
type Choice = Route | 'automatic' | 'auxiliary' | 'conversation'
type Preference = { model: Choice; reasoningEffort?: string }
/** Page-owned reads and writes behind the auxiliary selectors. */
export type AuxiliaryActions = {
  slotLabel: ModelsSettingsStore['slotLabel']
  reload: ModelsSettingsStore['reloadAuxiliary']
  save: (namespace: SettingsNamespaceView, operation: SettingsPathOpView) => Promise<SettingsWriteOutcome>
}

/**
 * Use the same revision checks for the shared default and plugin overrides.
 * @param controller - Models page and shared settings mirror.
 * @param operations - Host configuration writer.
 * @returns localized labels, reload and save actions.
 */
export function auxiliaryActions(controller: ModelsSettingsStore, operations: ModelsOperations): Omit<AuxiliaryActions, 'reload'> {
  return {
    slotLabel: label => controller.slotLabel(label),
    save: async (namespace, operation) => {
      const outcome = await operations.writeSettings(namespace.ns, [operation], namespace.revision)
      if (outcome.kind === 'written') controller.acceptWrite(namespace, outcome.view)
      if (controller.store.getSnapshot().status !== 'idle') await controller.load()
      return outcome
    },
  }
}

type Props = AuxiliaryActions & {
  tasks?: ModelCatalog['auxiliarySlots']
  data: AuxiliarySettings | undefined
  readOnly: boolean
  t: ModelsSectionInjected['t']
}

function field(value: JsonValue | undefined, name: string) {
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, name)) return value[name]
  return undefined
}

/** Read one row from the redacted settings document. */
function preference(value: JsonValue | undefined, fallback: Choice): Preference {
  const saved = field(value, 'model')
  const effort = field(value, 'reasoningEffort')
  const provider = field(saved, 'provider')
  const model = field(saved, 'model')
  let choice = fallback
  if (saved === 'automatic' || saved === 'auxiliary' || saved === 'conversation') choice = saved
  if (typeof provider === 'string' && typeof model === 'string') choice = { provider, model }
  return { model: choice, ...typeof effort === 'string' ? { reasoningEffort: effort } : {} }
}

function keyOf(model: Choice): string {
  return typeof model === 'string' ? model : JSON.stringify([model.provider, model.model])
}

/** A conversation can use another model. This preview only supplies effort choices. */
function preview(catalog: ModelCatalog, model: Choice) {
  const find = (route: Route) => catalog.groups.find(group => group.id === route.provider)
    ?.models.find(candidate => candidate.id === route.model)
  if (typeof model !== 'string') return find(model)
  if (model === 'automatic') {
    for (const provider of ['deepseek-account', 'deepseek-official']) {
      if (catalog.failures.some(failure => failure.id === provider)) return undefined
      const flash = find({ provider, model: 'deepseek-flash' })
      if (flash !== undefined) return flash
    }
  }
  return find(catalog.default)
}

/**
 * Edit the shared default or the tasks of a single plugin. A model change clears that row's effort.
 * @param props - Confirmed settings, available models and revision-checked writer.
 * @returns The default and the tasks registered by running plugins.
 */
export function AuxiliaryModels({ tasks, data, readOnly, t, reload, slotLabel, save }: Props) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; stale: boolean }>()
  const refresh = async () => {
    setBusy(true)
    try {
      const error = await reload()
      setFailure(error === null ? undefined : { message: error, stale: true })
    } catch {
      setFailure({ message: t('auxiliaryUnconfirmed'), stale: true })
    } finally {
      setBusy(false)
    }
  }
  const retry = (
    <button type="button" className={css.textAction} disabled={busy} onClick={() => { void refresh() }}>{t('retry')}</button>
  )
  const heading = tasks ? t('title') : t('auxiliaryModels')
  if (!data) return null
  if ('error' in data) return <p role="alert" className={css.error}>{t('auxiliaryModels')} · {data.error} {retry}</p>
  const { catalog, namespace } = data
  const shared = preference(field(namespace.value, 'default'), 'automatic')
  const slots = field(namespace.value, 'slots')
  const disabled = readOnly || busy || failure?.stale
  const write = async (path: string[], value: Preference) => {
    setBusy(true)
    setFailure(undefined)
    try {
      const outcome = await save(namespace, { op: 'set', path, value })
      if (outcome.kind === 'unconfirmed') setFailure({ message: t('auxiliaryUnconfirmed'), stale: true })
      else if (outcome.kind !== 'written') setFailure({ message: outcome.message, stale: outcome.kind === 'conflict' })
    } catch {
      setFailure({ message: t('auxiliaryUnconfirmed'), stale: true })
    } finally {
      setBusy(false)
    }
  }
  const routes = new Map<string, Route>()
  const groups = catalog.groups.map(group => (
    <optgroup key={group.id} label={group.name}>
      {group.models.map((model) => {
        const route = { provider: group.id, model: model.id }
        const key = keyOf(route)
        routes.set(key, route)
        return <option key={key} value={key}>{model.name} · {group.name}</option>
      })}
    </optgroup>
  ))
  const row = (label: string, { model, reasoningEffort }: Preference, id?: string) => {
    const path = id === undefined ? ['default'] : ['slots', id]
    const current = keyOf(model)
    const target = model === 'auxiliary' ? shared.model : model
    const efforts = preview(catalog, target)?.reasoning?.efforts ?? []
    const inherited = model === 'auxiliary' ? shared.reasoningEffort : undefined
    const level = efforts.find(item => item.id === inherited)
    let defaultLabel = t('auxiliaryDefault')
    if (level !== undefined) defaultLabel = t('retryModeDefault').replace('{mode}', level.name)
    else if (inherited !== undefined) defaultLabel = `${t('auxiliaryUnavailable')} · ${inherited}`
    return (
      <div className={css.auxiliaryRow} key={JSON.stringify(path)} data-auxiliary-slot={id}>
        <span>{label}</span>
        <select className={`${css.input} ${css.selectInput}`} aria-label={label} value={current}
          disabled={disabled} onChange={(event) => {
            const key = event.target.value
            if (key === 'automatic' || key === 'conversation' || key === 'auxiliary') {
              void write(path, { model: key })
              return
            }
            const selected = routes.get(key)
            /* v8 ignore next -- every selectable exact route comes from this catalog */
            if (selected !== undefined) void write(path, { model: selected })
          }}>
          {id === undefined && <option value="automatic">{t('auxiliaryAutomatic')}</option>}
          {id !== undefined && <option value="auxiliary">{t('auxiliaryUseDefault')}</option>}
          {id !== undefined && <option value="conversation">{t('auxiliaryConversation')}</option>}
          {typeof model === 'object' && !routes.has(current) && (
            <option value={current} disabled>{t('auxiliaryUnavailable')} · {model.provider}/{model.model}</option>
          )}
          {groups}
        </select>
        <select className={`${css.input} ${css.selectInput}`} aria-label={`${label} · ${t('modelReasoning')}`}
          value={reasoningEffort ?? ''} disabled={disabled || (efforts.length === 0 && reasoningEffort === undefined)}
          onChange={(event) => {
            const effort = event.target.value
            void write(path, effort === '' ? { model } : { model, reasoningEffort: effort })
          }}>
          <option value="">{defaultLabel}</option>
          {reasoningEffort !== undefined && !efforts.some(item => item.id === reasoningEffort) && (
            <option value={reasoningEffort} disabled>{t('auxiliaryUnavailable')} · {reasoningEffort}</option>
          )}
          {efforts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </div>
    )
  }
  return (
    <section className={`${css.rowCard} ${css.auxiliary}`} aria-label={heading} aria-busy={busy}>
      <div className={css.sectionHeader}>
        <h3 className={css.rowName}>{heading}</h3>
        <p className={css.advancedHint}>{tasks ? t('taskModelHint') : t('auxiliaryHint')}</p>
      </div>
      <div className={css.auxiliaryRow} aria-hidden="true">
        <span /><span className={css.fieldLabel}>{t('model')}</span><span className={css.fieldLabel}>{t('modelReasoning')}</span>
      </div>
      {tasks
        ? tasks.map(slot => row(slotLabel(slot.label), preference(field(slots, slot.id), slot.defaultModel), slot.id))
        : row(t('auxiliaryDefaultModel'), shared)}
      {!tasks && <p className={css.advancedHint}>{t('auxiliaryPrivacy')}</p>}
      {catalog.failures.length > 0 && <p className={css.notice}>{t('loadFailed')} · {catalog.failures.map(item => item.name).join(', ')} {retry}</p>}
      {failure !== undefined && <p className={css.error} role="alert">{failure.message} {retry}</p>}
    </section>
  )
}
