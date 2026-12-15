// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
import type { CatalogState } from '../src/client/catalog-source.ts'
import {
  ReviewSettings, findModel, modelMenuItems, routeFromMenu,
  type AutoReviewSettings, type AutoReviewSettingsWrite, type ReviewSettingsProps,
} from '../src/client/ReviewSettings.tsx'

const t = makeTranslate(en) as ReviewSettingsProps['t']

const CATALOG: ModelCatalog = {
  default: { provider: 'deepseek', model: 'chat' },
  routableProviders: ['deepseek', 'other'],
  groups: [
    {
      id: 'deepseek', name: 'DeepSeek', models: [
        { id: 'chat', name: 'DeepSeek Chat' },
        {
          id: 'reasoner', name: 'DeepSeek Reasoner',
          reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
        },
      ],
    },
    { id: 'other', name: 'Other', models: [{ id: 'o1', name: 'Other one' }] },
  ],
  failures: [],
}

const SETTINGS: AutoReviewSettings = { model: null, safeCalls: true }
const SAFE = 'Allow safe calls without review'

function ready(value: AutoReviewSettings, writable = true): ConfigFormSnapshot<AutoReviewSettings> {
  return { status: 'ready', value, base: undefined, user: undefined, revision: 1, writable }
}

function setup(options: {
  settings?: ConfigFormSnapshot<AutoReviewSettings>
  catalog?: CatalogState
  save?: (write: AutoReviewSettingsWrite) => Promise<boolean>
} = {}) {
  const settings = createSnapshotStore(options.settings ?? ready(SETTINGS))
  const catalog = createSnapshotStore<CatalogState>(options.catalog ?? { status: 'ready', value: CATALOG, error: null })
  const save = vi.fn(options.save ?? (async () => true))
  const retryCatalog = vi.fn()
  const props: ReviewSettingsProps = {
    useSettings: bindSnapshotSelector(settings),
    useCatalog: bindSnapshotSelector(catalog),
    save,
    retryCatalog,
    t,
  }
  const view = render(<ReviewSettings {...props} />)
  return { view, settings, catalog, save, retryCatalog }
}

afterEach(cleanup)

describe('settings helpers', () => {
  it('group the session model before each provider and save a picked model without an effort', () => {
    const names = modelMenuItems(CATALOG, t).map((item) => {
      if ('text' in item) return `# ${item.text}`
      return 'label' in item ? item.label : ''
    })
    expect(names).toEqual([
      '# Conversation', 'Same as conversation', '# DeepSeek', 'DeepSeek Chat', 'DeepSeek Reasoner', '# Other', 'Other one',
    ])
    expect(modelMenuItems(null, t)).toHaveLength(2)
    expect(routeFromMenu('session')).toBeNull()
    expect(routeFromMenu('["deepseek","reasoner"]')).toEqual({ provider: 'deepseek', model: 'reasoner' })
    expect(findModel(CATALOG, { provider: 'missing', model: 'chat' })).toBeUndefined()
    expect(findModel(null, { provider: 'deepseek', model: 'chat' })).toBeUndefined()
  })

})

