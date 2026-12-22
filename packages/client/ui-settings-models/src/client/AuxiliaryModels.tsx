/** Auxiliary model and reasoning choices for the active tasks in Settings. */
import { useState } from 'react'
import type { ModelCatalog, ModelCatalogModel } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import type { ModelsOperations, SettingsWriteOutcome } from './operations.ts'
import type { AuxiliarySettings, ModelsSettingsStore } from './store.ts'
import css from './ModelsSection.module.css'

type Route = { provider: string; model: string }
type Choice = Route | 'automatic' | 'auxiliary' | 'primary'
type Task = NonNullable<ModelCatalog['auxiliarySlots']>[number]
type Selection =
  | { id?: undefined; model: Route | 'automatic' }
  | { id: string; model: Route | 'auxiliary' | 'primary' }
type Preference = Selection & { reasoningEffort?: string | undefined }
type WriteStatus =
  | { kind: 'saving'; revision: number; pending: Preference }
  | { kind: 'saved'; revision: number }
  | { kind: 'failed'; message: string; stale: boolean; revision: number }

/** Page-owned reads and writes behind the auxiliary selectors. */
export type AuxiliaryActions = {
  schema: SettingsSchemaOperations
  slotLabel: ModelsSettingsStore['slotLabel']
  pickerGroups: ModelsSettingsStore['pickerGroups']
  reload: ModelsSettingsStore['reloadAuxiliary']
  save: (namespace: SettingsNamespaceView, edits: SettingsPathOpView[]) => Promise<SettingsWriteOutcome>
}

/**
 * Use the same revision checks for the shared default and plugin overrides.
 * @param controller - Models page and shared settings mirror.
 * @param operations - Host configuration writer.
 * @returns Settings schema operations, localized labels and the save action.
 */
export function auxiliaryActions(controller: ModelsSettingsStore, operations: ModelsOperations): Omit<AuxiliaryActions, 'reload'> {
  return {
    schema: controller.schema,
    slotLabel: label => controller.slotLabel(label),
    pickerGroups: groups => controller.pickerGroups(groups),
    save: async (namespace, edits) => {
      const outcome = await operations.writeSettings(namespace.ns, edits, namespace.revision)
      if (outcome.kind === 'written') controller.acceptWrite(namespace, outcome.view)
      return outcome
    },
  }
}

type Props = AuxiliaryActions & {
  tasks?: readonly (Task & { namespace: SettingsNamespaceView })[] | undefined
  data: AuxiliarySettings | undefined
  readOnly: boolean
  loading: boolean
  t: ModelsSectionInjected['t']
}

function preference(schema: SettingsSchemaOperations, namespace: SettingsNamespaceView, task?: Task): Preference {
  const { value } = namespace
  const saved = schema.getPath(value, ['model'])
  const effort = schema.getPath(value, ['reasoningEffort'])
  const provider = schema.getPath(saved, ['provider'])
  const model = schema.getPath(saved, ['model'])
  const route = typeof provider === 'string' && typeof model === 'string' ? { provider, model } : undefined
  const level = typeof effort === 'string' ? { reasoningEffort: effort } : {}
  if (!task) return { model: route ?? 'automatic', ...level }
  const policy = saved === 'auxiliary' || saved === 'primary' ? saved : task.defaultModel
  return { id: task.id, model: route ?? policy, ...level }
}

/** An effort-only edit preserves the model, including an omitted model on a task row. */
function edits(model: Choice, effort?: string): SettingsPathOpView[] {
  const clear: SettingsPathOpView = { op: 'unset', path: ['reasoningEffort'] }
  if (effort === undefined) return [{ op: 'set', path: ['model'], value: model }, clear]
  if (effort === '') return [clear]
  return [{ op: 'set', path: ['reasoningEffort'], value: effort }]
}

function keyOf(model: Choice): string {
  return typeof model === 'string' ? model : JSON.stringify([model.provider, model.model])
}

/** Outside a conversation, the default primary model supplies the preview. */
function preview(catalog: ModelCatalog, model: Choice): Route | undefined {
  if (typeof model !== 'string') return model
  if (model === 'primary') return catalog.default
  const target = catalog.auxiliaryAutomatic
  if (target === 'primary') return catalog.default
  return target ?? undefined
}

