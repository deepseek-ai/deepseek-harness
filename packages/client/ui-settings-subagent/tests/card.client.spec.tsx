// @vitest-environment jsdom
/** The Subagent page as the Plugins page renders it: both sections on one page with one save. */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SubagentCard, type SubagentCardProps } from '../src/client/SubagentCard.tsx'
import type { SubagentLimitsCardState } from '../src/client/subagent-limits-card-controller.ts'
import type { SettingsFieldState, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SubagentModelSelectionCardState } from '../src/client/subagent-model-selection-card-controller.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof en) => en[key]

const settled: SettingsFormShell = {
  available: true,
  writable: true,
  dirty: false,
  invalid: false,
  saving: false,
  failed: false,
}

function field(text: string, rest: Partial<SettingsFieldState> = {}): SettingsFieldState {
  return { text, overridden: false, invalid: false, ...rest }
}

/** The Plugins page asks a configuration entry for its one-liner or its form; every page renders as `page` unless a test says otherwise. */
type ConfigView = 'summary' | 'page'

function renderSubagent(
  limitState: Partial<SubagentLimitsCardState> = {},
  modelState: Partial<SubagentModelSelectionCardState> = {},
  view: ConfigView = 'page',
) {
  const limits = createSnapshotStore<SubagentLimitsCardState>({
    ...settled,
    maxDepth: field('3'),
    maxActiveSubagents: field('8'),
    ...limitState,
  })
  const models = createSnapshotStore<SubagentModelSelectionCardState>({
    ...settled,
    enabled: false,
    allowParentModel: true,
    candidates: [],
    defaultCandidates: [],
    defaultKey: undefined,
    catalogStatus: 'idle',
    catalogPartial: false,
    conflicted: false,
    ...modelState,
  })
  const actions = {
    editLimit: vi.fn(),
    resetLimit: vi.fn(),
    toggleEnabled: vi.fn(),
    toggleParentModel: vi.fn(),
    toggleModel: vi.fn(),
    setProviderModels: vi.fn(),
    retryCatalog: vi.fn(),
    selectDefault: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
  }
  const props = {
    ...actions,
    view,
    t,
    useSubagentLimitsCard: bindSnapshotSelector(limits),
    useSubagentModelSelectionCard: bindSnapshotSelector(models),
  } as SubagentCardProps
  render(<SubagentCard {...props} />)
  return { actions, limits, models }
}

function renderSubagentModelSelection(state: Partial<SubagentModelSelectionCardState> = {}, view: ConfigView = 'page') {
  return renderSubagent({ available: false }, state, view).actions
}

