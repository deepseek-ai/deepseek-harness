// @vitest-environment jsdom
/** Tabs show loading, failure and the embedded Chat; titles follow the child; the root overlay renders notices and dialogs. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { MessageId } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { en as commonEn } from '../../../client/locale/src/locales/en.ts'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { SidechatArchiveConfirm, SidechatNotice, SidechatRenameTarget } from '../src/client/control.ts'
import { SIDECHAT_SHORTCUT_ID, SidechatGuideArtwork, SidechatGuideEntry } from '../src/client/guide.tsx'
import {
  SidechatConversation, SidechatInsertAction, SidechatSelectionAction, SidechatTab, SidechatTitle, SidechatToast,
} from '../src/client/views.tsx'
import { en } from '../src/client/locales.ts'

const viewsCss = readFileSync(resolve(import.meta.dirname, '../src/client/views.module.css'), 'utf8')

afterEach(cleanup)
const t = makeTranslate({ ...commonEn, ...en })
const CHILD = 'child' as SessionId

it('shows loading and failure feedback before binding the retained child around the Conversation', () => {
  const reference = { id: 'child' }
  const received = vi.fn()
  let resource: { status: string; value: unknown } = { status: 'loading', value: undefined }
  const props: Partial<Parameters<typeof SidechatTab>[0]> = {
    t,
    useTabInfo: () => ({ tab: { contentId: 'resource' } }) as never,
    useResource: () => resource as never,
    SessionProvider: ({ session, children }) => { received(session); return <>{children}</> },
    renderSlot: () => <span>Child conversation</span>,
  }
  const view = render(<SidechatTab {...props as Parameters<typeof SidechatTab>[0]} />)
  expect(view.getByRole('status').textContent).toBe(en.loading)
  resource = { status: 'failed', value: undefined }
  view.rerender(<SidechatTab {...props as Parameters<typeof SidechatTab>[0]} />)
  expect(view.getByRole('alert').textContent).toBe(en.openFailed)
  resource = { status: 'live', value: reference }
  view.rerender(<SidechatTab {...props as Parameters<typeof SidechatTab>[0]} />)
  expect(view.getByText('Child conversation')).toBeDefined()
  expect(received).toHaveBeenCalledWith(reference)
})

it('paints the base ground and isolates the tab stacking context so a floating panel keeps its resize corner above the composer', () => {
  const rootRule = /(?:^|\})\s*\.root\s*\{(?<body>[^}]*)\}/.exec(viewsCss)?.groups?.['body']
  expect(rootRule).toContain('background: var(--dsw-alias-bg-base);')
  expect(rootRule).toContain('isolation: isolate;')
})

interface ContentInput {
  variant: string
  phase: string
  hero: boolean
  onWorkspaceSelected: (id: string, adopt: () => void) => Promise<void>
}
type RenderView = (props: { renderSlot: (name: string, owner: object) => ReactNode }) => ReactNode
interface ContentOptions { slots: { views: RenderView } }

it('renders the embedded Chat content directly in the active phase without a Hero', async () => {
  const inputs: ContentInput[] = []
  const renderFactorySlot = (_name: string, input: ContentInput, options: ContentOptions): ReactNode => {
    inputs.push(input)
    return options.slots.views({ renderSlot: (name, owner) => <span>{name}:{JSON.stringify(owner)}</span> })
  }
  const props: Partial<Parameters<typeof SidechatConversation>[0]> = {
    renderFactorySlot: renderFactorySlot as never,
  }
  render(<SidechatConversation {...props as Parameters<typeof SidechatConversation>[0]} />)
  expect(inputs.map(({ onWorkspaceSelected: _pick, ...rest }) => rest)).toEqual([{ variant: 'embedded', phase: 'active', hero: false }])
  expect(document.body.textContent).toBe('conversation.session:{"view":"chat"}')
  // The Hero never shows, so a Workspace pick has nothing to adopt.
  const adopt = vi.fn()
  await inputs[0]!.onWorkspaceSelected('workspace', adopt)
  expect(adopt).not.toHaveBeenCalled()
})

it('offers the assistant reply insertion control only for eligible side replies and shows transient confirmation', () => {
  vi.useFakeTimers()
  try {
    const msgId = 'msg-1' as MessageId
    const insertIntoMain = vi.fn(() => true)
    const makeSnapshot = (
      blocks: readonly { kind: string; text?: string }[],
      replySeq = 20,
      replyAnchorSeq = replySeq + 0.1,
    ) => ({
      nodes: {
        values: () => [
          { kind: 'user', anchorSeq: 1 },
          { kind: 'inherited-history', anchorSeq: 10 },
          { kind: 'turn-tail', anchorSeq: 12, data: {} },
          { kind: 'turn-tail', anchorSeq: 15, data: { closing: { finalNode: { messageId: 'other', seq: 14 }, blocks: [{ kind: 'text', text: 'skip' }] } } },
          { kind: 'turn-tail', anchorSeq: replyAnchorSeq, data: { closing: { finalNode: { messageId: msgId, seq: replySeq }, blocks } } },
        ],
      },
    })
    const makeProps = (
      byId: Record<string, unknown>,
      archived: readonly SessionId[],
      blocks: readonly { kind: string; text?: string }[],
      replySeq = 20,
      replyAnchorSeq = replySeq + 0.1,
    ): Parameters<typeof SidechatInsertAction>[0] => {
      const base: Partial<Parameters<typeof SidechatInsertAction>[0]> = {
        sessionId: CHILD,
        messageId: msgId,
        t,
        useSessions: select => select({ byId } as never),
        useWorkspaces: select => select({ archivedSessionIds: archived } as never),
        useChat: select => select(makeSnapshot(blocks, replySeq, replyAnchorSeq) as never),
        insertIntoMain,
      }
      return base as Parameters<typeof SidechatInsertAction>[0]
    }

    // Non-side Session, missing parent, archived parent, or non-text reply renders nothing.
    const view = render(<SidechatInsertAction {...makeProps({ [CHILD]: { id: CHILD } }, [], [{ kind: 'text', text: 'Hi' }])} />)
    expect(view.container.textContent).toBe('')
    view.rerender(<SidechatInsertAction {...makeProps({ [CHILD]: { id: CHILD, origin: 'side', parentId: 'main' } }, [], [{ kind: 'text', text: 'Hi' }])} />)
    expect(view.container.textContent).toBe('')
    view.rerender(<SidechatInsertAction {...makeProps(
      { [CHILD]: { id: CHILD, origin: 'side', parentId: 'main' }, main: { id: 'main' } },
      ['main' as SessionId],
      [{ kind: 'text', text: 'Hi' }],
    )} />)
    expect(view.container.textContent).toBe('')
    view.rerender(<SidechatInsertAction {...makeProps(
      { [CHILD]: { id: CHILD, origin: 'side', parentId: 'main' }, main: { id: 'main' } },
      [],
      [{ kind: 'reasoning', text: 'think' }, { kind: 'text', text: '   ' }],
    )} />)
    expect(view.container.textContent).toBe('')
    // Unmatched messageId or inherited reply at/above the divider (`finalNode.seq <= dividerSeq`, even when an
    // open-turn fork synthetic `turn-tail.anchorSeq` lands past `dividerSeq`) renders nothing.
    view.rerender(<SidechatInsertAction {...{
      ...makeProps({ [CHILD]: { id: CHILD, origin: 'side', parentId: 'main' }, main: { id: 'main' } }, [], [{ kind: 'text', text: 'Hi' }]),
      messageId: 'missing' as MessageId,
    }} />)
    expect(view.container.textContent).toBe('')
    view.rerender(<SidechatInsertAction {...makeProps(
      { [CHILD]: { id: CHILD, origin: 'side', parentId: 'main' }, main: { id: 'main' } },
      [],
      [{ kind: 'text', text: 'Inherited reply' }],
      9,
      10.1,
    )} />)
    expect(view.container.textContent).toBe('')

    // Eligible reply: rejected insertion keeps idle label; accepted insertion shows checkmark for 1500ms and resets.
    insertIntoMain.mockReturnValueOnce(false)
    view.rerender(<SidechatInsertAction {...makeProps(
      { [CHILD]: { id: CHILD, origin: 'side', parentId: 'main' }, main: { id: 'main' } },
      [],
      [{ kind: 'reasoning', text: 'think' }, { kind: 'text', text: '  Side conclusion  ' }],
    )} />)
    const idle = view.getByRole('button', { name: en['action.insertToMain'] })
    expect(idle.querySelector('svg')!.getAttribute('data-icon')).toBe('dsw-icon-quote-outline-regular')
    fireEvent.click(idle)
    expect(insertIntoMain).toHaveBeenCalledExactlyOnceWith(CHILD, 'Side conclusion')
    expect(view.getByRole('button', { name: en['action.insertToMain'] })).toBeDefined()

    fireEvent.click(view.getByRole('button', { name: en['action.insertToMain'] }))
    // A second click while confirmed resets the pending timer cleanly.
    fireEvent.click(view.getByRole('button', { name: en['action.insertedToMain'] }))
    expect(view.getByRole('button', { name: en['action.insertedToMain'] }).querySelector('svg')!.getAttribute('data-icon'))
      .toBe('dsw-icon-check-outline-regular')
    act(() => { vi.advanceTimersByTime(1500) })
    expect(view.getByRole('button', { name: en['action.insertToMain'] })).toBeDefined()

    // Unmounting while confirmed clears the timer cleanly.
    fireEvent.click(view.getByRole('button', { name: en['action.insertToMain'] }))
    view.unmount()
  } finally {
    vi.useRealTimers()
  }
})

it('renders the floating selection action only in main conversations and clears selection only after an accepted fork', () => {
  const forkWithQuote = vi.fn(() => true)
  const readText = vi.fn((): string | null => 'Selected main text')
  const clearSelection = vi.fn()
  const dismiss = vi.fn()
  const makeProps = (origin?: 'side' | 'subagent'): Parameters<typeof SidechatSelectionAction>[0] => {
    const base: Partial<Parameters<typeof SidechatSelectionAction>[0]> = {
      sessionId: 'main' as SessionId,
      readText,
      clearSelection,
      dismiss,
      t,
      useSessions: select => select({ byId: { main: { id: 'main', ...(origin === undefined ? {} : { origin }) } } } as never),
      forkWithQuote,
    }
    return base as Parameters<typeof SidechatSelectionAction>[0]
  }

  // Hidden inside side and subagent conversations.
  const view = render(<SidechatSelectionAction {...makeProps('side')} />)
  expect(view.queryByRole('button')).toBeNull()
  view.rerender(<SidechatSelectionAction {...makeProps('subagent')} />)
  expect(view.queryByRole('button')).toBeNull()

  // Shown in a main conversation; preserves browser selection on pointerDown.
  view.rerender(<SidechatSelectionAction {...makeProps()} />)
  const button = view.getByRole('button', { name: en.title })
  const down = new Event('pointerdown', { bubbles: true, cancelable: true })
  button.dispatchEvent(down)
  expect(down.defaultPrevented).toBe(true)

  // Invalidated DOM selection dismisses without forking.
  readText.mockReturnValueOnce(null)
  fireEvent.click(button)
  expect(forkWithQuote).not.toHaveBeenCalled()
  expect(clearSelection).not.toHaveBeenCalled()
  expect(dismiss).toHaveBeenCalledOnce()
  dismiss.mockClear()

  // Refused fork leaves selection intact; accepted fork clears selection and dismisses.
  forkWithQuote.mockReturnValueOnce(false)
  fireEvent.click(button)
  expect(forkWithQuote).toHaveBeenCalledExactlyOnceWith('main', 'Selected main text')
  expect(clearSelection).not.toHaveBeenCalled()
  expect(dismiss).not.toHaveBeenCalled()

  fireEvent.click(button)
  expect(forkWithQuote).toHaveBeenCalledTimes(2)
  expect(clearSelection).toHaveBeenCalledOnce()
  expect(dismiss).toHaveBeenCalledOnce()
})

it.each([
  {
    address: 'dsh-resource://sidechat/session/child',
    title: 'Live title',
    byId: { child: { displayTitle: 'Live title', running: false } },
    statuses: new Map(),
    expectedIcon: 'dsw-icon-queue-outline-regular',
    expectedState: undefined,
  },
  {
    address: 'dsh-resource://sidechat/session/child',
    title: 'Running from list',
    byId: { child: { displayTitle: 'Running from list', running: true } },
    statuses: new Map(),
    expectedIcon: undefined,
    expectedState: 'ongoing',
  },
  {
    address: 'dsh-resource://sidechat/session/child',
    title: 'Waiting for approval',
    byId: { child: { displayTitle: 'Waiting for approval', running: true } },
    statuses: new Map([[CHILD, { running: true, pendingInteraction: { kind: 'approval' } } as never]]),
    expectedIcon: undefined,
    expectedState: 'warning',
  },
  {
    address: 'dsh-resource://sidechat/session/child',
    title: en.title,
    byId: {},
    statuses: new Map(),
    expectedIcon: 'dsw-icon-queue-outline-regular',
    expectedState: undefined,
  },
  {
    address: 'https://example.test',
    title: en.title,
    byId: {},
    statuses: new Map(),
    expectedIcon: 'dsw-icon-queue-outline-regular',
    expectedState: undefined,
  },
])('shows the child display title behind its live status mark or chat glyph, with the localized type title as fallback: $title', ({
  address, title, byId, statuses, expectedIcon, expectedState,
}) => {
  const props: Partial<Parameters<typeof SidechatTitle>[0]> = {
    t,
    useTabInfo: () => ({ tab: { contentId: address, title: 'Stored title' } }) as never,
    useSessions: selector => selector({ byId } as never),
    useSessionStatus: selector => selector(statuses),
  }
  const view = render(<SidechatTitle {...props as Parameters<typeof SidechatTitle>[0]} />)
  expect(view.container.textContent).toBe(title)
  if (expectedIcon !== undefined) {
    expect(view.container.querySelector('svg')!.getAttribute('data-icon')).toBe(expectedIcon)
  } else {
    expect(view.container.querySelector('[data-state]')!.getAttribute('data-state')).toBe(expectedState)
  }
})

function overlayProps(overrides: {
  notice?: SidechatNotice | null
  renameTarget?: SidechatRenameTarget | null
  archiveConfirm?: SidechatArchiveConfirm | null
  dismiss?: () => void
  undoArchive?: (id: SessionId) => void
  rename?: (id: SessionId, title: string) => Promise<void>
  closeRename?: () => void
  stopAndArchive?: (id: SessionId) => Promise<void>
  closeArchiveConfirm?: () => void
} = {}): Parameters<typeof SidechatToast>[0] {
  const base: Partial<Parameters<typeof SidechatToast>[0]> = {
    t,
    useNotice: selector => selector(overrides.notice ?? null),
    useRenameTarget: selector => selector(overrides.renameTarget ?? null),
    useArchiveConfirm: selector => selector(overrides.archiveConfirm ?? null),
    dismiss: overrides.dismiss ?? vi.fn(),
    undoArchive: overrides.undoArchive ?? vi.fn(),
    rename: overrides.rename ?? vi.fn(() => Promise.resolve()),
    closeRename: overrides.closeRename ?? vi.fn(),
    stopAndArchive: overrides.stopAndArchive ?? vi.fn(() => Promise.resolve()),
    closeArchiveConfirm: overrides.closeArchiveConfirm ?? vi.fn(),
  }
  return base as Parameters<typeof SidechatToast>[0]
}

it('renders plain and Undo archive notices without a sidebar-filter button', () => {
  const dismiss = vi.fn()
  const undoArchive = vi.fn()
  const view = render(<SidechatToast {...overlayProps()} />)
  expect(view.container.textContent).toBe('')

  view.rerender(<SidechatToast {...overlayProps({ notice: { serial: 1, key: 'createFailed' }, dismiss })} />)
  expect(document.body.textContent).toContain(en.createFailed)

  view.rerender(<SidechatToast {...overlayProps({
    notice: { serial: 2, key: 'archived', tone: 'success', holdMs: 6000, undoSessionId: CHILD, reopenIn: ['main' as SessionId] },
    dismiss,
    undoArchive,
  })} />)
  const alert = within(document.body).getByRole('alert')
  expect(alert.textContent).toBe('Side conversation archived. Undo')
  fireEvent.click(within(alert).getByRole('button', { name: 'Undo' }))
  expect(dismiss).toHaveBeenCalledOnce()
  expect(undoArchive).toHaveBeenCalledExactlyOnceWith(CHILD, ['main'])
})

it('validates, guards IME composition, submits, and surfaces failures in the rename modal', async () => {
  let pending = Promise.withResolvers<undefined>()
  const rename = vi.fn(() => pending.promise)
  const closeRename = vi.fn()
  render(<SidechatToast {...overlayProps({
    renameTarget: { sessionId: CHILD, title: 'Initial' },
    rename,
    closeRename,
  })} />)

  const dialog = within(document.body).getByRole('dialog', { name: en['rename.title'] })
  const input = within(dialog).getByLabelText(en['rename.field']) as HTMLInputElement
  const select = vi.spyOn(input, 'select')
  fireEvent.focus(input)
  expect(select).toHaveBeenCalledOnce()

  // Blank draft disables submission and ignores Enter.
  fireEvent.change(input, { target: { value: '   ' } })
  const saveButton = within(dialog).getByRole('button', { name: en['menu.rename'] })
  expect((saveButton as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(saveButton)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(rename).not.toHaveBeenCalled()

  // IME composition Enter does not submit; non-Enter keys do nothing.
  fireEvent.change(input, { target: { value: '  Trimmed  ' } })
  fireEvent.compositionStart(input)
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.compositionEnd(input)
  fireEvent.keyDown(input, { key: 'a' })
  expect(rename).not.toHaveBeenCalled()

  // Submitting disables Escape/close while in flight; an Error rejection renders in role=alert.
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(rename).toHaveBeenCalledExactlyOnceWith(CHILD, 'Trimmed')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(closeRename).not.toHaveBeenCalled()
  await act(async () => { pending.reject(new Error('Bad name')); await pending.promise.catch(() => {}) })
  expect(within(dialog).getByRole('alert').textContent).toBe('Bad name')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(closeRename).toHaveBeenCalledOnce()

  // Editing clears the alert; a non-Error rejection renders String(reason); success closes the modal.
  fireEvent.change(input, { target: { value: 'Second' } })
  expect(within(dialog).queryByRole('alert')).toBeNull()
  pending = Promise.withResolvers<undefined>()
  fireEvent.click(saveButton)
  await act(async () => { pending.reject('string failure'); await pending.promise.catch(() => {}) })
  expect(within(dialog).getByRole('alert').textContent).toBe('string failure')

  pending = Promise.withResolvers<undefined>()
  fireEvent.click(saveButton)
  await act(async () => { pending.resolve(undefined); await pending.promise })
  expect(closeRename).toHaveBeenCalledTimes(2)
})

it('lists every activity family, guards in-flight dismissal, and handles errors in the stop-and-archive modal', async () => {
  let pending = Promise.withResolvers<undefined>()
  const stopAndArchive = vi.fn(() => pending.promise)
  const closeArchiveConfirm = vi.fn()
  const activity = [
    { kind: 'turn' as never },
    { kind: 'subagent' as never, items: [{ id: 's1', label: 'Researcher' }] },
    { kind: 'subagent' as never, items: [{ id: 's1' }, { id: 's2', label: 'Writer' }] },
    { kind: 'job' as never, items: [{ id: 'j1', label: 'Build' }] },
    { kind: 'schedule' as never, items: [{ id: 'c1', label: 'Hourly' }, { id: 'c2', label: 'Daily' }] },
    { kind: 'custom' as never },
  ]
  render(<SidechatToast {...overlayProps({
    archiveConfirm: { sessionId: CHILD, displayTitle: 'Active side', activity },
    stopAndArchive,
    closeArchiveConfirm,
  })} />)

  const dialog = within(document.body).getByRole('dialog', { name: en['archive.confirm.title'] })
  const items = within(within(dialog).getByRole('list', { name: en['archive.confirm.activity'] }))
    .getAllByRole('listitem')
    .map(node => node.textContent)
  expect(items).toEqual([
    'The turn in progress',
    '1 running subagent: Researcher',
    '2 running subagents: s1, Writer',
    '1 background job: Build',
    '2 scheduled reminders: Hourly, Daily',
    '0 other items of work (custom)',
  ])

  const confirm = within(dialog).getByRole('button', { name: en['archive.confirm.action'] })
  fireEvent.click(confirm)
  expect(stopAndArchive).toHaveBeenCalledExactlyOnceWith(CHILD)
  expect(within(dialog).getByRole('status').textContent).toBe(en['archive.confirm.pending'])
  // Escape is ignored while stopping is in flight.
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(closeArchiveConfirm).not.toHaveBeenCalled()

  await act(async () => { pending.reject(new Error('Could not stop')); await pending.promise.catch(() => {}) })
  expect(within(dialog).getByRole('alert').textContent).toBe('Could not stop')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(closeArchiveConfirm).toHaveBeenCalledOnce()

  pending = Promise.withResolvers<undefined>()
  fireEvent.click(confirm)
  await act(async () => { pending.reject('plain stop failure'); await pending.promise.catch(() => {}) })
  expect(within(dialog).getByRole('alert').textContent).toBe('plain stop failure')

  pending = Promise.withResolvers<undefined>()
  fireEvent.click(confirm)
  await act(async () => { pending.resolve(undefined); await pending.promise })
  expect(closeArchiveConfirm).toHaveBeenCalledTimes(2)
})

it('renders the Start page entry card and blue artwork with or without descriptions and bound shortcuts', () => {
  const artworkDefault = render(<SidechatGuideArtwork />)
  const defaultSvg = artworkDefault.container.querySelector('svg')!
  expect(defaultSvg.getAttribute('width')).toBe('36')
  expect(defaultSvg.getAttribute('height')).toBe('36')
  expect(defaultSvg.querySelector('path')!.getAttribute('stroke')).toBe('#708FF8')
  artworkDefault.unmount()

  const openFromGuide = vi.fn()
  const shortcutEntry: ShortcutCatalogEntry = {
    id: SIDECHAT_SHORTCUT_ID,
    label: en.title,
    aliases: ['side'],
    keys: ['⌥', '⌘', 'S'],
    aria: 'Alt+Meta+S',
    binding: null,
    modified: false,
    conflicts: [],
    issue: null,
  }
  const makeGuideProps = (options: {
    description?: string
    shortcuts: readonly ShortcutCatalogEntry[]
  }): Parameters<typeof SidechatGuideEntry>[0] => {
    const base: Partial<Parameters<typeof SidechatGuideEntry>[0]> = {
      sessionId: 'main' as SessionId,
      entryId: 'new',
      kind: 'sidechat',
      title: en.title,
      ...(options.description === undefined ? {} : { description: options.description }),
      useTabInfo: () => ({ tab: { id: 'tab-guide' } }) as never,
      useShortcuts: select => select(options.shortcuts),
      openFromGuide,
    }
    return base as Parameters<typeof SidechatGuideEntry>[0]
  }

  const view = render(<SidechatGuideEntry {...makeGuideProps({
    description: en['guide.description'],
    shortcuts: [shortcutEntry],
  })} />)
  const button = view.getByRole('button')
  expect(button.getAttribute('data-sidebar-right-guide-entry')).toBe('sidechat')
  expect(button.getAttribute('aria-keyshortcuts')).toBe('Alt+Meta+S')
  expect(button.textContent).toContain(en.title)
  expect(button.textContent).toContain(en['guide.description'])
  expect(button.querySelector('svg')!.getAttribute('width')).toBe('26')
  expect(button.querySelectorAll('kbd').length).toBe(3)
  fireEvent.click(button)
  expect(openFromGuide).toHaveBeenCalledExactlyOnceWith('main', { replaceTab: 'tab-guide' })

  openFromGuide.mockClear()
  view.rerender(<SidechatGuideEntry {...makeGuideProps({
    shortcuts: [{ ...shortcutEntry, keys: [], aria: undefined }],
  })} />)
  const compact = view.getByRole('button')
  expect(compact.getAttribute('aria-keyshortcuts')).toBeNull()
  expect(compact.textContent).toBe(en.title)
  expect(compact.querySelector('svg')!.getAttribute('width')).toBe('22')
  expect(compact.querySelectorAll('kbd').length).toBe(0)
  fireEvent.click(compact)
  expect(openFromGuide).toHaveBeenCalledExactlyOnceWith('main', { replaceTab: 'tab-guide' })

  view.rerender(<SidechatGuideEntry {...makeGuideProps({
    shortcuts: [],
  })} />)
  expect(view.getByRole('button').querySelectorAll('kbd').length).toBe(0)
})