/**
 * Edit the shared default or the tasks of a single plugin. A model change clears that row's effort.
 * @param props - Confirmed settings, available models and revision-checked writer.
 * @returns The default and the tasks registered by running plugins.
 */
export function AuxiliaryModels({ tasks, data, readOnly, loading, t, reload, slotLabel, pickerGroups, save, schema }: Props) {
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [writes, setWrites] = useState<ReadonlyMap<string, WriteStatus>>(() => new Map())
  const refresh = async () => {
    setRefreshing(true)
    setWrites(new Map())
    try {
      setRefreshError(await reload())
    } catch {
      setRefreshError(t('auxiliaryUnconfirmed'))
    } finally {
      setRefreshing(false)
    }
  }
  const writing = [...writes.values()].some(status => status.kind === 'saving')
  const busy = refreshing || writing
  const retry = (
    <button type="button" className={css.textAction} disabled={busy} onClick={() => { void refresh() }}>{t('retry')}</button>
  )
  const heading = tasks ? t('title') : t('auxiliaryModels')
  if (!data) return null
  if ('error' in data) return <p role="alert" className={css.error}>{t('auxiliaryModels')} · {data.error} {retry}</p>
  const { catalog, namespace } = data
  const shared = preference(schema, namespace)
  const fields = (setting: SettingsNamespaceView, task?: Task) => {
    const status = writes.get(setting.ns)
    const saving = status?.kind === 'saving'
    const pending = saving && status.revision === setting.revision ? status.pending : undefined
    let failure
    if (status?.kind === 'failed' && setting.revision <= status.revision) failure = status
    return {
      setting, failure, defaultEffort: task?.defaultEffort,
      label: task ? slotLabel(task.label) : t('auxiliaryDefaultModel'),
      selection: pending ?? (task ? preference(schema, setting, task) : shared),
      busy: saving || loading,
      saved: status?.kind === 'saved' && status.revision === setting.revision,
      disabled: readOnly || loading || refreshing || refreshError !== null || saving || failure?.stale,
    }
  }
  const rows = tasks?.map(task => fields(task.namespace, task)) ?? [fields(namespace)]
  const saved = !busy && rows.some(row => row.saved) && !rows.some(row => row.failure)
  let statusLabel = t('auxiliaryImmediate')
  if (writing) statusLabel = t('applying')
  else if (saved) statusLabel = t('auxiliarySaved')
  const write = async (setting: SettingsNamespaceView, selection: Selection, effort?: string) => {
    const { ns, revision } = setting
    const publish = (status: WriteStatus) => { setWrites(current => new Map(current).set(ns, status)) }
    publish({ kind: 'saving', revision, pending: { ...selection, reasoningEffort: effort || undefined } })
    try {
      const outcome = await save(setting, edits(selection.model, effort))
      if (outcome.kind === 'written') publish({ kind: 'saved', revision: outcome.view.revision })
      else if (outcome.kind === 'refused') publish({ kind: 'failed', message: outcome.message, stale: false, revision })
      else publish({ kind: 'failed', message: t(outcome.kind === 'conflict' ? 'auxiliaryConflict' : 'auxiliaryUnconfirmed'), stale: true, revision })
    } catch {
      publish({ kind: 'failed', message: t('auxiliaryUnconfirmed'), stale: true, revision })
    }
  }
  const routes = new Map<string, { route: Route; model: ModelCatalogModel }>()
  const groups = pickerGroups(catalog.groups).map(group => (
    <optgroup key={group.id} label={group.name}>
      {group.models.map((model) => {
        const route = { provider: group.id, model: model.id }
        const key = keyOf(route)
        routes.set(key, { route, model })
        return <option key={key} value={key}>{model.name} · {group.name}</option>
      })}
    </optgroup>
  ))
  const row = ({ label, setting, selection, disabled, defaultEffort, busy: rowBusy }: typeof rows[number]) => {
    const { id, model, reasoningEffort } = selection
    const current = keyOf(model)
    const target = model === 'auxiliary' ? shared.model : model
    const route = preview(catalog, target)
    const reasoning = route && routes.get(keyOf(route))?.model.reasoning
    const efforts = reasoning?.efforts ?? []
    const canSelectEffort = efforts.length > 0 || reasoningEffort !== undefined
    const inherited = defaultEffort === 'inherit' && model === 'auxiliary' ? shared.reasoningEffort : undefined
    const level = defaultEffort === 'lowest' ? efforts[0] : efforts.find(item => item.id === inherited)
    let defaultLabel = t('auxiliaryDefault')
    if (level !== undefined) defaultLabel = t('retryModeDefault').replace('{mode}', () => level.name)
    else if (inherited !== undefined) defaultLabel = `${t('auxiliaryUnavailable')} · ${inherited}`
    return (
      <div className={css.auxiliaryRow} key={setting.ns} data-auxiliary-slot={id}>
        <span>{label}</span>
        <select className={`${css.input} ${css.selectInput}`} aria-label={label} value={current} aria-busy={rowBusy}
          disabled={disabled} onChange={(event) => {
            const key = event.target.value
            if (id === undefined && key === 'automatic') void write(setting, { model: key })
            else if (id !== undefined && (key === 'primary' || key === 'auxiliary')) void write(setting, { id, model: key })
            else {
              const selected = routes.get(key)
              /* v8 ignore next -- every selectable exact route comes from this catalog */
              if (selected !== undefined) void write(setting, { ...selection, model: selected.route })
            }
          }}>
          {id === undefined && <option value="automatic">{t('auxiliaryAutomatic')}</option>}
          {id !== undefined && <option value="auxiliary">{t('auxiliaryUseDefault')}</option>}
          {id !== undefined && <option value="primary">{t('auxiliaryPrimary')}</option>}
          {typeof model === 'object' && !routes.has(current) && (
            <option value={current} disabled>{t('auxiliaryUnavailable')} · {model.provider}/{model.model}</option>
          )}
          {groups}
        </select>
        <select className={`${css.input} ${css.selectInput}`} aria-label={`${label} · ${t('modelReasoning')}`}
          value={reasoningEffort ?? ''} disabled={disabled || !canSelectEffort} aria-busy={rowBusy && canSelectEffort}
          onChange={(event) => { void write(setting, selection, event.target.value) }}>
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
    <section className={`${css.rowCard} ${css.auxiliary}`} data-plugin-models={tasks ? true : undefined} aria-label={heading} aria-busy={busy || loading}>
      <div className={css.sectionHeader}>
        <h3 className={css.rowName}>{heading}</h3>
        <p className={css.advancedHint}>{tasks ? t('taskModelHint') : t('auxiliaryHint')}</p>
      </div>
      <div className={css.auxiliaryRow} aria-hidden="true">
        <span /><span className={css.fieldLabel}>{t('model')}</span><span className={css.fieldLabel}>{t('modelReasoning')}</span>
      </div>
      {rows.map(row)}
      {tasks && readOnly && <p className={css.notice}>{t('readOnly')}</p>}
      {!readOnly && <p className={css.advancedHint} role="status">{statusLabel}</p>}
      {tasks?.some(task => task.notice === 'history') && <p className={css.advancedHint}>{t('timelinePrivacy')}</p>}
      {tasks?.some(task => task.notice === 'fullAccess') && <p className={css.advancedHint}>{t('reviewPermission')}</p>}
      {tasks?.some(task => task.notice === 'sessionLog') && <p className={css.advancedHint}>{t('titlePrivacy')}</p>}
      {catalog.failures.length > 0 && <p className={css.notice}>{t('auxiliaryPartial')} · {catalog.failures.map(item => item.name).join(', ')} {retry}</p>}
      {refreshError !== null && <p className={css.error} role="alert">{refreshError} {retry}</p>}
      {rows.map(({ setting, failure, label }) => failure && (
        <p key={setting.ns} className={css.error} role="alert">
          {rows.length > 1 && `${label} · `}{failure.message} {retry}
        </p>
      ))}
    </section>
  )
}