describe('settings section', () => {
  it('saves a fixed model, its reasoning effort, and the session model again', async () => {
    const { view, settings, save } = setup()
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'DeepSeek Reasoner' }))
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'model', value: { provider: 'deepseek', model: 'reasoner' } }) })
    act(() => { settings.set(ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'reasoner', reasoningEffort: 'high' } })) })
    await waitFor(() => { expect(view.getByRole('button', { name: 'Review model' }).textContent).toBe('DeepSeek Reasoner') })
    fireEvent.click(view.getByRole('button', { name: 'Reasoning effort' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Low' }))
    await waitFor(() => { expect(save).toHaveBeenLastCalledWith({ field: 'model', value: { provider: 'deepseek', model: 'reasoner', reasoningEffort: 'low' } }) })
    fireEvent.click(view.getByRole('button', { name: 'Reasoning effort' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Model default' }))
    await waitFor(() => { expect(save).toHaveBeenLastCalledWith({ field: 'model', value: { provider: 'deepseek', model: 'reasoner' } }) })
    fireEvent.click(view.getByRole('button', { name: 'Reasoning effort' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'High' }))
    expect(save).toHaveBeenCalledTimes(3)
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Same as conversation' }))
    await waitFor(() => { expect(save).toHaveBeenLastCalledWith({ field: 'model', value: null }) })
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  })

  it('keeps the chosen reasoning effort when the current model is picked again', () => {
    const { view, save } = setup({ settings: ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'reasoner', reasoningEffort: 'high' } }) })
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'DeepSeek Reasoner' }))
    expect(save).not.toHaveBeenCalled()
  })

  it('shows the session model when the Host form omits a model that was never set', async () => {
    const { view, save } = setup({
      settings: ready({ safeCalls: true }),
    })
    expect(view.getByRole('button', { name: 'Review model' }).textContent).toBe('Same as conversation')
    // The Session's model brings its own effort, so no effort menu is offered.
    expect(view.queryByRole('button', { name: 'Reasoning effort' })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Same as conversation' }))
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Other one' }))
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'model', value: { provider: 'other', model: 'o1' } }) })
  })

  it('offers a reasoning effort only for a fixed model that lists efforts', () => {
    const { view, settings } = setup({ settings: ready({ ...SETTINGS, model: { provider: 'other', model: 'o1' } }) })
    expect(view.queryByRole('button', { name: 'Reasoning effort' })).toBeNull()
    act(() => { settings.set(ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'reasoner' } })) })
    expect(view.getByRole('button', { name: 'Reasoning effort' }).textContent).toBe('Model default')
    // A persisted effort absent from the catalog renders its stored id rather than "Model default".
    act(() => { settings.set(ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'reasoner', reasoningEffort: 'xhigh' } })) })
    expect(view.getByRole('button', { name: 'Reasoning effort' }).textContent).toBe('xhigh')
    act(() => { settings.set(ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'chat' } })) })
    expect(view.queryByRole('button', { name: 'Reasoning effort' })).toBeNull()
  })

  it('warns about a saved effort the model stopped offering and resets it to the model default', async () => {
    const stale = { provider: 'deepseek', model: 'reasoner', reasoningEffort: 'high' }
    const { view, catalog, save } = setup({ settings: ready({ ...SETTINGS, model: stale }) })
    expect(view.queryByText(/no longer offers the saved reasoning effort/u)).toBeNull()
    // A catalog refresh keeps the model listed but drops its reasoning options.
    const refreshed: ModelCatalog = {
      ...CATALOG,
      groups: CATALOG.groups.map(group => ({ ...group, models: group.models.map(({ id, name }) => ({ id, name })) })),
    }
    act(() => { catalog.set({ status: 'ready', value: refreshed, error: null }) })
    expect(view.getByText(/no longer offers the saved reasoning effort/u)).toBeTruthy()
    expect(view.getByRole('button', { name: 'Reasoning effort' }).textContent).toBe('high')
    fireEvent.click(view.getByRole('button', { name: 'Reasoning effort' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Model default' }))
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'model', value: { provider: 'deepseek', model: 'reasoner' } }) })
  })

  it('closes an open effort menu when its model stops listing efforts, and keeps it closed when they return', () => {
    const reasoner = ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'reasoner' } })
    const { view, settings } = setup({ settings: reasoner })
    fireEvent.click(view.getByRole('button', { name: 'Reasoning effort' }))
    expect(view.getByRole('button', { name: 'Reasoning effort' }).getAttribute('aria-expanded')).toBe('true')
    act(() => { settings.set(ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'chat' } })) })
    act(() => { settings.set(reasoner) })
    expect(view.getByRole('button', { name: 'Reasoning effort' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('warns about an unlisted fixed model and a failed save', async () => {
    const { view } = setup({
      settings: ready({ ...SETTINGS, model: { provider: 'gone', model: 'x' } }),
      save: async () => false,
    })
    expect(view.getByRole('button', { name: 'Review model' }).textContent).toBe('x')
    expect(view.getByText(/This model isn’t available right now/u)).toBeTruthy()
    expect(view.queryByRole('button', { name: 'Reasoning effort' })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Other one' }))
    await waitFor(() => { expect(view.getByText('The setting wasn’t saved')).toBeTruthy() })
    fireEvent.click(view.getByRole('switch', { name: SAFE }))
    await waitFor(() => { expect(view.getAllByText('The setting wasn’t saved')).toHaveLength(2) })
  })

  it('offers no output-token limit, which reviews fix', () => {
    const { view } = setup()
    expect(view.queryByRole('textbox')).toBeNull()
    expect(view.queryByText(/output tokens/iu)).toBeNull()
  })

  it('reports catalog loading, failure with retry, partial and empty catalogs', () => {
    const { view, catalog, retryCatalog } = setup({ catalog: { status: 'loading', value: null, error: null } })
    expect(view.getByText('Loading models…')).toBeTruthy()
    act(() => { catalog.set({ status: 'error', value: null, error: 'offline' }) })
    expect(view.getByText('Couldn’t load models: offline')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Retry' }))
    expect(retryCatalog).toHaveBeenCalledOnce()
    act(() => { catalog.set({ status: 'error', value: null, error: null }) })
    expect(view.getByText('Couldn’t load models:')).toBeTruthy()
    act(() => { catalog.set({ status: 'ready', value: { ...CATALOG, groups: [], failures: [{ id: 'a', name: 'Alpha', message: 'down' }] }, error: null }) })
    expect(view.getByText('Some providers couldn’t list their models: Alpha')).toBeTruthy()
    expect(view.getByText('No models are available')).toBeTruthy()
  })

  it('saves the safe-call switch', async () => {
    const { view, save } = setup()
    fireEvent.click(view.getByRole('switch', { name: SAFE }))
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'safeCalls', value: false }) })
  })

  it('shows the value being saved and locks the control until the Host answers', async () => {
    const answer = Promise.withResolvers<boolean>()
    const { view } = setup({ save: () => answer.promise })
    const toggle = view.getByRole('switch', { name: SAFE }) as HTMLButtonElement
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.disabled).toBe(true)
    await act(async () => { answer.resolve(true); await answer.promise })
    await waitFor(() => { expect(toggle.disabled).toBe(false) })
  })

  it('holds the other controls while one write is outstanding', async () => {
    const answer = Promise.withResolvers<boolean>()
    const { view } = setup({ save: () => answer.promise })
    const safe = view.getByRole('switch', { name: SAFE }) as HTMLButtonElement
    const model = view.getByRole('button', { name: 'Review model' }) as HTMLButtonElement
    fireEvent.click(safe)
    expect(model.disabled).toBe(true)
    await act(async () => { answer.resolve(true); await answer.promise })
    await waitFor(() => { expect(model.disabled).toBe(false) })
  })

  it('closes either menu from its trigger or Escape', () => {
    const { view } = setup({ settings: ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'reasoner' } }) })
    const model = view.getByRole('button', { name: 'Review model' })
    fireEvent.click(model)
    expect(model.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(model)
    expect(model.getAttribute('aria-expanded')).toBe('false')
    const effort = view.getByRole('button', { name: 'Reasoning effort' })
    expect(effort.textContent).toBe('Model default')
    fireEvent.click(effort)
    expect(effort.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(effort)
    expect(effort.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(effort)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(effort.getAttribute('aria-expanded')).toBe('false')
  })

  it('closes an open menu if settings become read-only', () => {
    const { view, settings } = setup({ settings: ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'reasoner' } }) })
    const model = view.getByRole('button', { name: 'Review model' })
    fireEvent.click(model)
    expect(model.getAttribute('aria-expanded')).toBe('true')
    act(() => { settings.set(ready({ ...SETTINGS, model: { provider: 'deepseek', model: 'reasoner' } }, false)) })
    expect(model.getAttribute('aria-expanded')).toBe('false')
    expect(view.queryByRole('menuitem')).toBeNull()
  })

  it('explains read-only, unavailable, and loading configurations', () => {
    const readOnly = setup({ settings: ready(SETTINGS, false) })
    expect(readOnly.view.getByText('Settings are read-only in this deployment')).toBeTruthy()
    expect(readOnly.view.getAllByRole('switch').map(toggle => (toggle as HTMLButtonElement).disabled)).toEqual([true])
    cleanup()
    const unavailable = setup({ settings: { ...ready(SETTINGS), status: 'unavailable', value: undefined } })
    expect(unavailable.view.getByText(/Auto mode settings aren’t available/u)).toBeTruthy()
    cleanup()
    const loading = setup({ settings: { ...ready(SETTINGS), status: 'loading', value: undefined } })
    expect(loading.view.container.textContent).toBe('')
  })
})
