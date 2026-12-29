// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { allowAllAccess, bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { AgentPresetSection, type AgentPresetSectionProps } from '../src/client/AgentPresetSection.tsx'
import type { AgentPresetSectionState } from '../src/client/section-store.ts'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })
function unusedHook(): never {
  throw new Error('This section does not read global slot sources')
}
function view(partial: Partial<AgentPresetSectionState> = {}, startModeDraft?: () => void, outerClose?: () => void,
  { writable = true, locale = en } = {}) {
  const translations: ReadonlyMap<string, string> = new Map(Object.entries(locale))
  const presetSettings = createSnapshotStore({
    status: 'ready' as const, revision: 1, writable, value: {}, base: {}, user: {},
  })
  const store = createSnapshotStore<AgentPresetSectionState>({ status: 'ready', error: null,
    saving: false, settingsRevision: 1, rows: [{ id: 'standard', isDefault: true }, { id: 'mine', name: 'Mine', isDefault: false }],
    view: null, ...partial })
  const actions = { load: vi.fn(async () => {}), view: vi.fn(async () => {}), closeView: vi.fn(), makeDefault: vi.fn(async () => {}),
    close: vi.fn(), setChat: vi.fn(async () => {}), setLegacy: vi.fn(async () => {}) }
  const props: AgentPresetSectionProps = { ...actions,
    ...(startModeDraft === undefined ? {} : { startModeDraft }),
    usePanelInfo: unusedHook, useSessions: unusedHook, useSessionStatus: unusedHook, useSessionRetainInfo: unusedHook,
    useWorkspaces: unusedHook, useResource: unusedHook,
    ...allowAllAccess,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks(), ...themeHooks(),
    useAgentPresetSection: bindSnapshotSelector(store),
    usePresetSettings: bindSnapshotSelector(presetSettings),
    t: key => translations.get(key) ?? key }
  render(outerClose === undefined ? <AgentPresetSection {...props} />
    : <Modal open onClose={outerClose} title="Settings" closeLabel="Close"><AgentPresetSection {...props} /></Modal>)
  return { ...actions, store }
}
function rowFor(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-agent-preset-id="${id}"]`)
  if (row === null) throw new Error(`no card for ${id}`)
  return row
}
function openAdvancedSettings(locale = en) {
  const trigger = screen.getByRole('button', { name: locale.advancedSettings, expanded: false })
  trigger.focus()
  fireEvent.click(trigger)
  const panel = screen.getByRole('dialog', { name: locale.advancedSettings })
  return { trigger, panel }
}
function legacySwitch(panel: HTMLElement) {
  return within(panel).getByRole<HTMLButtonElement>('switch', { name: en.legacyEnabled, description: en.legacyHint })
}
it('offers Chat before Legacy in Advanced settings without changing the default or closing Settings', () => {
  const agent = { id: 'ptc', isDefault: true }
  const actions = view({ rows: [agent], chatEnabled: false, chatWritable: true, legacyEnabled: false }, vi.fn())
  const group = screen.getByRole('heading', { name: en.builtInGroup }).closest('section')!
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  const { panel } = openAdvancedSettings()
  const toggle = within(panel).getByRole('switch', { name: en.enableChat, description: en.chatHint, checked: false })
  expect(within(panel).getAllByRole('switch')).toEqual([toggle, legacySwitch(panel)])
  expect(document.activeElement).toBe(toggle)
  fireEvent.click(toggle)
  expect(actions.setChat).toHaveBeenCalledWith(true)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByText(en.presetChatName)).toBeNull()
  act(() => { actions.store.set({ ...actions.store.getSnapshot(), chatEnabled: true, rows: [agent, { id: 'chat', isDefault: false }] }) })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(within(group).getByRole('button', { name: `${en.setDefault}: ${en.presetChatName}` })).toBeTruthy()
  fireEvent.click(toggle)
  expect(actions.setChat).toHaveBeenLastCalledWith(false)
  act(() => { actions.store.set({ ...actions.store.getSnapshot(), chatEnabled: false, rows: [agent] }) })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByText(en.presetChatName)).toBeNull()
  expect(within(group).getByRole('button', { name: `${en.inUse}: ${en.presetAgentName}` })).toBeTruthy()
  expect(actions.setLegacy).not.toHaveBeenCalled()
  expect(actions.makeDefault).not.toHaveBeenCalled()
  expect(actions.close).not.toHaveBeenCalled()
})
it.each([en, zh, ja, es, fr, de, ru, pt])('explains why the default mode locks “$enableChat”', (locale) => {
  const actions = view({ rows: [{ id: 'chat', isDefault: true }, { id: 'ptc', isDefault: false }],
    chatEnabled: true, chatWritable: true }, undefined, undefined, { locale })
  const { panel } = openAdvancedSettings(locale)
  const toggle = within(panel).getByRole<HTMLButtonElement>('switch', {
    name: locale.enableChat, description: locale.chatDefaultHint, checked: true,
  })
  expect(toggle.disabled).toBe(true)
  fireEvent.click(toggle)
  expect(actions.setChat).not.toHaveBeenCalled()
  const rows = [{ id: 'chat', isDefault: false }, { id: 'ptc', isDefault: true }]
  act(() => { actions.store.set({ ...actions.store.getSnapshot(), rows }) })
  expect(toggle.disabled).toBe(false)
  expect(within(panel).getByRole('switch', { name: locale.enableChat, description: locale.chatHint })).toBe(toggle)
  expect(screen.queryByText(locale.chatDefaultHint)).toBeNull()
})
it('allows retrying Chat independently of the preset settings document', () => {
  const actions = view({ rows: [], chatEnabled: false, chatWritable: true, error: en.chatSaveError },
    undefined, undefined, { writable: false })
  expect(screen.getByRole('alert').textContent).toBe(en.chatSaveError)
  const { panel } = openAdvancedSettings()
  expect(within(panel).queryByRole('switch', { name: en.legacyEnabled })).toBeNull()
  fireEvent.click(within(panel).getByRole('switch', { name: en.enableChat }))
  expect(actions.setChat).toHaveBeenCalledWith(true)
})
it('keeps Legacy under Built-in and waits for the Host before updating the roster', () => {
  const actions = view({ rows: [
    { id: 'ptc', isDefault: true }, { id: 'chat', isDefault: false }, { id: 'mine', name: 'Mine', isDefault: false },
  ], legacyEnabled: false }, vi.fn())
  expect(screen.queryByRole('switch')).toBeNull()
  const { trigger, panel } = openAdvancedSettings()
  const toggle = legacySwitch(panel)
  expect(trigger.closest('section')).toBe(screen.getByRole('heading', { name: en.builtInGroup }).closest('section'))
  fireEvent.click(toggle)
  expect(actions.setLegacy).toHaveBeenCalledWith(true)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByText(en.presetStandardName)).toBeNull()
  const rows = [...actions.store.getSnapshot().rows, { id: 'standard', isDefault: false }]
  act(() => { actions.store.set({ ...actions.store.getSnapshot(), legacyEnabled: true, rows }) })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(screen.queryByText(en.presetMinimalName)).toBeNull()
  fireEvent.click(toggle)
  expect(actions.setLegacy).toHaveBeenLastCalledWith(false)
  fireEvent.click(trigger)
  expect(screen.queryByRole('switch')).toBeNull()
  for (const [id, name] of [['standard', en.presetStandardName], ['chat', en.presetChatName], ['mine', 'Mine']]) {
    const button = screen.getByRole<HTMLButtonElement>('button', { name: `${en.setDefault}: ${name}` })
    fireEvent.click(button)
    expect(actions.makeDefault).toHaveBeenLastCalledWith(id)
  }
})
it('keeps the Legacy switch reachable when only custom modes are visible', () => {
  view({ legacyEnabled: false, rows: [{ id: 'mine', name: 'Mine', isDefault: true }] })
  const { trigger, panel } = openAdvancedSettings()
  const toggle = legacySwitch(panel)
  expect(screen.getByRole('heading', { name: en.builtInGroup })).toBeTruthy()
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(trigger.getAttribute('aria-controls')).toBe(panel.id)
  fireEvent.pointerDown(toggle)
  expect(screen.getByRole('switch')).toBe(toggle)
  fireEvent.pointerDown(rowFor('mine'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})
it('keeps Tab on the switch and returns Escape to the advanced settings button before closing Settings', () => {
  const closeSettings = vi.fn()
  view({ legacyEnabled: true }, undefined, closeSettings)
  const { trigger, panel } = openAdvancedSettings()
  const toggle = legacySwitch(panel)
  expect(document.activeElement).toBe(toggle)
  fireEvent.keyDown(toggle, { key: 'Tab' })
  expect(document.activeElement).toBe(toggle)
  fireEvent.keyDown(toggle, { key: 'Escape' })
  expect(screen.queryByRole('switch')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(closeSettings).not.toHaveBeenCalled()
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(closeSettings).toHaveBeenCalledOnce()
})
it.each([
  { status: 'ready', saving: true, writable: true },
  { status: 'ready', saving: false, writable: false },
  { status: 'loading', saving: false, writable: true },
] as const)('prevents mode updates when %o', ({ status, saving, writable }) => {
  const actions = view({ legacyEnabled: false, chatEnabled: false, chatWritable: writable, saving, status },
    undefined, undefined, { writable })
  const card = screen.getByRole<HTMLButtonElement>('button', { name: `${en.setDefault}: Mine` })
  expect(card.disabled).toBe(true)
  fireEvent.click(card)
  expect(actions.makeDefault).not.toHaveBeenCalled()
  const { panel, trigger } = openAdvancedSettings()
  const chat = within(panel).getByRole<HTMLButtonElement>('switch', { name: en.enableChat })
  expect(chat.disabled).toBe(true)
  fireEvent.click(chat)
  expect(actions.setChat).not.toHaveBeenCalled()
  const toggle = legacySwitch(panel)
  expect(toggle.disabled).toBe(true)
  fireEvent.click(toggle)
  expect(actions.setLegacy).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(panel)
  fireEvent.keyDown(panel, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
})
it('keeps Legacy and default changes disabled until the roster and settings share a revision', () => {
  const actions = view({ legacyEnabled: false, settingsRevision: 0 })
  const card = screen.getByRole<HTMLButtonElement>('button', { name: `${en.setDefault}: Mine` })
  const toggle = legacySwitch(openAdvancedSettings().panel)
  expect(toggle.disabled).toBe(true)
  expect(card.disabled).toBe(true)
  act(() => { actions.store.set({ ...actions.store.getSnapshot(), settingsRevision: 1 }) })
  expect(toggle.disabled).toBe(false)
  expect(card.disabled).toBe(false)
})
it('waits for Chat preferences before replacing a built-in Chat default', () => {
  const rows = [{ id: 'chat', isDefault: true }, { id: 'ptc', isDefault: false }]
  const actions = view({ rows, chatEnabled: true, chatWritable: false })
  const card = screen.getByRole<HTMLButtonElement>('button', { name: `${en.setDefault}: ${en.presetAgentName}` })
  expect(card.disabled).toBe(true)
  fireEvent.click(card)
  expect(actions.makeDefault).not.toHaveBeenCalled()
  act(() => { actions.store.set({ ...actions.store.getSnapshot(), chatWritable: true }) })
  fireEvent.click(card)
  expect(actions.makeDefault).toHaveBeenCalledWith('ptc')
})
it.each(['ptc', 'minimal'])('keeps a named custom %s override selectable', (id) => {
  const actions = view({ rows: [{ id, name: 'My mode', isDefault: false }] })
  fireEvent.click(screen.getByRole('button', { name: `${en.setDefault}: My mode` }))
  expect(actions.makeDefault).toHaveBeenCalledWith(id)
})
it('reads the roster once and sets a default from the card body', async () => {
  const actions = view()
  expect(screen.queryByRole('button', { name: en.advancedSettings })).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: `${en.setDefault}: Mine` }))
  expect(actions.makeDefault).toHaveBeenCalledWith('mine')
  await waitFor(() =>{  expect(actions.load).toHaveBeenCalledOnce() })
  expect(screen.queryByRole('button', { name: /^Edit plugins/ })).toBeNull()
})
it('replaces the default preset group tag with its new-task default status', () => {
  view()
  const standard = rowFor('standard')
  expect(within(standard).queryByText(en.builtInGroup)).toBeNull()
  expect(within(standard).getByText(en.inUse)).toBeTruthy()
  expect(within(standard).queryByText(en.setDefault)).toBeNull()
  expect(within(rowFor('mine')).getByText(en.customGroup)).toBeTruthy()
})
it('omits an empty group instead of leaving a heading behind', () => {
  view({ rows: [{ id: 'standard', isDefault: true }] })
  expect(screen.getByRole('heading', { name: en.builtInGroup })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: en.customGroup })).toBeNull()
})
it('keeps the custom group and its mode creation entry while the roster has none', () => {
  view({ rows: [{ id: 'ptc', isDefault: true }] }, vi.fn())
  const group = screen.getByRole('heading', { name: en.customGroup }).closest('section')
  expect(group).not.toBeNull()
  expect(within(group!).queryByRole('list')).toBeNull()
  expect(within(group!).getByRole('button', { name: en.creatorDraft })).toBeTruthy()
})
it('launches an Agent Mode task from the entry and closes the settings dialog', () => {
  const launch = vi.fn()
  const actions = view({ rows: [{ id: 'ptc', isDefault: true }] }, launch)
  fireEvent.click(screen.getByRole('button', { name: en.creatorDraft }))
  expect(launch).toHaveBeenCalledOnce()
  expect(actions.close).toHaveBeenCalledOnce()
})
it('offers no mode creation entry without the conversation flow or the ptc preset', () => {
  view({ rows: [{ id: 'ptc', isDefault: true }] })
  expect(screen.queryByRole('button', { name: en.creatorDraft })).toBeNull()
  cleanup()
  view({}, vi.fn())
  expect(screen.queryByRole('button', { name: en.creatorDraft })).toBeNull()
})
it('disables the mode creation entry while a default is being saved', () => {
  const launch = vi.fn()
  view({ saving: true, rows: [{ id: 'ptc', isDefault: true }] }, launch)
  const button = screen.getByRole<HTMLButtonElement>('button', { name: en.creatorDraft })
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  expect(launch).not.toHaveBeenCalled()
})
it('reads a declared composition read-only from every card, broken ones included', () => {
  const actions = view({ rows: [{ id: 'standard', isDefault: true }, { id: 'broken', isDefault: false, broken: 'Missing plugin' }] })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(within(rowFor('standard')).getByRole('button', { name: `${en.view}: ${en.presetStandardName}` }))
  expect(actions.view).toHaveBeenCalledWith('standard')
  fireEvent.click(within(rowFor('broken')).getByRole('button', { name: `${en.view}: broken` }))
  expect(actions.view).toHaveBeenLastCalledWith('broken')
  expect(actions.makeDefault).not.toHaveBeenCalled()
})
it('shows the open composition under the preset display name, without copy, and closes it from the footer', () => {
  const actions = view({ view: { id: 'standard', title: 'standard', content: '- id: tool-fs\n  name: fs\n' } })
  const dialog = screen.getByRole('dialog', { name: `${en.view} · ${en.presetStandardName}` })
  expect(dialog.querySelector('pre')?.textContent).toBe('- id: tool-fs\n  name: fs\n')
  expect(within(dialog).queryByRole('textbox')).toBeNull()
  expect(dialog.querySelectorAll('p')).toHaveLength(0)
  fireEvent.click(within(dialog).getAllByRole('button', { name: en.close }).at(-1)!)
  expect(actions.closeView).toHaveBeenCalledOnce()
  cleanup()
  view({ view: { id: 'gone', title: 'Gone', content: '[]\n' } })
  expect(screen.getByRole('dialog', { name: `${en.view} · Gone` })).toBeTruthy()
})
it('keeps Escape inside the composition viewer when Settings is also open', () => {
  const closeSettings = vi.fn()
  const actions = view({}, undefined, closeSettings)
  const trigger = within(rowFor('standard')).getByRole('button', { name: `${en.view}: ${en.presetStandardName}` })
  trigger.focus()
  fireEvent.click(trigger)
  act(() => { actions.store.set({ ...actions.store.getSnapshot(), view: { id: 'standard', title: 'standard', content: '[]\n' } }) })
  const dialog = screen.getByRole('dialog', { name: `${en.view} · ${en.presetStandardName}` })
  const [header, footer] = within(dialog).getAllByRole('button', { name: en.close })
  expect(document.activeElement).toBe(footer)
  fireEvent.keyDown(footer!, { key: 'Tab' })
  expect(document.activeElement).toBe(header)
  fireEvent.keyDown(header!, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(footer)
  fireEvent.keyDown(footer!, { key: 'Escape' })
  expect(actions.closeView).toHaveBeenCalledOnce()
  expect(closeSettings).not.toHaveBeenCalled()
  expect(actions.close).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(trigger)
})
it('clears an open viewer when the settings section unmounts', () => {
  const actions = view({ view: { id: 'standard', title: 'standard', content: '[]\n' } })
  cleanup()
  expect(actions.closeView).toHaveBeenCalledOnce()
})
it('shows the shared error with the section introduction and keeps card diagnostics local', () => {
  const actions = view({ legacyEnabled: false, error: 'Roster stale', rows: [
    { id: 'broken', isDefault: false, broken: 'Missing plugin' },
    { id: 'mine', name: 'Mine', isDefault: false },
  ] })
  expect(screen.getAllByRole('alert').map(node => node.textContent)).toEqual(['Roster stale', 'Missing plugin'])
  expect(screen.getByText('Roster stale').parentElement).toBe(screen.getByText(en.sectionIntro).parentElement)
  fireEvent.click(screen.getByRole('button', { name: `${en.setDefault}: Mine` }))
  expect(actions.makeDefault).toHaveBeenCalledWith('mine')
})
it('keeps a broken card focusable for diagnostics and refuses to select it', () => {
  const actions = view({ rows: [{ id: 'broken', isDefault: false, broken: 'Missing plugin' }] })
  const card = screen.getByRole<HTMLButtonElement>('button', { name: 'Failed to load: broken' })
  expect(card.disabled).toBe(false)
  expect(card.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(card)
  expect(actions.makeDefault).not.toHaveBeenCalled()
})
it.each([
  ['standard', en.presetStandardName, 'How it works', 'Fix a bug'],
  ['ptc', en.presetAgentName, 'What the agent can do', 'Prepare a weekly report'],
  ['chat', en.presetChatName, 'What is included', 'Ask about something current'],
])('opens both help sections for %s without changing the default', (id, name, heading, exampleTitle) => {
  const actions = view({ rows: [{ id, isDefault: false }] })
  const trigger = within(rowFor(id)).getByRole('button', { name: `${en.modeExplanation}: ${name}` })
  trigger.focus()
  fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name })
  expect(within(dialog).getByRole('heading', { name: heading })).toBeTruthy()
  const usage = within(dialog).getByRole('tab', { name: en.howToUse })
  fireEvent.click(usage)
  expect(usage.getAttribute('aria-selected')).toBe('true')
  expect(within(dialog).getByRole('heading', { name: exampleTitle })).toBeTruthy()
  expect(within(dialog).getAllByText(en.guideExampleTask).length).toBeGreaterThan(0)
  fireEvent.click(within(dialog).getByRole('tab', { name: en.modeExplanation }))
  expect(within(dialog).getByRole('heading', { name: heading })).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: en.close }))
  expect(document.activeElement).toBe(trigger)
  fireEvent.click(within(rowFor(id)).getByRole('button', { name: `${en.howToUse}: ${name}` }))
  expect(within(screen.getByRole('dialog')).getByRole('tab', { name: en.howToUse }).getAttribute('aria-selected')).toBe('true')
  expect(actions.makeDefault).not.toHaveBeenCalled()
})
it('keeps keyboard focus in help and dismisses only the reader on Escape', () => {
  const closeSettings = vi.fn()
  const actions = view({}, undefined, closeSettings)
  const trigger = within(rowFor('standard')).getByRole('button', { name: `${en.modeExplanation}: ${en.presetStandardName}` })
  trigger.focus()
  fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name: en.presetStandardName })
  const details = within(dialog).getByRole('tab', { name: en.modeExplanation })
  const panel = within(dialog).getByRole('tabpanel', { name: en.modeExplanation })
  const close = within(dialog).getByRole('button', { name: en.close })
  expect(document.activeElement).toBe(details)
  expect(fireEvent.keyDown(details, { key: 'Tab' })).toBe(true)
  panel.focus()
  fireEvent.keyDown(panel, { key: 'Tab' })
  expect(document.activeElement).toBe(close)
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(panel)
  fireEvent.keyDown(panel, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: en.presetStandardName })).toBeNull()
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
  expect(document.activeElement).toBe(trigger)
  expect(closeSettings).not.toHaveBeenCalled()
  expect(actions.close).not.toHaveBeenCalled()
})
it('connects keyboard selection to the visible guide panel', () => {
  view()
  fireEvent.click(within(rowFor('standard')).getByRole('button', { name: `${en.modeExplanation}: ${en.presetStandardName}` }))
  const dialog = screen.getByRole('dialog')
  const details = within(dialog).getByRole('tab', { name: en.modeExplanation })
  const usage = within(dialog).getByRole('tab', { name: en.howToUse })
  expect(details.tabIndex).toBe(0)
  expect(usage.tabIndex).toBe(-1)
  fireEvent.keyDown(details, { key: 'ArrowRight' })
  const panel = within(dialog).getByRole('tabpanel', { name: en.howToUse })
  expect(panel.id).toBe(usage.getAttribute('aria-controls'))
  expect(document.activeElement).toBe(usage)
  expect(usage.getAttribute('aria-selected')).toBe('true')
  expect(details.tabIndex).toBe(-1)
  expect(usage.tabIndex).toBe(0)
  expect(within(dialog).queryByRole('tabpanel', { name: en.modeExplanation })).toBeNull()
})
it('does not attach built-in claims to named or unknown presets', () => {
  view({ rows: [{ id: 'ptc', name: 'My workflow', isDefault: false }, { id: 'third-party', isDefault: false }] })
  expect(screen.queryByRole('button', { name: new RegExp(en.modeExplanation) })).toBeNull()
  expect(screen.queryByRole('button', { name: new RegExp(en.howToUse) })).toBeNull()
})
it('leaves help usable while a default is being saved', () => {
  const actions = view({ saving: true })
  fireEvent.click(within(rowFor('standard')).getByRole('button', { name: `${en.howToUse}: ${en.presetStandardName}` }))
  expect(screen.getByRole('dialog', { name: en.presetStandardName })).toBeTruthy()
  expect(actions.makeDefault).not.toHaveBeenCalled()
})
it('closes help even when the browser reports no previously focused element', () => {
  const descriptor: TypedPropertyDescriptor<Element | null> = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!
  const readActiveElement = descriptor.get!.bind(document)
  // Only the initial unfocused body is absent; modal controls must observe subsequent focus.
  const activeElement = vi.spyOn(document, 'activeElement', 'get').mockImplementation(() => {
    const focused = readActiveElement()
    return focused === document.body ? null : focused
  })
  try {
    view()
    fireEvent.click(within(rowFor('standard')).getByRole('button', { name: `${en.modeExplanation}: ${en.presetStandardName}` }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally {
    activeElement.mockRestore()
  }
})
it.each([false, true])('only offers a description tooltip when the card clips it: %s', (overflow) => {
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(overflow ? 400 : 80)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(80)
  const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect')
  vi.useFakeTimers()
  view({ rows: [{ id: 'mine', isDefault: false, description: 'Preset description' }] })
  fireEvent.pointerEnter(screen.getByText('Preset description'))
  act(() => { vi.advanceTimersByTime(400) })
  expect(screen.queryByRole('tooltip')?.textContent ?? null).toBe(overflow ? 'Preset description' : null)
  cleanup()
  expect(disconnect).toHaveBeenCalledTimes(overflow ? 2 : 1)
})
it('renders descriptions and allows selection without resize observation', () => {
  vi.stubGlobal('ResizeObserver', undefined)
  const actions = view({ rows: [{ id: 'mine', name: 'Mine', isDefault: false, description: 'Preset description' }] })
  expect(screen.getByText('Preset description')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: `${en.setDefault}: Mine` }))
  expect(actions.makeDefault).toHaveBeenCalledWith('mine')
})
