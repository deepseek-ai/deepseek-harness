// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-remotes/client'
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

const RULES_OFF = { denyPotentialHarm: false, denyForbidden: false, denyUnrequested: false, denySecretReads: false }
const SETTINGS: AutoReviewSettings = {
  model: null, safeCalls: true, omitToolResults: false, ...RULES_OFF, skipConfirmation: false,
}
const SAFE = 'Allow safe calls without review'
const NO_RESULTS = 'Review without tool results'
const SKIP_CONFIRMATION = 'Don’t remind before switching to Auto'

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
    expect(modelMenuItems(CATALOG, t).map(item => 'text' in item ? `# ${item.text}` : 'label' in item ? item.label : '')).toEqual([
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

  it('shows the session model when the Host form omits a model that was never set', async () => {
    const { view, save } = setup({
      settings: ready({ safeCalls: true, omitToolResults: false, ...RULES_OFF, skipConfirmation: false }),
    })
    expect(view.getByRole('button', { name: 'Review model' }).textContent).toBe('Same as conversation')
    // Following the Session's model keeps the effort menu visible but disabled, with a hint.
    const effort = view.getByRole('button', { name: 'Reasoning effort' }) as HTMLButtonElement
    expect([effort.disabled, effort.textContent]).toEqual([true, 'Model default'])
    expect(view.getByText('Choose a fixed review model to set its reasoning effort.')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Same as conversation' }))
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Other one' }))
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'model', value: { provider: 'other', model: 'o1' } }) })
  })

  it('warns about an unlisted fixed model and a failed save', async () => {
    const { view } = setup({
      settings: ready({ ...SETTINGS, model: { provider: 'gone', model: 'x' } }),
      save: async () => false,
    })
    expect(view.getByRole('button', { name: 'Review model' }).textContent).toBe('x')
    expect(view.getByText(/This model isn’t available right now/u)).toBeTruthy()
    expect((view.getByRole('button', { name: 'Reasoning effort' }) as HTMLButtonElement).disabled).toBe(true)
    expect(view.queryByText('Choose a fixed review model to set its reasoning effort.')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Other one' }))
    await waitFor(() => { expect(view.getByText('The setting wasn’t saved')).toBeTruthy() })
    fireEvent.click(view.getByRole('switch', { name: SAFE }))
    await waitFor(() => { expect(view.getAllByText('The setting wasn’t saved')).toHaveLength(2) })
    fireEvent.click(view.getByRole('button', { name: /^Stricter rules/u }))
    fireEvent.click(view.getByRole('switch', { name: 'Rate risk by what could go wrong' }))
    await waitFor(() => { expect(view.getAllByText('The setting wasn’t saved')).toHaveLength(3) })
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

  it('offers reviews without tool results as an unstable row of its own, off, with what it saves and costs, and saves the switch', async () => {
    const { view, save } = setup()
    const toggle = view.getByRole('switch', { name: NO_RESULTS })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(view.getByText(NO_RESULTS, { selector: 'span' }).nextElementSibling?.textContent).toBe('Unstable')
    // The rules stay folded, so no other switch joins this row.
    expect(view.queryByRole('group', { name: 'Stricter rules' })).toBeNull()
    expect(view.getByText(/^Leave the output of earlier tool calls out of each review\./u).textContent)
      .toMatch(/Reviews read about half as much and cost less, but .* its judgement is slightly less accurate\.$/u)
    fireEvent.click(toggle)
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'omitToolResults', value: true }) })
  })

  it('offers skipping the Auto confirmation as a row of its own, off, and saves the switch', async () => {
    const { view, save } = setup()
    const toggle = view.getByRole('switch', { name: SKIP_CONFIRMATION })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    // The rules stay folded, so no other switch joins this row.
    expect(view.queryByRole('group', { name: 'Stricter rules' })).toBeNull()
    expect(view.getByText('Switch a session to Auto without the confirmation dialog.')).toBeDefined()
    fireEvent.click(toggle)
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'skipConfirmation', value: true }) })
  })

  it('folds the unstable stricter rules by default, then lists them off in one group and saves each switch', async () => {
    const { view, save } = setup()
    // The rules promise nothing: an Unstable tag and a description that says they may not work.
    const disclosure = view.getByRole('button', { name: /^Stricter rules/u })
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure.textContent).toContain('Unstable')
    expect(view.getByText(/^By default, Auto mode blocks risky actions you didn’t authorize\./u).textContent)
      .toMatch(/aren’t guaranteed to work\.$/u)
    expect(view.queryByRole('switch', { name: 'Rate risk by what could go wrong' })).toBeNull()
    fireEvent.click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    const rules = [
      ['Rate risk by what could go wrong', 'denyPotentialHarm'],
      ['Reject calls against your instructions', 'denyForbidden'],
      ['Reject calls outside what you asked for', 'denyUnrequested'],
      ['Reject calls that may read sensitive information', 'denySecretReads'],
    ] as const
    expect(view.getAllByRole('switch').map(toggle => [toggle.getAttribute('aria-label'), toggle.getAttribute('aria-checked')])).toEqual([
      [SAFE, 'true'], [SKIP_CONFIRMATION, 'false'], [NO_RESULTS, 'false'], ...rules.map(([name]) => [name, 'false']),
    ])
    const group = view.getByRole('group', { name: 'Stricter rules' })
    expect([...group.querySelectorAll('[role="switch"]')].map(toggle => toggle.getAttribute('aria-label'))).toEqual(rules.map(([name]) => name))
    for (const [name, field] of rules) {
      fireEvent.click(view.getByRole('switch', { name }))
      await waitFor(() => { expect(save).toHaveBeenLastCalledWith({ field, value: true }) })
    }
    fireEvent.click(disclosure)
    expect(view.queryByRole('group', { name: 'Stricter rules' })).toBeNull()
  })

  it('counts the rules that are on while folded', () => {
    const { view, settings } = setup({ settings: ready({ ...SETTINGS, denyForbidden: true, denyUnrequested: true }) })
    const disclosure = view.getByRole('button', { name: /^Stricter rules/u })
    expect(disclosure.textContent).toContain('2 on')
    fireEvent.click(disclosure)
    expect(disclosure.textContent).not.toContain('2 on')
    fireEvent.click(disclosure)
    act(() => { settings.set(ready(SETTINGS)) })
    expect(disclosure.textContent).not.toContain('on')
  })

  it('holds the safe-call switch off while calls that may read sensitive information are rejected', () => {
    const { view, settings, save } = setup({ settings: ready({ ...SETTINGS, denySecretReads: true }) })
    const safe = view.getByRole('switch', { name: SAFE }) as HTMLButtonElement
    expect([safe.getAttribute('aria-checked'), safe.disabled]).toEqual(['false', true])
    expect(view.getByText('Off while calls that may read sensitive information are rejected.')).toBeTruthy()
    fireEvent.click(safe)
    expect(save).not.toHaveBeenCalled()
    // The stored choice returns with the rule off.
    act(() => { settings.set(ready(SETTINGS)) })
    expect([safe.getAttribute('aria-checked'), safe.disabled]).toEqual(['true', false])
    expect(view.queryByText('Off while calls that may read sensitive information are rejected.')).toBeNull()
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

  it('explains read-only, unavailable, and loading configurations', () => {
    const readOnly = setup({ settings: ready(SETTINGS, false) })
    expect(readOnly.view.getByText('Settings are read-only in this deployment')).toBeTruthy()
    fireEvent.click(readOnly.view.getByRole('button', { name: /^Stricter rules/u }))
    expect(readOnly.view.getAllByRole('switch').map(toggle => (toggle as HTMLButtonElement).disabled)).toEqual([true, true, true, true, true, true, true])
    cleanup()
    const unavailable = setup({ settings: { ...ready(SETTINGS), status: 'unavailable', value: undefined } })
    expect(unavailable.view.getByText(/Auto mode settings aren’t available/u)).toBeTruthy()
    cleanup()
    const loading = setup({ settings: { ...ready(SETTINGS), status: 'loading', value: undefined } })
    expect(loading.view.container.textContent).toBe('')
  })
})
