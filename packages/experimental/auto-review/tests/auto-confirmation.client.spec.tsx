// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AuxiliaryTaskPreference } from '@deepseek-ai/dsh-auxiliary-model/types'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { en } from '../src/client/locales.ts'
import { AutoConfirmation, type AutoConfirmationProps, type SharedModelPreference } from '../src/client/AutoConfirmation.tsx'

const t = makeTranslate(en) as AutoConfirmationProps['t']
const COST = 'Using the same model as the conversation adds 30–40% in token costs'
const FLASH = { provider: 'p', model: 'flash' }
const CATALOG: ModelCatalog = {
  default: { provider: 'p', model: 'm' },
  routableProviders: [],
  groups: [{ id: 'p', name: 'P', models: [{ id: 'flash', name: 'Flash' }] }],
  failures: [],
}

afterEach(cleanup)

/** A ready settings snapshot; `model` absent follows the Session's model. */
function ready(model?: AuxiliaryTaskPreference['model']): ConfigFormSnapshot<AuxiliaryTaskPreference> {
  return { status: 'ready', value: { model }, base: undefined, user: undefined, revision: 1, writable: true }
}

function sharedModel(model: SharedModelPreference['model']): ConfigFormSnapshot<SharedModelPreference> {
  return { status: 'ready', value: { model }, base: undefined, user: undefined, revision: 1, writable: true }
}

function mount(input: {
  settings?: ConfigFormSnapshot<AuxiliaryTaskPreference>
  navigable?: boolean
  target?: AutoConfirmationProps['target']
} = {}) {
  const settings = createSnapshotStore<ConfigFormSnapshot<AuxiliaryTaskPreference>>(input.settings ?? ready())
  const shared = createSnapshotStore(sharedModel(FLASH))
  const catalogStore = createSnapshotStore<ModelCatalogState>({ status: 'idle', value: null, error: null })
  const catalogSubscribe = vi.fn((listener: () => void) => catalogStore.subscribe(listener))
  const catalog = { getSnapshot: () => catalogStore.getSnapshot(), subscribe: catalogSubscribe }
  const settingsNavigation = createSnapshotStore(input.navigable ?? true)
  const steps: string[] = []
  const view = render(
    <AutoConfirmation
      dismiss={() => { steps.push('dismiss') }}
      target={input.target ?? 'session'}
      openSettings={() => { steps.push('open') }}
      useSettings={bindSnapshotSelector(settings)}
      useShared={bindSnapshotSelector(shared)}
      useCatalog={bindSnapshotSelector(catalog)}
      useSettingsNavigation={bindSnapshotSelector(settingsNavigation)}
      t={t}
    />,
  )
  return { view, settings, shared, catalogStore, catalogSubscribe, settingsNavigation, steps }
}

describe('Auto confirmation content', () => {
  it('names the Session model when none is fixed, without loading the catalog', () => {
    const { view, catalogSubscribe } = mount()
    expect(view.container.textContent).toBe(`Review model:Same as conversationOpen settings${COST}`)
    expect(catalogSubscribe).not.toHaveBeenCalled()
  })

  it('names a fixed review model from the catalog, and by its id until the catalog lists it', () => {
    const { view, settings, catalogStore, catalogSubscribe } = mount({ settings: ready(FLASH) })
    expect(view.container.textContent).toBe(`Review model:flashOpen settings${COST}`)
    expect(catalogSubscribe).toHaveBeenCalled()
    act(() => { catalogStore.set({ status: 'ready', value: CATALOG, error: null }) })
    expect(view.container.textContent).toBe(`Review model:FlashOpen settings${COST}`)
    act(() => { settings.set(ready()) })
    expect(view.container.textContent).toBe(`Review model:Same as conversationOpen settings${COST}`)
  })

  it('follows the shared model only when explicitly selected, including automatic fallback to the conversation', () => {
    const { view, settings, shared, catalogStore } = mount({ settings: ready('auxiliary') })
    expect(view.getByText('flash')).toBeTruthy()
    act(() => { shared.set({ ...sharedModel(FLASH), status: 'loading', value: undefined }) })
    expect(view.getByText('Default auxiliary model')).toBeTruthy()
    act(() => { shared.set(sharedModel('automatic')) })
    expect(view.getByText('Default auxiliary model')).toBeTruthy()
    act(() => { catalogStore.set({ status: 'ready', value: { ...CATALOG, auxiliaryAutomatic: FLASH }, error: null }) })
    expect(view.getByText('Flash')).toBeTruthy()
    act(() => { catalogStore.set({ status: 'ready', value: { ...CATALOG, auxiliaryAutomatic: 'primary' }, error: null }) })
    expect(view.getByText('Same as conversation')).toBeTruthy()
    act(() => {
      settings.set(ready('primary'))
      shared.set(sharedModel(FLASH))
    })
    expect(view.getByText('Same as conversation')).toBeTruthy()
  })

  it('shows only the cost note while the settings are unknown', () => {
    const { view, settings } = mount({ settings: { ...ready(), status: 'loading', value: undefined } })
    expect(view.container.textContent).toBe(COST)
    expect(view.queryByRole('button')).toBeNull()
    act(() => { settings.set(ready()) })
    expect(view.getByRole('button', { name: 'Open settings' })).toBeTruthy()
  })

  it('closes the dialog before opening the settings', () => {
    const { view, steps } = mount({ settings: ready(FLASH) })
    fireEvent.click(view.getByRole('button', { name: 'Open settings' }))
    expect(steps).toEqual(['dismiss', 'open'])
  })

  it('offers no settings action while the Plugins page is unreachable', () => {
    const { view, settingsNavigation } = mount({ navigable: false })
    expect(view.container.textContent).toBe(`Review model:Same as conversation${COST}`)
    expect(view.queryByRole('button')).toBeNull()
    act(() => { settingsNavigation.set(true) })
    expect(view.getByRole('button', { name: 'Open settings' })).toBeTruthy()
  })

  it('offers no settings action for a default chosen inside the settings dialog', () => {
    const { view } = mount({ target: 'default' })
    expect(view.container.textContent).toBe(`Review model:Same as conversation${COST}`)
    expect(view.queryByRole('button')).toBeNull()
  })
})
