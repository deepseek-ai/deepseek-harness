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
  enabled = true,
  responsive: ResponsiveHookOptions = {},
) {
  const store = createSnapshotStore<AgentPresetSeatState>({ ...SEAT_READY, ...state })
  const developerTools = createSnapshotStore(enabled)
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
    useDeveloperTools: bindSnapshotSelector(developerTools),
    useAgentPresetSeat: bindSnapshotSelector(store),
    useSessionRetainInfo: session === undefined
      ? useSessionRetainInfo
      : <Selected,>(selector: (value: SessionRetainInfo | undefined) => Selected) => selector(session.retainInfo),
    t: translate,
  } as AgentPresetSeatProps
  render(<AgentPresetSeat {...props} />)
  return { ...actions, developerTools, store }
}

/** One Session summary as the composer chip and the header label read it. */
interface SummaryView {
  blank: boolean
  projectionValues?: { agentPreset?: string | null; agentPresetSelectable?: boolean }
}

/** A started Session whose log records no preset, in the main view. */
const IMPORTED: SummaryView = { blank: false, projectionValues: { agentPreset: null, agentPresetSelectable: true } }

function renderComposerSeat(
  summary: SummaryView | undefined,
  state: Partial<AgentPresetSeatState> = {},
  mainView = 1,
) {
  const store = createSnapshotStore<AgentPresetSeatState>({ ...SEAT_READY, ...state })
  const sessions = createSnapshotStore({ byId: summary === undefined ? {} : { s1: summary } })
  const actions = {
    load: vi.fn(() => Promise.resolve()), select: vi.fn(() => Promise.resolve(undefined)), introduced: vi.fn(), dismissRefusal: vi.fn(),
  }
  const retainInfo: SessionRetainInfo = { referenceCount: mainView, retainedBy: mainView === 0 ? {} : { mainView } }
  const view = render(<AgentPresetComposerSeat {...({
    ...actions,
    sessionId: brandString<SessionId>('s1'),
    useSessions: bindSnapshotSelector(sessions),
    useDeveloperTools: bindSnapshotSelector(createSnapshotStore(true)),
    useAgentPresetSeat: bindSnapshotSelector(store),
    useSessionRetainInfo: <Selected,>(selector: (value: SessionRetainInfo | undefined) => Selected) => selector(retainInfo),
    t: translate,
  } as unknown as AgentPresetComposerSeatProps)} />)
  return { ...actions, sessions, store, view }
}

function renderLabel(
  summary: SummaryView | undefined,
  roster: Partial<AgentPresetSettingsState> = {},
) {
  // The chip and the label read the same roster, metadata included.
  const store = createSnapshotStore<AgentPresetSettingsState>({
    ...ROSTER_READY, options: SEAT_READY.options, ...roster,
  })
  const sessions = createSnapshotStore({ byId: summary === undefined ? {} : { s1: summary } })
  const load = vi.fn(() => Promise.resolve())
  const view = render(<AgentPresetLabel {...({
    load,
    sessionId: 's1',
    useSessions: bindSnapshotSelector(sessions),
    useAgentPresets: bindSnapshotSelector(store),
    t: (key: keyof typeof en) => en[key],
  } as unknown as AgentPresetLabelProps)} />)
  return { load, view }
}

