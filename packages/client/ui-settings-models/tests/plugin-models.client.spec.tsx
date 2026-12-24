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
import { settingsSchema } from './settings-schema.client.ts'
import { PluginModels } from '../src/client/PluginModels.tsx'
import { en, type ModelsKey } from '../src/client/locales.ts'

afterEach(cleanup)

const catalog: ModelCatalog = {
  default: { provider: 'p', model: 'm' }, groups: [], failures: [], routableProviders: [],
  auxiliarySlots: [
    { id: 'timeline-report', settingsNs: 'auxiliary-model-timeline-report', rowId: 'timeline', label: 'Reports', defaultModel: 'auxiliary', defaultEffort: 'inherit', notice: 'history' },
    { id: 'session-title', settingsNs: 'auxiliary-model-session-title', label: 'Titles', defaultModel: 'auxiliary', defaultEffort: 'lowest', notice: 'sessionLog' },
  ],
}

const profile = {
  status: 'ready', error: null, view: {
    writable: true, hasDocument: true, namespaces: [
      'auxiliary-model', 'auxiliary-model-timeline-report', 'auxiliary-model-session-title', 'auxiliary-model-auto-review',
    ].map(ns => ({ ns, value: {}, revision: 0, schema: {}, applies: 'live', autoGenerate: false, secrets: [] })),
  },
} satisfies SettingsMirrorSnapshot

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
    schema: settingsSchema, slotLabel: String, pickerGroups: (groups: ModelCatalog['groups']) => groups, t: (key: ModelsKey) => en[key], save: vi.fn(), reload,
  }
  return { source, settings, props, reload }
}

it('hides task controls while their own settings rows are absent', () => {
  const { source, settings, props } = page()
  source.set({ value: catalog, status: 'ready', error: null })
  settings.set({ ...profile, view: { ...profile.view, namespaces: profile.view.namespaces.slice(0, 1) } })
  const view = render(<PluginModels {...props} subject={bundle()} />)
  expect(view.container.textContent).toBe('')
  view.rerender(<PluginModels {...props} view="page" taskId="session-title" />)
  expect(view.container.textContent).toBe('')
  act(() => { settings.set(profile) })
  expect(screen.getByRole('button', { name: en.sessionTitleModel }).getAttribute('aria-haspopup')).toBe('menu')
})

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
  expect(screen.queryByRole('button', { name: 'Reports' })).toBeNull()
  act(() => { source.set({ value: catalog, error: null, status: 'ready' }) })
  const model = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Reports' })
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
  expect(screen.queryByRole('button', { name: 'Reports' })).toBeNull()
  act(() => { source.set({ value: catalog, status: 'loading', error: null }) })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Reports' }).disabled).toBe(true)
  act(() => {
    source.set({ value: catalog, status: 'ready', error: null })
    settings.set({ ...profile, error: 'settings offline' })
  })
  expect(screen.getByRole('alert').textContent).toContain(en.auxiliarySettingsFailed)
  expect(screen.queryByRole('button', { name: 'Reports' })).toBeNull()
  act(() => { settings.set({ status: 'idle', view: undefined, error: 'no profile' }) })
  view.rerender(<PluginModels {...props} view="page" taskId="session-title" />)
  expect(screen.getByRole('alert').textContent).toContain(en.auxiliarySettingsFailed)
  expect(screen.getByRole('button', { name: en.retry })).toBeTruthy()
  act(() => { settings.set(profile) })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en.sessionTitleModel }).disabled).toBe(false)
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
  await screen.findByRole('button', { name: 'Reports' })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('explains read-only deployments on plugin pages and distinguishes temporary loading', () => {
  const { source, settings, props } = page()
  source.set({ value: catalog, status: 'loading', error: null })
  render(<PluginModels {...props} subject={bundle()} />)
  expect(screen.queryByText(en.readOnly)).toBeNull()
  act(() => {
    source.set({ value: catalog, status: 'ready', error: null })
    settings.set({ ...profile, view: { ...profile.view, writable: false } })
  })
  expect(screen.getByText(en.readOnly)).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Reports' }).disabled).toBe(true)
})

it('shows the active task’s data or permission notice on its plugin page', () => {
  const { source, props } = page()
  source.set({ value: { ...catalog, auxiliarySlots: [
    ...catalog.auxiliarySlots ?? [],
    { id: 'custom-approver', settingsNs: 'auxiliary-model-auto-review', rowId: 'review', label: 'Review',
      defaultModel: 'primary', defaultEffort: 'inherit', notice: 'fullAccess' },
  ] }, status: 'ready', error: null })
  const pageView = render(<PluginModels {...props} subject={bundle()} />)
  expect(screen.getByText(en.timelinePrivacy)).toBeTruthy()
  expect(screen.queryByText(en.reviewPermission)).toBeNull()
  pageView.rerender(<PluginModels {...props} subject={bundle('review')} />)
  expect(screen.getByText(en.reviewPermission)).toBeTruthy()
  expect(screen.queryByText(en.timelinePrivacy)).toBeNull()
  pageView.rerender(<PluginModels {...props} view="page" taskId="session-title" />)
  expect(screen.getByText(en.titlePrivacy)).toBeTruthy()
  expect(screen.queryByText(en.reviewPermission)).toBeNull()
})
