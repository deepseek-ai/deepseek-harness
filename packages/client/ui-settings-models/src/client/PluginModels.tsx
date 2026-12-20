/** Show each active task on its bundle or its own built-in Plugins page. */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { ModelDirectoryResolver } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AuxiliaryModels, type AuxiliaryActions } from './AuxiliaryModels.tsx'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import { AUXILIARY_NS, type AuxiliarySettings } from './store.ts'

type PluginModelsInjected = AuxiliaryActions & {
  t: ModelsSectionInjected['t']
  hooks: { catalog: ModelDirectoryResolver['catalogState']; settings: SettingsDescribeFace }
}

type TaskPage = InjectFace<PluginModelsInjected> & (
  | Pick<PropsRuntime<'plugins.bundle.settings'>, 'subject'>
  | (Pick<PropsRuntime<'plugins.item'>, 'view'> & { taskId: string })
)

/**
 * @param props - active bundle or built-in task page and shared catalog.
 * @returns The plugin's task controls or a retry notice if its model settings cannot load.
 */
export function PluginModels(props: TaskPage) {
  const { value: catalog, error: catalogError, status } = props.useCatalog(state => state)
  const { view, error: settingsError } = props.useSettings(state => state)
  if ('view' in props && props.view === 'summary') return props.t('taskModelSummary')
  const namespace = view?.namespaces.find(row => row.ns === AUXILIARY_NS)
  if (view && !namespace) return null
  let page: string
  let tasks: ModelCatalog['auxiliarySlots']
  if ('taskId' in props) {
    page = props.taskId
    tasks = catalog?.auxiliarySlots?.filter(task => task.entryId === undefined && task.id === page)
  } else {
    const { subject } = props
    if (subject.kind !== 'bundle' || !subject.pkg.enabled) return null
    const active = subject.pkg.rows.filter(row => row.enabled)
    if (!active.length) return null
    page = subject.pkg.name
    tasks = catalog?.auxiliarySlots?.filter(task => active.some(row => row.rowId === task.entryId))
  }
  if (catalog && !tasks?.length) return null
  // Without either answer, wait for both reads to fail before offering a general retry.
  if (!catalog && !view && (settingsError === null || catalogError === null)) return null
  let data: AuxiliarySettings | undefined
  if (settingsError !== null) data = { error: props.t('auxiliarySettingsFailed') }
  else if (catalogError !== null) data = { error: props.t('loadFailed') }
  else if (catalog && namespace) data = { catalog, namespace }
  return (
    <AuxiliaryModels key={page} tasks={tasks}
      data={data} readOnly={!view?.writable || status !== 'ready'} t={props.t}
      slotLabel={props.slotLabel} reload={props.reload} save={props.save} />
  )
}

/**
 * Follow the existing model catalog so opening Plugins requires no provider or credential reads.
 * @param ctx - client context with the shared model directory.
 * @param injected - shared selectors, saving and localized copy.
 */
export function registerPluginModels(ctx: Context, injected: PluginModelsInjected): void {
  ctx.slots.inject('plugins.bundle.settings', () => ctx.slots.register({
    name: 'plugins.bundle.settings', id: 'auxiliary-model', inject: () => injected,
  }, PluginModels))
  ctx.slots.inject('plugins.item', () => {
    const pages = new Map<string, () => void>()
    const { catalog } = injected.hooks
    const update = () => {
      const tasks = catalog.getSnapshot().value?.auxiliarySlots ?? []
      const builtin = tasks.filter(task => task.entryId === undefined)
      for (const [id, dispose] of pages) {
        if (builtin.some(task => task.id === id)) continue
        dispose()
        pages.delete(id)
      }
      for (const task of builtin) {
        if (pages.has(task.id)) continue
        pages.set(task.id, ctx.slots.register({
          name: 'plugins.item', id: task.id, order: 50, label: () => injected.slotLabel(task.label),
          inject: () => ({ ...injected, taskId: task.id }),
        }, PluginModels))
      }
    }
    const unsubscribe = catalog.subscribe(update)
    update()
    return () => {
      unsubscribe()
      for (const dispose of pages.values()) dispose()
    }
  })
}
