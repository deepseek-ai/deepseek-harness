/** Auxiliary model and reasoning choices for the active tasks in Settings. */
import { useCallback, useId, useState } from 'react'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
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

function PreferenceMenu({ label, value, items, busy, disabled, hint, onSelect }: {
  label: string
  value: string
  hint?: string | undefined
  items: MenuEntry[]
  busy: boolean
  disabled: boolean
  onSelect: (key: string) => void
}) {
  const [open, setOpen] = useState(false)
  const valueId = useId()
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((key: string) => {
    close()
    if (key !== value) onSelect(key)
  }, [close, value, onSelect])
  if (open && disabled) setOpen(false)
  const selected = items.find(item => item.id === value)
  return <Menu open={open && !disabled} onClose={close} items={hint ? items.map(item =>
    item.id === 'automatic' && !('type' in item)
      ? { ...item, label: <>{item.label}<small className={css.menuHint}>{hint}</small></> }
      : item) : items} selectedId={value}
  portal autoFocus align="end" minWidthFromAnchor onSelect={select}
  anchor={<button type="button" className={css.preferenceTrigger} value={value} disabled={disabled}
    aria-label={label} aria-describedby={valueId} aria-busy={busy} aria-haspopup="menu" aria-expanded={open}
    onClick={() => { setOpen(!open) }}>
    <span id={valueId}>{selected && !('type' in selected) && selected.label}</span>
    <IconChevronDownOutlineRegular />
  </button>}
  />
}

/** Outside a conversation, the default primary model supplies the preview. */
function preview(catalog: ModelCatalog, model: Choice): Route | undefined {
  if (typeof model !== 'string') return model
  if (model === 'primary') return catalog.default
  const target = catalog.auxiliaryAutomatic
  if (target === 'primary') return catalog.default
  return target ?? undefined
}

function PreferenceRow({ label, setting, selection, disabled, defaultEffort, busy: rowBusy, shared, catalog, routes, groups, t, write }: {
  label: string
  setting: SettingsNamespaceView
  selection: Preference
  disabled: boolean | undefined
  defaultEffort: Task['defaultEffort'] | undefined
  busy: boolean
  shared: Preference
  catalog: ModelCatalog
  routes: ReadonlyMap<string, { route: Route; model: ModelCatalogModel }>
  groups: MenuEntry[]
  t: Props['t']
  write: (setting: SettingsNamespaceView, selection: Selection, effort?: string) => Promise<void>
}) {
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
  const models: MenuEntry[] = id === undefined
    ? [{ id: 'automatic', label: t('auxiliaryAutomatic') }]
    : [{ id: 'auxiliary', label: t('auxiliaryUseDefault') }, { id: 'primary', label: t('auxiliaryPrimary') }]
  if (typeof model === 'object' && !routes.has(current)) {
    models.push({ id: current, disabled: true, label: `${t('auxiliaryUnavailable')} · ${model.provider}/${model.model}` })
  }
  const levels: MenuEntry[] = [
    { type: 'label', id: 'reasoning-levels', text: t('modelReasoning') },
    { id: '', label: defaultLabel },
  ]
  if (reasoningEffort !== undefined && !efforts.some(item => item.id === reasoningEffort)) {
    levels.push({ id: reasoningEffort, disabled: true, label: `${t('auxiliaryUnavailable')} · ${reasoningEffort}` })
  }
  const selectModel = useCallback((key: string) => {
    if (id === undefined && key === 'automatic') void write(setting, { model: key })
    else if (id !== undefined && (key === 'primary' || key === 'auxiliary')) void write(setting, { id, model: key })
    else {
      const selected = routes.get(key)
      /* v8 ignore next -- every selectable exact route comes from this catalog */
      if (selected !== undefined) void write(setting, { ...selection, model: selected.route })
    }
  }, [id, routes, selection, setting, write])
  const selectEffort = useCallback((key: string) => {
    void write(setting, selection, key)
  }, [selection, setting, write])
  return (
    <div className={css.auxiliaryRow} data-auxiliary-slot={id}>
      <span>{label}</span>
      <PreferenceMenu label={label} items={[...models, ...groups]} value={current} busy={rowBusy}
        hint={id === undefined ? t('auxiliaryAutomaticHint') : undefined} disabled={Boolean(disabled)} onSelect={selectModel} />
      <PreferenceMenu label={`${label} · ${t('modelReasoning')}`} value={reasoningEffort ?? ''}
        items={[...levels, ...efforts.map(item => ({ id: item.id, label: item.name }))]}
        disabled={Boolean(disabled) || !canSelectEffort} busy={rowBusy && canSelectEffort}
        onSelect={selectEffort} />
    </div>
  )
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
  const write = useCallback(async (setting: SettingsNamespaceView, selection: Selection, effort?: string) => {
    const { ns, revision } = setting
    const publish = (status: WriteStatus) => { setWrites(current => new Map(current).set(ns, status)) }
    publish({ kind: 'saving', revision, pending: { ...selection, reasoningEffort: effort || undefined } })
    try {
      const outcome = await save(setting, edits(selection.model, effort))
      if (outcome.kind === 'written') {
        setWrites((current) => {
          const next = new Map(current)
          next.delete(ns)
          return next
        })
      } else if (outcome.kind === 'refused') publish({ kind: 'failed', message: outcome.message, stale: false, revision })
      else publish({ kind: 'failed', message: t(outcome.kind === 'conflict' ? 'auxiliaryConflict' : 'auxiliaryUnconfirmed'), stale: true, revision })
    } catch {
      publish({ kind: 'failed', message: t('auxiliaryUnconfirmed'), stale: true, revision })
    }
  }, [save, t])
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
    let label = t('auxiliaryDefaultModel')
    if (task) label = task.id === 'session-title' ? t('sessionTitleModel') : slotLabel(task.label)
    return {
      setting, failure, defaultEffort: task?.defaultEffort,
      label,
      selection: pending ?? (task ? preference(schema, setting, task) : shared),
      busy: saving || loading,
      disabled: readOnly || loading || refreshing || refreshError !== null || saving || failure?.stale,
    }
  }
  const rows = tasks?.map(task => fields(task.namespace, task)) ?? [fields(namespace)]
  const routes = new Map<string, { route: Route; model: ModelCatalogModel }>()
  const groups: MenuEntry[] = []
  for (const group of pickerGroups(catalog.groups)) {
    groups.push({ type: 'label', id: `provider:${group.id}`, text: group.name })
    for (const model of group.models) {
      const route = { provider: group.id, model: model.id }
      const key = keyOf(route)
      routes.set(key, { route, model })
      groups.push({ id: key, label: `${model.name} · ${group.name}` })
    }
  }

  return (
    <section className={`${css.rowCard} ${css.auxiliary}`} data-plugin-models={tasks ? true : undefined} aria-label={heading} aria-busy={busy || loading}>
      <div className={css.sectionHeader}>
        <h3 className={css.rowName}>{heading}</h3>
        <p className={css.advancedHint}>{tasks ? t('taskModelHint') : t('auxiliaryHint')}</p>
      </div>
      {rows.map(row => <PreferenceRow key={row.setting.ns} {...row} shared={shared} catalog={catalog}
        routes={routes} groups={groups} t={t} write={write} />)}
      {tasks && readOnly && <p className={css.notice}>{t('readOnly')}</p>}
      {writing && <p className={css.advancedHint} role="status">{t('applying')}</p>}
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