describe('Subagent model selection fields', () => {
  it('renders the default-off preference in its staged plugin card', () => {
    const actions = renderSubagentModelSelection()

    const control = screen.getByRole('switch', { name: en.subagentModelSelectionToggle })
    expect(control.getAttribute('aria-checked')).toBe('false')
    const picker = screen.getByLabelText(en.subagentDefaultModel)
    expect(control.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.click(control)

    expect(actions.toggleEnabled).toHaveBeenCalledOnce()
  })

  it('stages the default route from grouped candidates, including a saved unavailable route', () => {
    const { actions, models } = renderSubagent({ available: false }, {
      catalogStatus: 'ready',
      defaultKey: 'legacy\0old',
      defaultCandidates: [
        {
          key: 'alpha\0fast', provider: 'alpha', model: 'fast', providerName: 'Alpha API',
          modelName: 'Fast', available: true, selected: false,
        },
        {
          key: 'legacy\0old', provider: 'legacy', model: 'old', providerName: 'legacy',
          modelName: 'old', available: false, selected: true,
        },
      ],
    })

    const picker = screen.getByRole('button', { name: `${en.subagentDefaultModel} legacy/old` })
    fireEvent.click(picker)
    const menu = within(screen.getByRole('menu'))
    expect(menu.getByText('Alpha API')).toBeTruthy()
    expect(menu.getByText(en.subagentModelSelectionUnavailableGroup)).toBeTruthy()
    expect(menu.getByRole('menuitem', { name: 'Fast · Alpha API' })).toBeTruthy()
    fireEvent.click(menu.getByRole('menuitem', { name: 'legacy/old' }))
    expect(actions.selectDefault).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(picker)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fast · Alpha API' }))
    act(() => { models.set({ ...models.getSnapshot(), defaultKey: 'alpha\0fast' }) })
    expect(screen.getByRole('button', { name: `${en.subagentDefaultModel} Fast · Alpha API` })).toBe(picker)
    fireEvent.click(picker)
    fireEvent.click(screen.getByRole('menuitem', { name: en.subagentDefaultModelInherit }))
    expect(actions.selectDefault.mock.calls).toEqual([['alpha\0fast'], [undefined]])
  })

  it('closes the default model menu when write access changes', () => {
    const { models } = renderSubagent()
    const picker = screen.getByLabelText(en.subagentDefaultModel)
    fireEvent.click(picker)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(picker)
    act(() => { models.set({ ...models.getSnapshot(), writable: false }) })
    expect(screen.queryByRole('menu')).toBeNull()
    act(() => { models.set({ ...models.getSnapshot(), writable: true }) })
    expect(picker.getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps both group actions available regardless of selection and supports individual edits', () => {
    const { actions, models } = renderSubagent({}, {
      enabled: true,
      candidates: [
        {
          key: 'alpha\0fast',
          provider: 'alpha',
          model: 'fast',
          providerName: 'Alpha API',
          modelName: 'Fast',
          available: true,
          selected: true,
        },
        {
          key: 'alpha\0deep',
          provider: 'alpha',
          model: 'deep',
          providerName: 'Alpha API',
          modelName: 'Deep',
          available: true,
          selected: false,
        },
      ],
      catalogStatus: 'ready',
    })

    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
    const group = within(screen.getByRole('group', { name: 'Alpha API' }))
    const select = group.getByRole('button', { name: en.subagentModelSelectionSelectAll })
    const clear = group.getByRole('button', { name: en.subagentModelSelectionDeselectAll })
    fireEvent.click(select)
    fireEvent.click(clear)
    expect(actions.setProviderModels.mock.calls).toEqual([['alpha', true], ['alpha', false]])
    expect(actions.toggleModel).not.toHaveBeenCalled()
    expect(actions.save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: /Fast/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Deep/ }))
    expect(actions.toggleModel).toHaveBeenCalledWith('alpha\0fast')
    expect(actions.toggleModel).toHaveBeenCalledWith('alpha\0deep')

    const state = models.getSnapshot()
    for (const selected of [true, false]) {
      act(() => { models.set({ ...state, candidates: state.candidates.map(model => ({ ...model, selected })) }) })
      expect(select).toHaveProperty('disabled', false)
      expect(clear).toHaveProperty('disabled', false)
    }
    for (const locked of [{ writable: false }, { saving: true }]) {
      act(() => { models.set({ ...state, ...locked }) })
      expect(select).toHaveProperty('disabled', true)
      expect(clear).toHaveProperty('disabled', true)
    }
  })

  it('lists the parent first outside provider groups and disables only the default choice', () => {
    const fast = {
      key: 'alpha\0fast', provider: 'alpha', model: 'fast', providerName: 'Alpha', modelName: 'Fast', available: true, selected: false,
    }
    const { actions, models } = renderSubagent({}, {
      enabled: true, catalogStatus: 'ready', candidates: [fast], defaultCandidates: [fast],
    })
    const list = within(screen.getByRole('group', { name: en.subagentModelSelectionAllowed }))
    const parent = list.getByRole('checkbox', { name: en.subagentDefaultModelInherit })
    expect(list.getAllByRole('checkbox')[0]).toBe(parent)
    expect(parent).toHaveProperty('checked', true)
    expect(parent).toHaveProperty('disabled', true)
    const provider = within(list.getByRole('group', { name: 'Alpha' }))
    const model = provider.getByRole('checkbox')
    expect(model).toHaveProperty('disabled', false)
    expect(model).toHaveProperty('checked', false)
    act(() => { models.set({
      ...models.getSnapshot(), defaultKey: fast.key, allowParentModel: false, candidates: [{ ...fast, selected: true }],
    }) })
    expect(model).toHaveProperty('checked', true)
    expect(model).toHaveProperty('disabled', true)
    expect(parent).toHaveProperty('checked', false)
    expect(parent).toHaveProperty('disabled', false)
    fireEvent.click(parent)
    expect(actions.toggleParentModel).toHaveBeenCalledOnce()
    expect(actions.toggleModel).not.toHaveBeenCalled()
    act(() => { models.set({ ...models.getSnapshot(), saving: true }) })
    expect(parent).toHaveProperty('disabled', true)
  })

  it('qualifies only duplicate provider names in both the model list and the default picker', () => {
    const candidates = ['alpha', 'beta', 'local'].map(provider => ({
      provider, providerName: provider === 'local' ? 'Local' : 'API', model: 'fast', modelName: 'Fast',
      key: `${provider}\0fast`, available: true, selected: provider === 'alpha',
    }))
    const actions = renderSubagentModelSelection({
      enabled: true, catalogStatus: 'ready', allowParentModel: false, defaultKey: 'alpha\0fast',
      candidates, defaultCandidates: candidates,
    })
    for (const name of ['API (alpha)', 'API (beta)', 'Local']) {
      const group = within(screen.getByRole('group', { name }))
      expect(group.getByRole('button', { name })).toHaveProperty('textContent', name)
    }
    const beta = within(screen.getByRole('group', { name: 'API (beta)' }))
    fireEvent.click(beta.getByRole('button', { name: en.subagentModelSelectionSelectAll }))
    expect(actions.setProviderModels).toHaveBeenCalledWith('beta', true)
    fireEvent.click(screen.getByRole('button', { name: `${en.subagentDefaultModel} Fast · API (alpha)` }))
    const menu = within(screen.getByRole('menu'))
    expect(menu.getByRole('menuitem', { name: 'Fast · Local' })).toBeTruthy()
    fireEvent.click(menu.getByRole('menuitem', { name: 'Fast · API (beta)' }))
    expect(actions.selectDefault).toHaveBeenCalledWith('beta\0fast')
  })

  it('folds each provider independently and keeps its bulk actions in the heading', () => {
    const { actions } = renderSubagent({}, {
      enabled: true, catalogStatus: 'ready',
      candidates: [
        { key: 'one', provider: 'one', providerName: 'First', model: 'model-a', modelName: 'Alpha', selected: true, available: true },
        { key: 'two', provider: 'two', providerName: 'Second', model: 'model-b', modelName: 'model-b', selected: false, available: true },
      ],
    })
    const picker = screen.getByLabelText(en.subagentDefaultModel)
    expect(screen.getByRole('switch').compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
    const first = within(screen.getByRole('group', { name: 'First' }))
    const fold = first.getByRole('button', { name: 'First' })
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(first.getByRole('checkbox', { name: 'model-a Alpha' })).toHaveProperty('checked', true)
    fireEvent.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(first.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'model-b' })).toBeTruthy()
    expect(actions.setProviderModels).not.toHaveBeenCalled()
    fireEvent.click(first.getByRole('button', { name: en.subagentModelSelectionDeselectAll }))
    expect(actions.setProviderModels).toHaveBeenCalledWith('one', false)
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(fold)
    expect(first.getByRole('checkbox')).toBeTruthy()
    expect(actions.toggleModel).not.toHaveBeenCalled()
  })

  it('keeps a fast catalog recovery in the open picker for the minimum spinner duration', () => {
    vi.useFakeTimers()
    try {
      const { actions, models } = renderSubagent({}, { catalogStatus: 'error' })
      expect(screen.queryByText(en.subagentModelSelectionLoadFailed)).toBeNull()
      fireEvent.click(screen.getByLabelText(en.subagentDefaultModel))
      fireEvent.click(screen.getByText(en.subagentModelSelectionRetry))
      expect(actions.retryCatalog).toHaveBeenCalledOnce()
      expect(actions.selectDefault).not.toHaveBeenCalled()
      act(() => { models.set({ ...models.getSnapshot(), catalogStatus: 'loading' }) })
      expect(screen.getAllByRole('status')).toHaveLength(1)
      const loading = screen.getByRole('status', { name: en.subagentModelSelectionLoading })
      expect(within(loading).getByText(en.subagentModelSelectionLoadFailed)).toBeTruthy()
      expect(loading.querySelector('[data-state="ongoing"]')).not.toBeNull()
      act(() => { models.set({ ...models.getSnapshot(), catalogStatus: 'ready' }) })
      act(() => { vi.advanceTimersByTime(799) })
      expect(screen.getByRole('status', { name: en.subagentModelSelectionLoading })).toBeTruthy()
      act(() => { vi.advanceTimersByTime(1) })
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.getByRole('menuitem', { name: en.subagentDefaultModelInherit })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the parent option during directory loading, failures, unavailable routes and an empty catalog', () => {
    renderSubagentModelSelection({ enabled: true, catalogStatus: 'loading' })
    expect(screen.getByText(en.subagentModelSelectionLoading)).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: en.subagentDefaultModelInherit })).toHaveProperty('checked', true)

    cleanup()
    const errorActions = renderSubagentModelSelection({ enabled: true, catalogStatus: 'error' })
    fireEvent.click(screen.getByLabelText(en.subagentDefaultModel))
    expect(screen.getByText(en.subagentModelSelectionLoadFailed)).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: en.subagentDefaultModelInherit })).toHaveProperty('checked', true)
    fireEvent.click(within(screen.getByRole('menu')).getByText(en.subagentModelSelectionRetry))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByText(en.subagentModelSelectionLoadFailed)).toBeNull()
    expect(errorActions.retryCatalog).toHaveBeenCalledOnce()

    cleanup()
    renderSubagentModelSelection({
      enabled: true,
      catalogStatus: 'ready',
      catalogPartial: true,
      candidates: [{
        key: 'legacy\0old',
        provider: 'legacy',
        model: 'old',
        providerName: 'legacy',
        modelName: 'old',
        available: false,
        selected: true,
      }],
    })
    expect(screen.getByText(en.subagentModelSelectionPartial)).toBeTruthy()
    expect(screen.getByText(en.subagentModelSelectionUnavailable)).toBeTruthy()
    expect(screen.getByText(en.subagentModelSelectionUnavailableGroup)).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /legacy\/old/ })).toBeTruthy()
    expect(screen.queryByText(en.subagentModelSelectionSelectAll)).toBeNull()
    expect(screen.queryByText(en.subagentModelSelectionDeselectAll)).toBeNull()

    cleanup()
    renderSubagentModelSelection({ enabled: true, catalogStatus: 'ready' })
    expect(screen.getByText(en.subagentModelSelectionRequired)).toBeTruthy()
    expect(screen.getByText(en.subagentModelSelectionEmpty)).toBeTruthy()
  })

  it('shows a partial catalog notice for the default model when agent selection is off', () => {
    renderSubagentModelSelection({ enabled: false, catalogStatus: 'ready', catalogPartial: true })
    expect(screen.getByText(en.subagentModelSelectionPartial)).toBeTruthy()
  })

  it('distinguishes a stale draft from a rejected save', () => {
    renderSubagentModelSelection({ dirty: true, conflicted: true })

    expect(screen.getByText(en.subagentModelSelectionConflict)).toBeTruthy()
    expect(screen.queryByText(en.saveFailed)).toBeNull()
  })

  it('renders its one-liner in the summary view, says so when unavailable, and disables writes when read-only', () => {
    renderSubagentModelSelection({}, 'summary')
    expect(document.body.textContent).toBe(en.subagentDescription)

    cleanup()
    renderSubagentModelSelection({ available: false })
    expect(screen.getByRole('status').textContent).toBe(en.unavailable)

    cleanup()
    const actions = renderSubagentModelSelection({ writable: false })
    const control = screen.getByRole('switch') as HTMLButtonElement
    expect(control.disabled).toBe(true)
    expect(screen.getByLabelText(en.subagentDefaultModel)).toHaveProperty('disabled', true)
    fireEvent.click(control)
    expect(actions.toggleEnabled).not.toHaveBeenCalled()
  })
})