describe('the new-session chip', () => {
  it.each([false, true])('offers Standard, Chat, Creator and custom presets with Developer tools %s', (enabled) => {
    const actions = renderSeat({ options: [
      { id: 'standard' }, { id: 'chat' }, { id: 'ptc' }, { id: 'minimal' }, { id: 'cordis' }, { id: 'mine' },
    ] }, undefined, undefined, enabled)

    fireEvent.click(screen.getByRole('button'))
    expect(screen.getAllByRole('menuitem')).toHaveLength(enabled ? 6 : 4)
    expect(screen.getByRole('menuitem', { name: /^Standard mode/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /^Chat mode/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /^mine/ })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /^PTC mode/ }) !== null).toBe(enabled)
    expect(screen.queryByRole('menuitem', { name: /^Minimal mode/ }) !== null).toBe(enabled)
    fireEvent.click(screen.getByRole('menuitem', { name: /^Creator mode/ }))
    expect(actions.select).toHaveBeenCalledWith('cordis')
  })

  it('keeps a named custom preset that overrides a development preset id', () => {
    renderSeat({ options: [{ id: 'ptc', name: 'My workflow' }] }, undefined, undefined, false)
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('menuitem', { name: /^My workflow/ })).toBeTruthy()
  })

  it('keeps the current mode visible without opening a picker when all options are hidden', () => {
    const actions = renderSeat({ current: 'minimal', options: [{ id: 'ptc' }, { id: 'minimal' }] }, undefined, undefined, false)
    const trigger = screen.getByRole<HTMLButtonElement>('button', { name: en.presetMinimalName })
    expect(trigger.disabled).toBe(true)
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(actions.select).not.toHaveBeenCalled()
  })

  it('closes a picker when its last visible option disappears and keeps it closed when options return', () => {
    const options = [{ id: 'minimal' }, { id: 'mine' }]
    const actions = renderSeat({ current: 'minimal', options }, undefined, undefined, false)
    const trigger = screen.getByRole<HTMLButtonElement>('button', { name: en.presetMinimalName })
    fireEvent.click(trigger)
    expect(screen.getByRole('menuitem', { name: /^mine/ })).toBeTruthy()
    act(() => { actions.store.set({ ...actions.store.getSnapshot(), options: [{ id: 'ptc' }, { id: 'minimal' }] }) })
    expect(trigger.disabled).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()
    act(() => { actions.store.set({ ...actions.store.getSnapshot(), options }) })
    expect(trigger.disabled).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()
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

  it('closes the picker immediately when developer tools turn off without changing the staged preset', () => {
    const actions = renderSeat()
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText(en.presetStandardDescription)).toBeTruthy()
    act(() => { actions.developerTools.set(false) })
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(en.presetStandardDescription)).toBeNull()
    expect(actions.select).not.toHaveBeenCalled()
    act(() => { actions.developerTools.set(true) })
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('button').textContent).toContain(en.presetStandardName)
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

    renderSeat({ current: '' })
    expect(screen.queryByRole('button')).toBeNull()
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
      const actions = renderSeat({ current: '' }, undefined, undefined, false)
      const refusal = { preset: { id: 'cordis' }, reason }
      act(() => { actions.store.set({ ...actions.store.getSnapshot(), error: refusal }) })

      // The host refuses a mount discovery reported healthy, so this banner is
      // the only place the cause appears — the chip has already reverted and
      // the settings row shows the preset as fine.
      const banner = screen.getByRole('alert')
      expect(banner.textContent).toContain(reason)
      expect(banner.textContent).toContain(en.presetCordisName)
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

  it('reveals a long Latin name inside the shared window, then acknowledges', () => {
    vi.useFakeTimers()
    const actions = renderSeat({
      current: 'creator',
      options: [{ id: 'creator', name: 'CreatorMode' }],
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
      options: [{ id: 'creator', name: '创造模式' }],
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
      options: [{ id: 'creator', name: 'C' }],
      introduce: true,
    })

    expect(delayedChars()[0]!.style.animationDelay).toBe('150ms')
    act(() => { vi.advanceTimersByTime(550) })
    expect(actions.introduced).toHaveBeenCalledTimes(1)
  })

  it('skips the run under reduced motion and acknowledges at once', () => {
    const actions = renderSeat({ introduce: true }, undefined, undefined, true,
      { matches: query => query === '(prefers-reduced-motion: reduce)' })

    expect(actions.introduced).toHaveBeenCalledTimes(1)
    expect(delayedChars()).toHaveLength(0)
  })

  it('acknowledges an empty staged name without arming a run', () => {
    const actions = renderSeat({
      current: 'creator',
      options: [{ id: 'creator', name: '' }],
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
    const trigger = screen.getByRole('button', { name: 'Agent preset: Standard mode' })
    expect(trigger.getAttribute('title')).toBe(en.composerSeatHint)
    expect(trigger.textContent).toBe(en.presetStandardName)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^mine/ }))

    expect(actions.select).toHaveBeenCalledWith('mine')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it.each([
    { name: 'a blank Session, which the new-session chip serves', summary: { blank: true, projectionValues: { agentPreset: 'standard', agentPresetSelectable: true } } },
    { name: 'a Session whose preset is fixed', summary: { blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: false } } },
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
      actions.sessions.set({ byId: { s1: { blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: false } } } })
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

describe('the session-header label', () => {
  it('stays out while the composer chip names a started Session\'s preset', async () => {
    const pending = renderLabel({ blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: true } })

    expect(pending.view.container.firstChild).toBeNull()
    await act(async () => { await Promise.resolve() })
    expect(pending.load).not.toHaveBeenCalled()
    cleanup()

    // A blank Session has no composer chip, and a fixed preset has only the label.
    renderLabel({ blank: true, projectionValues: { agentPreset: 'standard', agentPresetSelectable: true } })
    expect(screen.getByTitle(en.presetStandardDescription).textContent).toBe(en.presetStandardName)
    cleanup()
    renderLabel({ blank: false, projectionValues: { agentPreset: 'standard', agentPresetSelectable: false } })
    expect(screen.getByTitle(en.presetStandardDescription).textContent).toBe(en.presetStandardName)
  })


  it('names the preset the session runs, and never offers a switch', async () => {
    const { load } = renderLabel({
      blank: false,
      projectionValues: { agentPreset: 'standard' },
    })

    await waitFor(() => { expect(load).toHaveBeenCalledTimes(1) })
    // A control here would promise a switch the host refuses outright.
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByTitle(en.presetStandardDescription).textContent).toBe(en.presetStandardName)
  })

  it('falls back to the id, and to the generic hint, when metadata is absent', () => {
    renderLabel({ blank: true, projectionValues: { agentPreset: 'mine' } })

    expect(screen.getByTitle(en.headerHint).textContent).toBe('mine')
  })

  it('shows the id until the roster resolves it', () => {
    renderLabel({
      blank: false,
      projectionValues: { agentPreset: 'standard' },
    }, { options: [] })

    // The session's own summary is the authority on which preset it runs; the
    // roster only supplies the display name, and its arrival is a later frame.
    expect(screen.getByTitle(en.headerHint).textContent).toBe('standard')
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
