// @vitest-environment jsdom
/** Recovery on plugin pages when the shared model catalog or profile cannot be read. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelDirectoryResolver } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { PluginsSubject } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { SettingsMirrorSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { PluginModels } from '../src/client/PluginModels.tsx'
import { en, type ModelsKey } from '../src/client/locales.ts'

afterEach(cleanup)

const catalog: ModelCatalog = {
  default: { provider: 'p', model: 'm' }, groups: [], failures: [], routableProviders: [],
  auxiliarySlots: [
    { id: 'timeline-report', entryId: 'timeline', label: 'Reports', defaultModel: 'auxiliary' },
    { id: 'session-title', label: 'Titles', defaultModel: 'auxiliary' },
  ],
}

const profile: SettingsMirrorSnapshot = {
  status: 'ready', error: null, view: {
    writable: true, hasDocument: true, namespaces: [{
      ns: 'auxiliary-model', value: {}, revision: 0, schema: {}, applies: 'live', autoGenerate: false, secrets: [],
    }],
  },
}

function bundle(rowId = 'timeline', enabled = true): PluginsSubject {
  return { kind: 'bundle', pkg: {
    name: rowId, enabled, official: true, availability: 'profile', installed: true,
    rows: [{ rowId, moduleName: rowId, enabled: true }],
  } }
}

function page() {
  const source = createSnapshotStore<ReturnType<ModelDirectoryResolver['catalogState']['getSnapshot']>>({
    value: null, status: 'error', error: 'catalog offline',
  })
  const settings = createSnapshotStore<SettingsMirrorSnapshot>(profile)
  const reload = vi.fn<() => Promise<string | null>>()
  const props = {
    useCatalog: bindSnapshotSelector(source), useSettings: bindSnapshotSelector(settings),
    slotLabel: String, t: (key: ModelsKey) => en[key], save: vi.fn(), reload,
  }
  return { source, settings, props, reload }
}

it('offers Retry on active bundles when the first catalog read fails', async () => {
  const { source, settings, props, reload } = page()
  const pending = Promise.withResolvers<string | null>()
  reload.mockReturnValueOnce(pending.promise)
  const view = render(<PluginModels {...props} subject={bundle('disabled', false)} />)
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { settings.set({ ...profile, view: { writable: true, hasDocument: true, namespaces: [] } }) })
  view.rerender(<PluginModels {...props} subject={bundle()} />)
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { settings.set(profile) })
  expect(screen.getByRole('alert').textContent).toContain(en.loadFailed)
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(reload).toHaveBeenCalledOnce()
  act(() => { source.set({ value: null, error: null, status: 'loading' }) })
  expect(screen.queryByRole('combobox')).toBeNull()
  act(() => { source.set({ value: catalog, error: null, status: 'ready' }) })
  const model = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Reports' })
  expect(model().disabled).toBe(true)
  await act(async () => { pending.resolve(null) })
  expect(model().disabled).toBe(false)
})

it('reports failed reads for known tasks without enabling stale choices', () => {
  const { source, settings, props } = page()
  source.set({ value: catalog, status: 'error', error: 'catalog offline' })
  const view = render(<PluginModels {...props} subject={bundle('unrelated')} />)
  expect(screen.queryByRole('alert')).toBeNull()
  view.rerender(<PluginModels {...props} subject={bundle()} />)
  expect(screen.getByRole('alert').textContent).toContain(en.loadFailed)
  expect(screen.queryByRole('combobox')).toBeNull()
  act(() => { source.set({ value: catalog, status: 'loading', error: null }) })
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Reports' }).disabled).toBe(true)
  act(() => {
    source.set({ value: catalog, status: 'ready', error: null })
    settings.set({ ...profile, error: 'settings offline' })
  })
  expect(screen.getByRole('alert').textContent).toContain(en.auxiliarySettingsFailed)
  expect(screen.queryByRole('combobox')).toBeNull()
  act(() => { settings.set({ status: 'idle', view: undefined, error: 'no profile' }) })
  view.rerender(<PluginModels {...props} view="page" taskId="session-title" />)
  expect(screen.getByRole('alert').textContent).toContain(en.auxiliarySettingsFailed)
  expect(screen.getByRole('button', { name: en.retry })).toBeTruthy()
  act(() => { settings.set(profile) })
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Titles' }).disabled).toBe(false)
})

it('keeps a way to retry when both first reads fail', async () => {
  const { source, settings, props, reload } = page()
  settings.set({ status: 'loading', view: undefined, error: null })
  render(<PluginModels {...props} subject={bundle()} />)
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { settings.set({ status: 'idle', view: undefined, error: 'no profile' }) })
  expect(screen.getByRole('alert').textContent).toContain(en.auxiliarySettingsFailed)
  reload.mockImplementationOnce(async () => {
    source.set({ status: 'ready', value: catalog, error: null })
    settings.set(profile)
    return null
  })
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  await screen.findByRole('combobox', { name: 'Reports' })
  expect(screen.queryByRole('alert')).toBeNull()
})