describe('SubagentCard', () => {
  it('discards both drafts when leaving the page', () => {
    const { actions } = renderSubagent({ dirty: true }, { dirty: true })
    cleanup()
    expect(actions.discard).toHaveBeenCalledOnce()
  })

  it('renders limits without model selection when only limits are served', () => {
    renderSubagent({}, { available: false })
    expect(screen.getByLabelText(en.subagentMaxDepth)).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('shows both sections on one page with one save footer', () => {
    renderSubagent({ dirty: true })

    expect(screen.getByRole('heading', { name: en.subagentLimitsTitle })).toBeTruthy()
    expect(screen.getByRole('heading', { name: en.subagentModelSelectionTitle })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: en.save })).toHaveLength(1)
  })

  it('reveals field rules on demand without changing staged values', () => {
    renderSubagent({ dirty: true, maxDepth: field('2') })
    const depthHelp = screen.getByRole('button', { name: en.subagentDepthHelpLabel })
    const capacityHelp = screen.getByRole('button', { name: en.subagentCapacityHelpLabel })
    expect(depthHelp.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(en.subagentDepthHelp)).toBeNull()
    expect(screen.queryByText(en.subagentCapacityHelp)).toBeNull()

    fireEvent.click(depthHelp)
    expect(depthHelp.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('region', { name: en.subagentDepthHelpLabel })).toBeTruthy()
    expect(screen.getByText(en.subagentDepthHelp)).toBeTruthy()
    expect(screen.getByRole('table', { name: en.subagentDepthHelpLabel })).toBeTruthy()
    expect(screen.getByRole('row', { name: `0 ${en.subagentDepthZero}` })).toBeTruthy()
    expect(screen.getByRole('row', { name: `1 ${en.subagentDepthOne}` })).toBeTruthy()
    expect(screen.getByText(en.subagentDepthOverride)).toBeTruthy()
    fireEvent.click(capacityHelp)
    expect(screen.getByText(en.subagentCapacityHelp)).toBeTruthy()
    fireEvent.click(depthHelp)
    expect(screen.queryByText(en.subagentDepthHelp)).toBeNull()
    expect(screen.getByLabelText(en.subagentMaxDepth)).toHaveProperty('value', '2')
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', false)
  })

  it('keeps validation visible when the rules are collapsed and links it to the input', () => {
    renderSubagent({ dirty: true, invalid: true, maxDepth: field('1.5', { invalid: true }) })
    const depth = screen.getByLabelText(en.subagentMaxDepth)
    const messageId = depth.getAttribute('aria-describedby')!
    expect(document.getElementById(messageId)?.textContent).toBe(en.subagentDepthInvalid)
    expect(screen.queryByRole('region', { name: en.subagentDepthHelpLabel })).toBeNull()
  })

  it('edits and resets limits through the shared card', () => {
    const { actions, limits } = renderSubagent({
      dirty: true,
      maxDepth: field('3', { overridden: true }),
      maxActiveSubagents: field('8', { overridden: true }),
    })
    fireEvent.change(screen.getByLabelText(en.subagentMaxDepth), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText(en.subagentMaxActive), { target: { value: '12' } })
    expect(actions.editLimit.mock.calls).toEqual([['maxDepth', '2'], ['maxActiveSubagents', '12']])
    for (const button of screen.getAllByRole('button', { name: en.reset })) fireEvent.click(button)
    expect(actions.resetLimit.mock.calls).toEqual([['maxDepth'], ['maxActiveSubagents']])
    act(() => { limits.set({ ...limits.getSnapshot(), writable: false }) })
    expect(screen.getByLabelText(en.subagentMaxActive)).toHaveProperty('disabled', true)
  })

  it('blocks saving both sections when a model selection is invalid or conflicted', () => {
    const { models } = renderSubagent({ dirty: true }, { dirty: true, invalid: true })
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
    act(() => { models.set({ ...models.getSnapshot(), invalid: false, conflicted: true }) })
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
  })

  it('locks both sections while either is saving and stays open after both settle', () => {
    const { limits, models } = renderSubagent({ dirty: true }, { dirty: true })
    act(() => {
      limits.set({ ...limits.getSnapshot(), saving: true })
      models.set({ ...models.getSnapshot(), saving: true })
    })
    expect(screen.getByLabelText(en.subagentMaxDepth)).toHaveProperty('disabled', true)
    expect(screen.getByRole('switch')).toHaveProperty('disabled', true)
    expect(screen.getByLabelText(en.subagentDefaultModel)).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: en.saving })).toHaveProperty('disabled', true)
    act(() => { limits.set({ ...limits.getSnapshot(), saving: false, dirty: false }) })
    expect(screen.getByRole('switch')).toHaveProperty('disabled', true)
    act(() => { models.set({ ...models.getSnapshot(), saving: false, dirty: false }) })
    expect(screen.getByRole('switch')).toHaveProperty('disabled', false)
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
  })

  it('keeps a rejected section open after the other section saves', () => {
    const { limits, models } = renderSubagent({ dirty: true }, { dirty: true })
    act(() => {
      limits.set({ ...limits.getSnapshot(), saving: true })
      models.set({ ...models.getSnapshot(), saving: true })
    })
    act(() => {
      limits.set({ ...limits.getSnapshot(), saving: false, dirty: false })
      models.set({ ...models.getSnapshot(), saving: false, failed: true })
    })
    expect(screen.getByRole('switch')).toBeTruthy()
    expect(screen.getByText(en.saveFailed)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', false)
  })

  it('renders model-only deployments without limit controls', () => {
    renderSubagent({ available: false })
    expect(screen.getByRole('switch')).toBeTruthy()
    expect(screen.queryByLabelText(en.subagentMaxDepth)).toBeNull()
  })
})
