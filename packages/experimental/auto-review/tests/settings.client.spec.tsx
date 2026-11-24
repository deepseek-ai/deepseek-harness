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
  ReviewSettings, findModel, modelMenuItems, parseTokens, routeFromMenu,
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
const SETTINGS: AutoReviewSettings = { model: null, maxOutputTokens: 16384, safeCalls: true, omitToolResults: false, ...RULES_OFF }
const SAFE = 'Allow safe calls without review'
const NO_RESULTS = 'Review without tool results'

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
      '# Session', 'Current session model', '# DeepSeek', 'DeepSeek Chat', 'DeepSeek Reasoner', '# Other', 'Other one',
    ])
    expect(modelMenuItems(null, t)).toHaveLength(2)
    expect(routeFromMenu('session')).toBeNull()
    expect(routeFromMenu('["deepseek","reasoner"]')).toEqual({ provider: 'deepseek', model: 'reasoner' })
    expect(findModel(CATALOG, { provider: 'missing', model: 'chat' })).toBeUndefined()
    expect(findModel(null, { provider: 'deepseek', model: 'chat' })).toBeUndefined()
  })

  it('accept only positive whole token counts', () => {
    expect(parseTokens(' 8192 ')).toBe(8192)
    expect(parseTokens('0')).toBeUndefined()
    expect(parseTokens('1.5')).toBeUndefined()
    expect(parseTokens('-3')).toBeUndefined()
    expect(parseTokens('99999999999999999999')).toBeUndefined()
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
    fireEvent.click(view.getByRole('menuitem', { name: 'Current session model' }))
    await waitFor(() => { expect(save).toHaveBeenLastCalledWith({ field: 'model', value: null }) })
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  })

  it('shows the session model when the Host form omits a model that was never set', async () => {
    const { view, save } = setup({ settings: ready({ maxOutputTokens: 16384, safeCalls: true, omitToolResults: false, ...RULES_OFF }) })
    expect(view.getByRole('button', { name: 'Review model' }).textContent).toBe('Current session model')
    // Following the Session's model keeps the effort menu visible but disabled, with a hint.
    const effort = view.getByRole('button', { name: 'Reasoning effort' }) as HTMLButtonElement
    expect([effort.disabled, effort.textContent]).toEqual([true, 'Model default'])
    expect(view.getByText('Choose a fixed review model to set its reasoning effort.')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Review model' }))
    fireEvent.click(view.getByRole('menuitem', { name: 'Current session model' }))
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
    const input = view.getByLabelText('Max output tokens') as HTMLInputElement
    fireEvent.change(input, { target: { value: '100' } })
    fireEvent.blur(input)
    await waitFor(() => { expect(view.getAllByText('The setting wasn’t saved')).toHaveLength(3) })
    fireEvent.click(view.getByRole('switch', { name: 'Rate risk by what could go wrong' }))
    await waitFor(() => { expect(view.getAllByText('The setting wasn’t saved')).toHaveLength(4) })
    fireEvent.change(input, { target: { value: ' 16384' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('16384')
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

  it('saves max output tokens on Enter or blur, rejects invalid text, and restores on Escape', async () => {
    const { view, save } = setup()
    const input = view.getByLabelText('Max output tokens') as HTMLInputElement
    expect(input.value).toBe('16384')
    fireEvent.blur(input)
    fireEvent.change(input, { target: { value: 'abc' } })
    expect(view.getByText('Enter a whole number greater than 0')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(save).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('16384')
    fireEvent.change(input, { target: { value: ' 16384' } })
    fireEvent.blur(input)
    expect(save).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '4096' } })
    fireEvent.keyDown(input, { key: 'Tab' })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'maxOutputTokens', value: 4096 }) })
  })

  it('saves the safe-call switch', async () => {
    const { view, save } = setup()
    fireEvent.click(view.getByRole('switch', { name: SAFE }))
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'safeCalls', value: false }) })
  })

  it('offers reviews without tool results as a row of its own, off, with what it saves and costs, and saves the switch', async () => {
    const { view, save } = setup()
    const toggle = view.getByRole('switch', { name: NO_RESULTS })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(view.getByRole('group', { name: 'Stricter rules' }).contains(toggle)).toBe(false)
    expect(view.getByText(/^Leave the output of earlier tool calls out of each review\./u).textContent)
      .toMatch(/Reviews read about half as much and cost less, but .* its judgement is slightly less accurate\.$/u)
    fireEvent.click(toggle)
    await waitFor(() => { expect(save).toHaveBeenCalledWith({ field: 'omitToolResults', value: true }) })
  })

  it('lists the stricter rules off in one group under what Auto always rejects, and saves each switch', async () => {
    const { view, save } = setup()
    // The rules are introduced as opt-in: what is always rejected, then who the stricter rules are for and what they cost.
    expect(view.getByText(/^Auto authorization weighs each call's risk against what you asked for/u).textContent)
      .toMatch(/These rules tighten the limits\.$/u)
    const rules = [
      ['Rate risk by what could go wrong', 'denyPotentialHarm'],
      ['Reject calls against your instructions', 'denyForbidden'],
      ['Reject calls outside what you asked for', 'denyUnrequested'],
      ['Reject calls that may read sensitive information', 'denySecretReads'],
    ] as const
    expect(view.getAllByRole('switch').map(toggle => [toggle.getAttribute('aria-label'), toggle.getAttribute('aria-checked')])).toEqual([
      [SAFE, 'true'], [NO_RESULTS, 'false'], ...rules.map(([name]) => [name, 'false']),
    ])
    const group = view.getByRole('group', { name: 'Stricter rules' })
    expect([...group.querySelectorAll('[role="switch"]')].map(toggle => toggle.getAttribute('aria-label'))).toEqual(rules.map(([name]) => name))
    for (const [name, field] of rules) {
      fireEvent.click(view.getByRole('switch', { name }))
      await waitFor(() => { expect(save).toHaveBeenLastCalledWith({ field, value: true }) })
    }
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
    const input = view.getByLabelText('Max output tokens') as HTMLInputElement
    fireEvent.change(input, { target: { value: '2048' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('2048')
    expect(input.disabled).toBe(true)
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
    expect(readOnly.view.getAllByRole('switch').map(toggle => (toggle as HTMLButtonElement).disabled)).toEqual([true, true, true, true, true, true])
    cleanup()
    const unavailable = setup({ settings: { ...ready(SETTINGS), status: 'unavailable', value: undefined } })
    expect(unavailable.view.getByText(/Auto mode settings aren’t available/u)).toBeTruthy()
    cleanup()
    const loading = setup({ settings: { ...ready(SETTINGS), status: 'loading', value: undefined } })
    expect(loading.view.container.textContent).toBe('')
  })
})
