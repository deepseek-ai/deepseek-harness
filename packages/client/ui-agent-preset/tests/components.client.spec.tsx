// @vitest-environment jsdom
/**
 * The conversation-adjacent surfaces: the new-session chip naming the next
 * session's preset, the composer chip of a started Session whose preset can
 * still change, and the session header's read-only label. The split is the
 * host's rule — a session's history is produced under its preset's tools, so
 * the choice is only offered before a turn starts under the recorded preset.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, responsiveHooks, type ResponsiveHookOptions } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionRetainInfo } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AgentPresetComposerSeat } from '../src/client/AgentPresetComposerSeat.tsx'
import type { AgentPresetComposerSeatProps } from '../src/client/AgentPresetComposerSeat.tsx'
import { AgentPresetLabel } from '../src/client/AgentPresetLabel.tsx'
import type { AgentPresetLabelProps } from '../src/client/AgentPresetLabel.tsx'
import type { PresetDisplaySource } from '@deepseek-ai/dsh-agent-preset-registry/types'
import { AgentPresetSeat } from '../src/client/AgentPresetSeat.tsx'
import type { AgentPresetSeatProps } from '../src/client/AgentPresetSeat.tsx'
import type { AgentPresetSettingsState } from '../src/client/settings-store.ts'
import type { AgentPresetSeatState } from '../src/client/seat-store.ts'
import { en } from '../src/client/locales.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

afterEach(cleanup)

const ROSTER_READY: AgentPresetSettingsState = {
  status: 'ready',
  error: null,
  options: [{ id: 'standard' }, { id: 'mine' }],
}

const SEAT_READY: AgentPresetSeatState = {
  current: 'standard',
  options: [
    { id: 'standard' },
    { id: 'mine' },
  ],
  busy: false,
  error: null,
  introduce: false,
}

const useSessionRetainInfo = <Selected,>(selector: (value: undefined) => Selected): Selected => selector(undefined)

/** The runtime's own `{name}` substitution, so a test reads the shown text. */
function translate(key: keyof typeof en, params?: Record<string, unknown>): string {
  const template = en[key]
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

function renderSeat(
  state: Partial<AgentPresetSeatState> = {},
  select: () => Promise<string | undefined> = () => Promise.resolve(undefined),
  session?: { id: string; retainInfo: SessionRetainInfo | undefined },
  responsive: ResponsiveHookOptions = {},
) {
  const store = createSnapshotStore<AgentPresetSeatState>({ ...SEAT_READY, ...state })
  const actions = {
    load: vi.fn(() => Promise.resolve()), select: vi.fn(select), introduced: vi.fn(),
    dismissRefusal: vi.fn((error: AgentPresetSeatState['error']) => {
      if (store.getSnapshot().error === error && error !== null && typeof error === 'object') {
        store.set({ ...store.getSnapshot(), error: error.reason })
      }
    }),
  }
  const props = {
    ...actions,
    ...responsiveHooks(responsive),
    sessionId: session === undefined ? undefined : brandString<SessionId>(session.id),
    useAgentPresetSeat: bindSnapshotSelector(store),
    useSessionRetainInfo: session === undefined
      ? useSessionRetainInfo
      : <Selected,>(selector: (value: SessionRetainInfo | undefined) => Selected) => selector(session.retainInfo),
    t: translate,
  } as AgentPresetSeatProps
  render(<AgentPresetSeat {...props} />)
  return { ...actions, store }
}

/** One Session summary as the composer chip and the header label read it. */
interface SummaryView {
  blank: boolean
  projectionValues?: {
    agentPreset?: string | null
    agentPresetSelectable?: boolean
    sessionListMetadata?: { blank: boolean; lastPromptAt: number | null }
  }
}

/** The Host's record of a log with a started turn, and of one without. */
const STARTED = { blank: false, lastPromptAt: 1 }
const UNSTARTED = { blank: true, lastPromptAt: null }

/** A started Session whose log records no preset, in the main view. */
const IMPORTED: SummaryView = {
  blank: false,
  projectionValues: { agentPreset: null, agentPresetSelectable: true, sessionListMetadata: STARTED },
}

/** How much of the composer surrounds the chip: its card with the editor, the card alone, or nothing. */
type ComposerAround = 'card-and-editor' | 'card' | 'none'

function renderComposerSeat(
  summary: SummaryView | undefined,
  state: Partial<AgentPresetSeatState> = {},
  mainView = 1,
  noticeDismissed = false,
  around: ComposerAround = 'none',
) {
  const store = createSnapshotStore<AgentPresetSeatState>({ ...SEAT_READY, ...state })
  const sessions = createSnapshotStore<{ byId: Record<string, SummaryView> }>({
    byId: summary === undefined ? {} : { s1: summary, s2: summary },
  })
  const dismissed = createSnapshotStore(noticeDismissed)
  const yielded = createSnapshotStore<readonly SessionId[]>([])
  const actions = {
    load: vi.fn(() => Promise.resolve()), select: vi.fn(() => Promise.resolve(undefined)), introduced: vi.fn(), dismissRefusal: vi.fn(),
    dismissComposerNotice: vi.fn(() => { dismissed.set(true) }),
  }
  const retainInfo: SessionRetainInfo = { referenceCount: mainView, retainedBy: mainView === 0 ? {} : { mainView } }
  const seat = (sessionId: string) => {
    const chip = (
      <AgentPresetComposerSeat {...({
        ...actions,
        yieldComposerNotice: () => { yielded.set([...yielded.getSnapshot(), brandString<SessionId>(sessionId)]) },
        useComposerNoticeYielded: bindSnapshotSelector(yielded),
        sessionId: brandString<SessionId>(sessionId),
        useSessions: bindSnapshotSelector(sessions),
        useAgentPresetSeat: bindSnapshotSelector(store),
        useComposerNoticeDismissed: bindSnapshotSelector(dismissed),
        useSessionRetainInfo: <Selected,>(selector: (value: SessionRetainInfo | undefined) => Selected) => selector(retainInfo),
        t: translate,
      } as AgentPresetComposerSeatProps)} />
    )
    if (around === 'none') return chip
    // The attributes `ui-conversation` puts on the composer card and its editor.
    return (
      <div data-composer-card="">
        {around === 'card-and-editor' && <div data-composer-input="true" role="textbox" tabIndex={0} />}
        <input type="checkbox" aria-label="another control of the card" />
        {chip}
      </div>
    )
  }
  const view = render(seat('s1'))
  return { ...actions, sessions, store, view, showSession: (sessionId: string) => { view.rerender(seat(sessionId)) } }
}
function renderLabel(
  summary: SummaryView | undefined,
  roster: Partial<AgentPresetSettingsState> = {},
  readLabel: (sessionId: string) => Promise<PresetDisplaySource | null> = async () => null,
) {
  // The chip and the label read the same roster, metadata included.
  const store = createSnapshotStore<AgentPresetSettingsState>({
    ...ROSTER_READY, options: SEAT_READY.options, ...roster,
  })
  const sessions = createSnapshotStore<{ byId: Record<string, SummaryView> }>({
    byId: summary === undefined ? {} : { s1: summary, s2: summary },
  })
  const load = vi.fn(() => Promise.resolve())
  const label = (id: string) => <AgentPresetLabel {...({
    sessionId: brandString<SessionId>(id), readLabel, load,
    useSessions: bindSnapshotSelector(sessions),
    useAgentPresets: bindSnapshotSelector(store),
    t: translate,
  } as AgentPresetLabelProps)} />
  const view = render(label('s1'))
  return { load, readLabel, view, store, showSession: (id: string) => { view.rerender(label(id)) } }
}

describe('a single selectable mode', () => {
  const agentOnly = { current: 'ptc', options: [{ id: 'ptc' }] }

  it('keeps loading the roster in both pickers and shows a switch only when an alternative arrives', () => {
    for (const renderPicker of [() => renderSeat(agentOnly), () => renderComposerSeat(IMPORTED, agentOnly)]) {
      const { store, load } = renderPicker()
      expect(load).toHaveBeenCalledOnce()
      expect(screen.queryByRole('button')).toBeNull()
      expect(screen.queryByRole('note')).toBeNull()
      act(() => { store.set({ ...store.getSnapshot(), options: [{ id: 'ptc' }, { id: 'mine' }] }) })
      fireEvent.click(screen.getByRole('button'))
      expect(screen.getByRole('menuitem', { name: /^mine/ })).toBeTruthy()
      act(() => { store.set({ ...store.getSnapshot(), ...agentOnly }) })
      expect(screen.queryByRole('menu')).toBeNull()
      expect(screen.queryByRole('button')).toBeNull()
      cleanup()
    }
  })

  it('acknowledges a hidden chip immediately without playing its introduction', () => {
    const actions = renderSeat({ ...agentOnly, introduce: true })
    expect(actions.introduced).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('still offers the sole mode when a new task has no default', () => {
    const actions = renderSeat({ ...agentOnly, current: '' })
    fireEvent.click(screen.getByRole('button', { name: en.chooseMode }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Agent Mode/ }))
    expect(actions.select).toHaveBeenCalledWith('ptc')
  })

  it('announces a refused selection even when the remaining mode needs no picker', () => {
    renderSeat({ ...agentOnly, error: { preset: { id: 'chat' }, reason: 'Unavailable' } })
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('Could not switch to Chat mode: Unavailable')
  })
})

describe('the new-session chip', () => {
  it('offers Agent Mode and Chat mode, followed by optional Legacy and custom modes', () => {
    const actions = renderSeat({ options: [{ id: 'ptc' }, { id: 'chat' }, { id: 'standard' }, { id: 'mine' }] })
    fireEvent.click(screen.getByRole('button'))
    const items = screen.getAllByRole('menuitem')
    expect(items).toEqual(['Agent Mode', 'Chat mode', 'Legacy mode', 'mine']
      .map(name => screen.getByRole('menuitem', { name: new RegExp('^' + name) })))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Agent Mode/ }))
    expect(actions.select).toHaveBeenCalledWith('ptc')
  })

  it('keeps a named custom preset that overrides the Agent Mode preset id', () => {
    renderSeat({ options: [{ id: 'ptc', name: 'My workflow' }] })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('menuitem', { name: /^My workflow/ })).toBeTruthy()
  })

  it('closes a picker when Legacy is disabled and retains a hidden current label', () => {
    const actions = renderSeat({ current: 'standard', options: [{ id: 'chat' }, { id: 'ptc' }, { id: 'standard' }] })
    const trigger = screen.getByRole<HTMLButtonElement>('button', { name: en.presetStandardName })
    fireEvent.click(trigger)
    expect(screen.getByRole('menuitem', { name: /^Legacy mode/ })).toBeTruthy()
    act(() => { actions.store.set({ ...actions.store.getSnapshot(), options: [{ id: 'chat' }, { id: 'ptc' }] }) })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger.textContent).toBe(en.presetStandardName)
    expect(actions.select).not.toHaveBeenCalled()
  })

  it('renders only for a Session retained by the main view', () => {
    renderSeat({}, undefined, {
      id: 's1', retainInfo: { referenceCount: 1, retainedBy: { mainView: 1 } },
    })
    expect(screen.getByRole('button')).toBeTruthy()
    cleanup()

    renderSeat({}, undefined, { id: 's1', retainInfo: undefined })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('reads the roster once and shows the staged preset by name', async () => {
    const actions = renderSeat()

    await waitFor(() => { expect(actions.load).toHaveBeenCalledTimes(1) })
    expect(screen.getByRole('button').textContent).toContain(en.presetStandardName)
    expect(screen.getByRole('button').getAttribute('title')).toBe(en.seatHint)
  })

  it('offers each preset with what it is for', () => {
    renderSeat()

    fireEvent.click(screen.getByRole('button'))

    // The id alone never said what a preset does; the description is the
    // whole reason a preset can publish metadata at all.
    expect(screen.getByText(en.presetStandardDescription)).toBeTruthy()
    // A preset that published none still reads as a row, with its id standing
    // in for the name.
    expect(screen.getByText(en.noDescription)).toBeTruthy()
    expect(screen.getByText('mine')).toBeTruthy()
  })

  it('falls back to the id when the staged preset published no name', () => {
    renderSeat({ current: 'mine' })

    expect(screen.getByRole('button').textContent).toContain('mine')
  })

  it('shows the staged id until a stale roster contains it', () => {
    renderSeat({ current: 'arriving' })

    expect(screen.getByRole('button').textContent).toContain('arriving')
  })

  it('stages the picked preset and closes the menu', () => {
    const actions = renderSeat()
    fireEvent.click(screen.getByRole('button'))

    fireEvent.click(screen.getByText('mine'))

    expect(actions.select).toHaveBeenCalledWith('mine')
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
  })

  it('disables the trigger while a switch is in flight', () => {
    renderSeat({ busy: true })

    expect(screen.getByRole('button')).toHaveProperty('disabled', true)
  })

  it('shows a refused switch on the trigger', () => {
    renderSeat({ error: 'session has already started' })

    expect(screen.getByRole('button').getAttribute('title')).toBe('session has already started')
  })

  it('renders nothing before the roster arrives or when there is none', () => {
    const empty = renderSeat({ options: [] })
    expect(empty).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()

    renderSeat({ current: '', options: [] })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('offers an unselected menu when no default is configured', () => {
    const actions = renderSeat({ current: '', options: [{ id: 'chat' }, { id: 'ptc' }] })
    fireEvent.click(screen.getByRole('button', { name: en.chooseMode }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Chat mode/ }))
    expect(actions.select).toHaveBeenCalledWith('chat')
  })

  it.each([
    { current: 'cordis', hidden: 'standard' },
    { current: 'cordis', hidden: 'cordis' },
    { current: 'minimal', hidden: 'minimal' },
  ])('shows the hidden $hidden label without offering it in either picker', ({ current, hidden }) => {
    const state = {
      current, options: [{ id: 'ptc' }], unavailable: { [current]: { id: hidden, name: 'My mode', description: 'Private tools' } },
    }
    renderSeat(state)
    fireEvent.click(screen.getByRole('button', { name: 'My mode' }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    expect(screen.getByRole('menuitem', { name: /^Agent Mode/ })).toBeTruthy()
    cleanup()
    renderComposerSeat(IMPORTED, state)
    fireEvent.click(screen.getByRole('button', { name: 'Session mode: My mode' }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    expect(screen.getByRole('menuitem', { name: /^Agent Mode/ })).toBeTruthy()
  })

  it('keeps a hidden current label without opening an empty menu', () => {
    renderSeat({ current: 'private', options: [], unavailable: { private: { id: 'private', name: 'Personal' } } })
    expect(screen.getByRole('button', { name: 'Personal' })).toHaveProperty('disabled', true)
    cleanup()
    renderSeat({ current: 'cordis', options: [], error: 'offline' })
    expect(screen.getByRole('button', { name: 'cordis' })).toHaveProperty('disabled', true)
  })

  it('closes on an outside dismissal', () => {
    renderSeat()
    fireEvent.click(screen.getByRole('button'))

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
  })
})

describe('a refused switch', () => {
  it('announces delayed and repeated refusals even without a composed preset or Coding Tools', () => {
    // The banner's own timer has to be a fake one from the start, or the
    // lifetime assertion below would wait out its real nine seconds.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const reason = 'failed to import loader entry live-on-mac (@deepseek-ai/dsh-also-gone)'
      const actions = renderSeat({ current: '' })
      const refusal = { preset: { id: 'ptc' }, reason }
      act(() => { actions.store.set({ ...actions.store.getSnapshot(), error: refusal }) })

      // The host refuses a mount discovery reported healthy, so this banner is
      // the only place the cause appears — the chip has already reverted and
      // the settings row shows the preset as fine.
      const banner = screen.getByRole('alert')
      expect(banner.textContent).toContain(reason)
      expect(banner.textContent).toContain(en.presetAgentName)
      expect(screen.queryByRole('button')).toBeNull()

      act(() => { vi.advanceTimersByTime(7000) })
      act(() => { actions.store.set({ ...actions.store.getSnapshot(), error: { ...refusal } }) })
      act(() => { vi.advanceTimersByTime(2001) })
      expect(screen.getByRole('alert').textContent).toContain(reason)

      // Transient by design: it holds long enough to read a cause that names
      // packages, then leaves rather than sitting over the screen.
      act(() => { vi.advanceTimersByTime(9001) })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(actions.dismissRefusal).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says nothing when the switch lands', async () => {
    const actions = renderSeat()

    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(screen.getByRole('menuitem', { name: /mine/ }))

    await waitFor(() => { expect(actions.select).toHaveBeenCalledWith('mine') })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the chip introduce cue', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Character spans carry inline animation delays; nothing else does. */
  function delayedChars(): HTMLElement[] {
    return Array.from(screen.getByRole('button').querySelectorAll<HTMLElement>('[style]'))
  }

  it('introduces the current mode when the sole choice is a different mode', () => {
    vi.useFakeTimers()
    const actions = renderSeat({ current: 'standard', options: [{ id: 'ptc' }], introduce: true })
    expect(actions.introduced).not.toHaveBeenCalled()
    act(() => { vi.runOnlyPendingTimers() })
    expect(actions.introduced).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en.presetStandardName }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Agent Mode/ }))
    expect(actions.select).toHaveBeenCalledWith('ptc')
  })

  it('reveals a long Latin name inside the shared window, then acknowledges', () => {
    vi.useFakeTimers()
    const actions = renderSeat({
      current: 'creator',
      options: [{ id: 'ptc' }, { id: 'creator', name: 'CreatorMode' }],
      introduce: true,
    })

    // Eleven characters split the 200ms window into 20ms steps, where the
    // fixed 40ms tick would have doubled the run for a Latin name.
    const chars = delayedChars()
    expect(chars.map(span => span.textContent).join('')).toBe('CreatorMode')
    expect(chars[0]!.style.animationDelay).toBe('150ms')
    expect(chars[1]!.style.animationDelay).toBe('170ms')
    expect(chars[10]!.style.animationDelay).toBe('350ms')

    // 150 delay + 200 window + 400 fade: acknowledged only once the last
    // character has settled, and the label is plain text again after.
    act(() => { vi.advanceTimersByTime(749) })
    expect(actions.introduced).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(actions.introduced).toHaveBeenCalledTimes(1)
    expect(delayedChars()).toHaveLength(0)
  })

  it('keeps the per-tick cap for a short CJK name', () => {
    vi.useFakeTimers()
    renderSeat({
      current: 'creator',
      options: [{ id: 'ptc' }, { id: 'creator', name: '创造模式' }],
      introduce: true,
    })

    // Four characters fit under the window, so the 40ms tick applies as-is.
    const chars = delayedChars()
    expect(chars).toHaveLength(4)
    expect(chars[1]!.style.animationDelay).toBe('190ms')
    expect(chars[3]!.style.animationDelay).toBe('270ms')
  })

  it('starts a one-character name with no stagger at all', () => {
    vi.useFakeTimers()
    const actions = renderSeat({
      current: 'creator',
      options: [{ id: 'ptc' }, { id: 'creator', name: 'C' }],
      introduce: true,
    })

    expect(delayedChars()[0]!.style.animationDelay).toBe('150ms')
    act(() => { vi.advanceTimersByTime(550) })
    expect(actions.introduced).toHaveBeenCalledTimes(1)
  })

  it('skips the run under reduced motion and acknowledges at once', () => {
    const actions = renderSeat({ introduce: true }, undefined, undefined,
      { matches: query => query === '(prefers-reduced-motion: reduce)' })

    expect(actions.introduced).toHaveBeenCalledTimes(1)
    expect(delayedChars()).toHaveLength(0)
  })

  it('acknowledges an empty staged name without arming a run', () => {
    const actions = renderSeat({
      current: 'creator',
      options: [{ id: 'ptc' }, { id: 'creator', name: '' }],
      introduce: true,
    })

    expect(actions.introduced).toHaveBeenCalledTimes(1)
    expect(delayedChars()).toHaveLength(0)
  })
})

describe('the composer chip', () => {
  it('names the preset a started Session continues under and selects the picked one', async () => {
    const actions = renderComposerSeat(IMPORTED)

    await waitFor(() => { expect(actions.load).toHaveBeenCalledTimes(1) })
    const trigger = screen.getByRole('button', { name: 'Session mode: Legacy mode' })
    expect(trigger.getAttribute('title')).toBe(en.composerSeatHint)
    expect(trigger.textContent).toBe(en.presetStandardName)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^mine/ }))

    expect(actions.select).toHaveBeenCalledWith('mine')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it.each([
    { name: 'a blank Session, which the new-session chip serves', summary: { blank: true, projectionValues: { agentPreset: 'standard', agentPresetSelectable: true, sessionListMetadata: UNSTARTED } } },
    // This page clears `blank` when the prompt is accepted; the Host's values follow in the frame of `turn/start`.
    { name: 'a new Session whose first prompt was accepted and whose turn has not started', summary: { blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: true, sessionListMetadata: UNSTARTED } } },
    { name: 'a Session whose preset is fixed', summary: { blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: false, sessionListMetadata: STARTED } } },
    { name: 'a Session whose row does not say whether a turn started', summary: { blank: false, projectionValues: { agentPreset: null, agentPresetSelectable: true } } },
    { name: 'a Session whose summary reports no answer', summary: { blank: false } },
    { name: 'a Session the list has not caught up to', summary: undefined },
  ])('renders nothing and reads no roster for $name', async ({ summary }) => {
    const actions = renderComposerSeat(summary)

    expect(actions.view.container.firstChild).toBeNull()
    await act(async () => { await Promise.resolve() })
    expect(actions.load).not.toHaveBeenCalled()
  })

  it('renders only in the main view', () => {
    const actions = renderComposerSeat(IMPORTED, {}, 0)

    expect(actions.view.container.firstChild).toBeNull()
    expect(actions.load).not.toHaveBeenCalled()
  })

  it('leaves once a turn starts under the recorded preset', () => {
    const actions = renderComposerSeat(IMPORTED)
    expect(screen.getByRole('button')).toBeTruthy()

    act(() => {
      actions.sessions.set({ byId: { s1: { blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: false, sessionListMetadata: STARTED } } } })
    })

    expect(actions.view.container.firstChild).toBeNull()
  })

  it('renders nothing while the Host has not said which preset composes the Agent', () => {
    const actions = renderComposerSeat(IMPORTED, { current: '' })

    expect(actions.view.container.firstChild).toBeNull()
  })

  it('shows a refused selection on the trigger and disables it while one is in flight', () => {
    renderComposerSeat(IMPORTED, { error: 'selection refused', busy: true })

    const trigger = screen.getByRole<HTMLButtonElement>('button')
    expect(trigger.getAttribute('title')).toBe('selection refused')
    expect(trigger.disabled).toBe(true)
  })
})

