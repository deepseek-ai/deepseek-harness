/** Show each active task on its bundle or its own built-in Plugins page. */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelDirectoryResolver } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AuxiliaryModels, type AuxiliaryActions } from './AuxiliaryModels.tsx'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import { AUXILIARY_NS } from './store.ts'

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
 * @returns controls only for declarations owned by the selected plugin.
 */
export function PluginModels(props: TaskPage) {
  const catalog = props.useCatalog(state => state.value)
  const view = props.useSettings(state => state.view)
  if ('view' in props && props.view === 'summary') return props.t('taskModelSummary')
  const namespace = view?.namespaces.find(row => row.ns === AUXILIARY_NS)
  if (!view || !namespace || !catalog) return null
  const tasks = catalog.auxiliarySlots?.filter((task) => {
    if ('taskId' in props) return task.entryId === undefined && task.id === props.taskId
    const { subject } = props
    return subject.kind === 'bundle' && subject.pkg.enabled
      && subject.pkg.rows.some(row => row.enabled && row.rowId === task.entryId)
  })
  if (!tasks?.length) return null
  return (
    <AuxiliaryModels key={JSON.stringify(tasks.map(task => task.id))} tasks={tasks}
      data={{ catalog, namespace }} readOnly={!view.writable} t={props.t}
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