describe('the composer chip notice', () => {
  const WITH_CHAT: Partial<AgentPresetSeatState> = { current: 'ptc', options: [{ id: 'ptc' }, { id: 'chat' }, { id: 'mine' }] }

  it('says above the chip that the preset can be chosen, and dismisses on its close button', () => {
    const actions = renderComposerSeat(IMPORTED, WITH_CHAT, 1, false, 'card-and-editor')

    const notice = screen.getByRole('note', { name: en.composerNoticeTitle })
    expect(notice.textContent).toContain(en.composerNoticeBody)
    // The arrow is a drawing only, so assistive technology skips it.
    expect(notice.lastElementChild).toMatchObject({ tagName: 'svg' })
    expect(notice.lastElementChild?.getAttribute('aria-hidden')).toBe('true')
    // The chip stays usable under the notice.
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Session mode: Agent Mode' }).disabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: en.close }))

    expect(actions.dismissComposerNotice).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('note')).toBeNull()
    expect(actions.select).not.toHaveBeenCalled()
    // Closing is not a turn to the editor.
    expect(document.activeElement).not.toBe(screen.getByRole('textbox'))
  })

  it('goes to the editor it covers on a click, and steps aside for that Session only', () => {
    const actions = renderComposerSeat(IMPORTED, WITH_CHAT, 1, false, 'card-and-editor')

    fireEvent.click(screen.getByText(en.composerNoticeBody))

    expect(document.activeElement).toBe(screen.getByRole('textbox'))
    expect(screen.queryByRole('note')).toBeNull()
    expect(actions.dismissComposerNotice).not.toHaveBeenCalled()
    // It was not dismissed: the next Session that can still choose shows it.
    act(() => { actions.showSession('s2') })
    expect(screen.getByRole('note', { name: en.composerNoticeTitle })).toBeTruthy()
    act(() => { actions.showSession('s1') })
    expect(screen.queryByRole('note')).toBeNull()
  })

  // The editor cancels `beforeinput` and applies the text itself, so ordinary typing fires no `input` event.
  it.each(['beforeinput', 'input'])('steps aside at the first %s in the editor, and stays for one elsewhere in the composer', (type) => {
    const actions = renderComposerSeat(IMPORTED, WITH_CHAT, 1, false, 'card-and-editor')

    fireEvent(screen.getByRole('checkbox', { name: 'another control of the card' }), new Event(type, { bubbles: true }))
    expect(screen.getByRole('note')).toBeTruthy()

    fireEvent(screen.getByRole('textbox'), new Event(type, { bubbles: true }))
    expect(screen.queryByRole('note')).toBeNull()
    expect(actions.dismissComposerNotice).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'a composer card without an editor', around: 'card' as const },
    { name: 'no composer card around the chip', around: 'none' as const },
  ])('steps aside on a click with $name to focus', ({ around }) => {
    const actions = renderComposerSeat(IMPORTED, WITH_CHAT, 1, false, around)

    fireEvent.click(screen.getByText(en.composerNoticeTitle))

    expect(screen.queryByRole('note')).toBeNull()
    expect(actions.dismissComposerNotice).not.toHaveBeenCalled()
  })

  it('stays away once dismissed in this browser', () => {
    renderComposerSeat(IMPORTED, WITH_CHAT, 1, true)

    expect(screen.getByRole('button', { name: 'Session mode: Agent Mode' })).toBeTruthy()
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('leaves while the menu is open and returns when the menu closes without a pick', () => {
    const actions = renderComposerSeat(IMPORTED, WITH_CHAT)
    const trigger = screen.getByRole('button', { name: 'Session mode: Agent Mode' })

    fireEvent.click(trigger)
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(screen.queryByRole('note')).toBeNull()

    fireEvent.click(trigger)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('note')).toBeTruthy()
    expect(actions.dismissComposerNotice).not.toHaveBeenCalled()
  })

  it('counts a pick from the chip as the dismissal', () => {
    const actions = renderComposerSeat(IMPORTED, WITH_CHAT)

    fireEvent.click(screen.getByRole('button', { name: 'Session mode: Agent Mode' }))
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${en.presetChatName}`) }))

    expect(actions.dismissComposerNotice).toHaveBeenCalledTimes(1)
    expect(actions.select).toHaveBeenCalledWith('chat')
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('dismisses on Escape pressed inside it, and keeps that key from the composer', () => {
    const actions = renderComposerSeat(IMPORTED, WITH_CHAT)
    // A page-level key handler, such as the composer's, sits above the React root.
    const page = vi.fn()
    document.addEventListener('keydown', page)
    try {
      const close = screen.getByRole('button', { name: en.close })

      fireEvent.keyDown(close, { key: 'Tab' })
      expect(actions.dismissComposerNotice).not.toHaveBeenCalled()
      expect(page).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(close, { key: 'Escape' })
      expect(actions.dismissComposerNotice).toHaveBeenCalledTimes(1)
      expect(page).toHaveBeenCalledTimes(1)
    } finally {
      document.removeEventListener('keydown', page)
    }
  })

  it.each([
    { name: 'Chat mode', options: [{ id: 'standard' }, { id: 'mine' }] },
    { name: 'Agent Mode', options: [{ id: 'chat' }, { id: 'mine' }] },
  ])('stays out where the menu does not offer $name, which its copy names', ({ options }) => {
    renderComposerSeat(IMPORTED, { options, current: 'mine' })

    expect(screen.getByRole('button', { name: 'Session mode: mine' })).toBeTruthy()
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('the session-header label', () => {
  it('stays out while the composer chip names a started Session\'s preset', async () => {
    const pending = renderLabel({ blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: true, sessionListMetadata: STARTED } })

    expect(pending.view.container.firstChild).toBeNull()
    await act(async () => { await Promise.resolve() })
    expect(pending.load).not.toHaveBeenCalled()
    cleanup()

    // A Session without a started turn has no composer chip, and a fixed preset has only the label.
    renderLabel({ blank: true, projectionValues: { agentPreset: 'standard', agentPresetSelectable: true, sessionListMetadata: UNSTARTED } })
    expect(screen.getByText(en.presetStandardName)).toBeTruthy()
    cleanup()
    renderLabel({ blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: true, sessionListMetadata: UNSTARTED } })
    expect(screen.getByText(en.presetStandardName)).toBeTruthy()
    cleanup()
    renderLabel({ blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: false, sessionListMetadata: STARTED } })
    expect(screen.getByText(en.presetStandardName)).toBeTruthy()
  })


  it('waits for the roster before looking up the session label and never offers a switch', async () => {
    const readLabel = vi.fn(async () => null)
    const { load, store } = renderLabel({
      blank: false,
      projectionValues: { agentPreset: 'standard' },
    }, { status: 'idle', options: [] }, readLabel)

    await waitFor(() => { expect(load).toHaveBeenCalledTimes(1) })
    act(() => { store.set({ status: 'loading', error: null, options: [] }) })
    act(() => { store.set(ROSTER_READY) })
    expect(readLabel).not.toHaveBeenCalled()
    // A control here would promise a switch the host refuses outright.
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(en.presetStandardName)).toBeTruthy()
  })

  it('names the preset and what it is for in a bubble that a tap pins', () => {
    renderLabel({ blank: false, projectionValues: { agentPreset: 'standard' } })

    // A narrow title row shows the glyph alone, and touch has no hover to read the name by.
    fireEvent.click(screen.getByText(en.presetStandardName))
    expect(screen.getByRole('tooltip').textContent).toBe(`${en.presetStandardName}\n${en.presetStandardDescription}`)
  })

  it('falls back to the id, and to the generic hint, when metadata is absent', () => {
    renderLabel({ blank: true, projectionValues: { agentPreset: 'mine' } })

    fireEvent.click(screen.getByText('mine'))
    expect(screen.getByRole('tooltip').textContent).toBe(`mine\n${en.headerHint}`)
  })

  it.each(['ready', 'unavailable'] as const)('reads custom labels omitted from a %s roster', async (status) => {
    const readLabel = vi.fn(async () => ({ id: 'standard', name: 'My workflow', description: 'My description' }))
    const { load } = renderLabel({ blank: false, projectionValues: { agentPreset: 'standard' } }, {
      status, options: status === 'ready' ? [{ id: 'chat' }] : [],
    }, readLabel)
    fireEvent.click(await screen.findByText('My workflow'))
    expect(screen.getByRole('tooltip').textContent).toBe('My workflow\nMy description')
    expect(readLabel).toHaveBeenCalledExactlyOnceWith('s1')
    expect(load).not.toHaveBeenCalled()
  })

  it('rejects a late label after the roster starts offering the recorded mode', async () => {
    const pending = Promise.withResolvers<PresetDisplaySource | null>()
    const readLabel = vi.fn(() => pending.promise)
    const { store } = renderLabel({ blank: false, projectionValues: { agentPreset: 'standard' } }, { options: [] }, readLabel)
    act(() => { store.set({ ...ROSTER_READY, options: [{ id: 'standard', name: 'Visible' }] }) })
    await act(async () => { pending.resolve({ id: 'standard', name: 'Previous' }) })
    expect(screen.getByText('Visible')).toBeTruthy()
    expect(screen.queryByText('Previous')).toBeNull()
    expect(readLabel).toHaveBeenCalledOnce()
  })

  it('keeps labels scoped to the session and its current roster', async () => {
    const pending = Promise.withResolvers<PresetDisplaySource | null>()
    const readLabel = vi.fn(async (id: string): Promise<PresetDisplaySource | null> => ({ id: 'standard', name: 'Hidden ' + id }))
    const { showSession, store } = renderLabel({
      blank: false, projectionValues: { agentPreset: 'standard' },
    }, { options: [] }, readLabel)
    expect(await screen.findByText('Hidden s1')).toBeTruthy()
    showSession('s2')
    expect(screen.queryByText('Hidden s1')).toBeNull()
    expect(await screen.findByText('Hidden s2')).toBeTruthy()
    readLabel.mockImplementationOnce(() => pending.promise)
    act(() => { store.set({ ...ROSTER_READY, options: [{ id: 'chat' }] }) })
    expect(screen.queryByText('Hidden s2')).toBeNull()
    await act(async () => { pending.resolve({ id: 'standard', name: 'Current' }) })
    expect(screen.getByText('Current')).toBeTruthy()
  })

  it.each([
    ['standard', en.presetStandardName], ['cordis', en.presetStandardName], ['minimal', en.presetMinimalName],
  ] as const)('localizes the hidden historical %s preset without a second read', (agentPreset, expected) => {
    const readLabel = vi.fn(async () => null)
    renderLabel({ blank: false, projectionValues: { agentPreset } }, {
      options: [{ id: 'chat' }, { id: 'ptc' }],
      unavailable: { standard: { id: 'standard' }, cordis: { id: 'standard' }, minimal: { id: 'minimal' } },
    }, readLabel)
    expect(screen.getByText(expected)).toBeTruthy()
    expect(readLabel).not.toHaveBeenCalled()
  })

  it('uses a named hidden preset from a roster without any selectable modes', () => {
    const readLabel = vi.fn(async () => null)
    renderLabel({ blank: false, projectionValues: { agentPreset: 'cordis' } }, {
      status: 'unavailable', options: [], unavailable: { cordis: { id: 'team', name: 'Our workflow', description: 'Team tools' } },
    }, readLabel)
    fireEvent.click(screen.getByText('Our workflow'))
    expect(screen.getByRole('tooltip').textContent).toBe('Our workflow\nTeam tools')
    expect(readLabel).not.toHaveBeenCalled()
  })

  it('retains the recorded id if neither the roster nor the label provides metadata', async () => {
    const readLabel = vi.fn(async () => null)
    renderLabel({ blank: false, projectionValues: { agentPreset: 'cordis' } }, {
      status: 'error', options: [], error: 'offline',
    }, readLabel)
    await waitFor(() => { expect(readLabel).toHaveBeenCalledOnce() })
    expect(screen.getByText('cordis')).toBeTruthy()
  })

  it('reads the session-scoped preset label when the roster cannot be read', async () => {
    const readLabel = vi.fn(async (): Promise<PresetDisplaySource | null> => ({ id: 'ptc' }))
    renderLabel({
      blank: true,
      projectionValues: { agentPreset: 'ptc' },
    }, { status: 'error', error: 'remote-access/denied', options: [] }, readLabel)

    expect(readLabel).toHaveBeenCalledWith('s1')
    fireEvent.click(await screen.findByText(en.presetAgentName))
    expect(screen.getByRole('tooltip').textContent).toBe(`${en.presetAgentName}\n${en.presetAgentDescription}`)
    cleanup()

    readLabel.mockResolvedValueOnce({ id: 'ptc', name: 'My workflow', description: 'My description' })
    renderLabel({
      blank: true,
      projectionValues: { agentPreset: 'ptc' },
    }, { status: 'error', error: 'remote-access/denied', options: [] }, readLabel)
    fireEvent.click(await screen.findByText('My workflow'))
    expect(screen.getByRole('tooltip').textContent).toBe('My workflow\nMy description')
    cleanup()

    const absent = Promise.withResolvers<PresetDisplaySource | null>()
    readLabel.mockReturnValueOnce(absent.promise)
    renderLabel({
      blank: true,
      projectionValues: { agentPreset: 'mine' },
    }, { status: 'error', error: 'remote-access/denied', options: [] }, readLabel)

    await act(async () => {
      absent.resolve(null)
      await absent.promise
    })
    fireEvent.click(screen.getByText('mine'))
    expect(screen.getByRole('tooltip').textContent).toBe(`mine\n${en.headerHint}`)
  })

  it('localizes the recorded mode when the session-scoped label read fails', async () => {
    const readLabel = vi.fn(async (): Promise<PresetDisplaySource | null> => {
      throw new Error('label unavailable')
    })
    renderLabel({
      blank: true,
      projectionValues: { agentPreset: 'ptc' },
    }, { status: 'error', error: 'remote-access/denied', options: [] }, readLabel)

    await waitFor(() => { expect(readLabel).toHaveBeenCalledWith('s1') })
    fireEvent.click(screen.getByText(en.presetAgentName))
    expect(screen.getByRole('tooltip').textContent).toBe(`${en.presetAgentName}\n${en.presetAgentDescription}`)
  })

  it('ignores a session-scoped label read that settles after unmount', async () => {
    const pending = Promise.withResolvers<PresetDisplaySource | null>()
    const readLabel = vi.fn(() => pending.promise)
    const { view } = renderLabel({
      blank: true,
      projectionValues: { agentPreset: 'ptc' },
    }, { status: 'error', error: 'remote-access/denied', options: [] }, readLabel)

    await waitFor(() => { expect(readLabel).toHaveBeenCalledWith('s1') })
    view.unmount()
    pending.resolve({ id: 'ptc' })
    await act(async () => { await Promise.resolve() })
  })

  it('renders nothing, and reads no roster, when the session records no preset', async () => {
    const absent = renderLabel({ blank: true })
    expect(absent.view.container.firstChild).toBeNull()
    cleanup()

    // A session the list has not caught up to is the same answer: a deployment
    // that composes no presets must not pay for a roster read per header.
    const unknown = renderLabel(undefined)
    expect(unknown.view.container.firstChild).toBeNull()
    await act(async () => { await Promise.resolve() })
    expect(absent.load).not.toHaveBeenCalled()
    expect(unknown.load).not.toHaveBeenCalled()
  })
})
