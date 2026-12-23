// @vitest-environment jsdom
import { allowAllAccess, contextMenuHook, makeTranslate, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { act, cleanup, createEvent, fireEvent, render, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { EnvironmentId, WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { GlobalStandardProps, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspacePickerInput } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { ImportToast, type ImportFailureNotice } from '../src/client/ImportToast.tsx'
import { ImportSessionsRow } from '../src/client/ImportSessions.tsx'
import type {
  DeepseekChatImportAccount, DeepseekChatImportAccountSource, DeepseekChatImportOutcome, ImportSessionsRowProps,
} from '../src/client/ImportSessions.tsx'
import type { ImportProgress } from '../src/client/upload.ts'
import { en } from '../src/client/locales.ts'
import type { DeepseekChatImportResult } from '../src/types.ts'

const unused = (): never => { throw new Error('the import row reads no other Session hooks') }
const W1 = 'w1' as WorkspaceId
const W2 = 'w2' as WorkspaceId
const sid = (id: string) => id as SessionId

/** Selector hook over one fixed snapshot, as the renderer binds a standard source. */
function hook<T>(snapshot: T) {
  return function select<S>(selector: (state: T) => S): S { return selector(snapshot) }
}

const view = (id: string, title: string, sessionIds: SessionId[]) => ({
  workspaceId: id as WorkspaceId, defaultEnvironmentId: `env-${id}` as EnvironmentId, title, path: `/home/a/${title}`, sessionIds,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const workspaces: WorkspaceSnapshot = {
  items: [view('w1', 'project-one', [sid('s-current')]), view('w2', 'project-two', []), view('w3', 'default-workspace', [sid('s-default')])],
  archivedSessionIds: [], pinnedSessionIds: [],
  deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
}

function sessions(current: string): SessionListState {
  const summary = (id: string, mainView: boolean): SessionSummary => ({
    id: sid(id), displayTitle: id, running: false, blank: false, updatedAt: 1, retainedBy: mainView ? { mainView: 1 } : {},
  })
  return { ids: [sid('other'), sid(current)], byId: { [sid('other')]: summary('other', false), [sid(current)]: summary(current, true) }, phase: 'ready', projectionsBySession: {} }
}

const RESULT: DeepseekChatImportResult = {
  workspaceId: W2, workspacePath: '/home/a/project-two', sessionIds: ['s1', 's2'],
  conversationCount: 4, omittedByLimit: 1, skipped: [{ conversationId: 'c4', title: null, reason: 'conversation has no messages' }],
}

type ImportArchive = ImportSessionsRowProps['importArchive']
type ImportAccount = ImportSessionsRowProps['importAccount']

/** A value the test changes while the row is mounted, read through a selector hook as the renderer binds an injected source. */
function observable<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  return {
    set: (next: T) => {
      value = next
      for (const listener of listeners) listener()
    },
    use: <S,>(selector: (state: T) => S): S => selector(useSyncExternalStore(subscribe, () => value)),
  }
}

const ADA: DeepseekChatImportAccount = { name: 'Ada', contact: '138****0000', avatarUrl: null }

interface BenchOptions {
  allowed?: boolean
  current?: string
  importArchive?: ImportArchive
  importAccount?: ImportAccount
  /** Account source state; the import is not offered unless a test says so. */
  account?: Partial<DeepseekChatImportAccountSource>
  loadAccount?: () => Promise<DeepseekChatImportAccount | null>
  readHostLimits?: () => Promise<number | null>
}

function bench(options: BenchOptions = {}) {
  let picker: WorkspacePickerInput | undefined
  const renderFactorySlot: PropsRenderFactories['renderFactorySlot'] = (name, input) => {
    if (name !== 'workspace.picker') throw new Error(`Unexpected Factory: ${name}`)
    const occurrence = input as WorkspacePickerInput
    picker = occurrence
    return occurrence.open ? <div role="menu" aria-label="workspace menu" /> : null
  }
  const useRemoteAccess = vi.fn((_action: string) => options.allowed ?? true)
  const standard: GlobalStandardProps = {
    useSessions: hook(sessions(options.current ?? 's-current')),
    useSessionStatus: unused, useSessionRetainInfo: unused, usePanelInfo: unused, useResource: unused,
    useContextMenu: contextMenuHook(), ...responsiveHooks(), ...themeHooks(), useWorkspaces: hook(workspaces),
    ...allowAllAccess, useRemoteAccess,
  }
  const importArchive = options.importArchive ?? vi.fn<ImportArchive>()
  const importAccount = options.importAccount ?? vi.fn<ImportAccount>()
  const accountSource = observable<DeepseekChatImportAccountSource>({
    offered: false, signedIn: false, canSignIn: false, revision: 0, ...options.account,
  })
  const loadAccount = vi.fn(options.loadAccount ?? (() => Promise.resolve(ADA)))
  const signIn = vi.fn()
  const readHostLimits = vi.fn(options.readHostLimits ?? (() => Promise.resolve<number | null>(1000)))
  // The common vocabulary supplies the default Workspace's name, as the lookup chain does in the application.
  const t = makeTranslate(en, { 'workspace.defaultName': 'Default workspace' })
  const failure = observable<ImportFailureNotice | null>(null)
  let sequence = 0
  const reportError = (text: string) => { failure.set({ text, sequence: ++sequence }) }
  const props: ImportSessionsRowProps = {
    ...standard, importArchive, importAccount, loadAccount, signIn, reportError, readHostLimits, renderFactorySlot, t,
    useAccountSource: accountSource.use, formatTime: time => `time ${time}`,
  }
  const rendered = render(<>
    <ImportSessionsRow {...props} />
    <ImportToast {...standard} useImportFailure={failure.use} dismiss={() => { failure.set(null) }} />
  </>)
  return {
    view: rendered, useRemoteAccess, importArchive, importAccount, loadAccount, signIn, readHostLimits,
    setAccount: (next: Partial<DeepseekChatImportAccountSource>) => {
      act(() => { accountSource.set({ offered: true, signedIn: false, canSignIn: true, revision: 0, ...next }) })
    },
    picker: () => {
      if (picker === undefined) throw new Error('workspace picker not rendered')
      return picker
    },
  }
}

/** Click the row's action and scope later queries to the dialog, whose primary action shares the row action's name. */
async function open(view: ReturnType<typeof render>) {
  // The dialog appears once the row's question to the Host has settled.
  await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Import' })) })
  return within(view.getByRole('dialog', { name: 'Import DeepSeek chats' }))
}

/** Queries scoped to the import dialog. */
type Dialog = Awaited<ReturnType<typeof open>>

const archive = (name = 'deepseek_data-2026-11-11.zip', type = 'application/zip') => new File([new Uint8Array(2048)], name, { type })

function choose(view: ReturnType<typeof render>, file = archive()) {
  const input = view.getByLabelText('Export file') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  return file
}

/** Leave `target` for `to` with a dragged file; jsdom has no DragEvent, so the related target is defined on the generic event. */
function dragLeave(target: HTMLElement, to: Element) {
  const event = createEvent.dragLeave(target, { dataTransfer: { types: ['Files'], files: [] } })
  Object.defineProperty(event, 'relatedTarget', { value: to })
  fireEvent(target, event)
}

/** The note shown before an import starts. */
const ONE_TIME_NOTE = 'The import runs once. Later chats on the DeepSeek website are not synced automatically.'
/** The note's second line: the import limit and the duplicate-import warning share it. */
const LIMIT_NOTE = 'Each import takes the most recently updated conversations, up to a limit of 1000. Importing again can create duplicate sessions.'

/** The level of one result line, read from its class. */
function summaryLevel(line: Element): 'result' | 'failed' | 'note' {
  if (line.className.includes('summaryFailed')) return 'failed'
  if (line.className.includes('summaryNote')) return 'note'
  return 'result'
}

/** The result view's lines in order, each with its level: the result, a failure, or a note. */
function summaryLines(dialog: Dialog): Array<[string | null, 'result' | 'failed' | 'note']> {
  return [...dialog.getByRole('status').querySelectorAll('p')].map(line => [line.textContent, summaryLevel(line)])
}

/** The drop zone before a file is chosen. */
const dropZone = (dialog: Dialog) => dialog.getByRole('button', { name: /Drop a ZIP file here/ })

afterEach(cleanup)

describe('ImportSessionsRow', () => {
  it('renders nothing for a Peer without import access', () => {
    const { view, useRemoteAccess, readHostLimits } = bench({ allowed: false })
    expect(view.container.childElementCount).toBe(0)
    expect(useRemoteAccess).toHaveBeenCalledWith('deepseekChatImport/limits')
    expect(readHostLimits).not.toHaveBeenCalled()
  })

  it('shows the title, the description, and the action that opens the dialog', async () => {
    const { view, readHostLimits } = bench()
    expect(view.getByText('Import DeepSeek chats')).toBeTruthy()
    expect(view.getByText('Import your chats from your DeepSeek account or from a ZIP export of the DeepSeek website, and continue them in DeepSeek Harness.')).toBeTruthy()
    expect(view.queryByRole('dialog')).toBeNull()
    // Rendering the row sends the Host nothing; opening the import asks once.
    expect(readHostLimits).not.toHaveBeenCalled()
    const dialog = await open(view)
    expect(readHostLimits).toHaveBeenCalledOnce()
    // Without the account import the dialog has one source and no tabs.
    expect(dialog.queryByRole('tablist')).toBeNull()
    expect(dialog.queryByRole('tabpanel')).toBeNull()
    expect(dropZone(dialog).getAttribute('aria-describedby')).toBe(dialog.getByText('deepseek_data-*.zip, exported from the DeepSeek website').id)
    // The note leads with the exclamation glyph.
    const noteLines = dialog.getByText(ONE_TIME_NOTE).parentElement
    expect(noteLines?.previousElementSibling?.getAttribute('data-icon')).toBe('dsw-icon-warning-outline-regular')
    // The one-time note and the limit sentence are the note's two lines.
    expect([...noteLines?.children ?? []].map(line => line.textContent)).toEqual([ONE_TIME_NOTE, LIMIT_NOTE])
  })

  it('opens the dialog once the Host has said whether it imports from the account', async () => {
    const answer = Promise.withResolvers<number | null>()
    const { view, setAccount } = bench({ readHostLimits: () => answer.promise })
    fireEvent.click(view.getByRole('button', { name: 'Import' }))
    expect(view.queryByRole('dialog')).toBeNull()
    setAccount({ signedIn: true })
    await act(async () => { answer.resolve(25) })
    // The sources are settled when the dialog appears: it opens on the account, and names the Host's session limit.
    const dialog = within(view.getByRole('dialog', { name: 'Import DeepSeek chats' }))
    expect(dialog.getByRole('tab', { name: 'From account' }).getAttribute('aria-selected')).toBe('true')
    expect(dialog.getByText('Each import takes the most recently updated conversations, up to a limit of 25. Importing again can create duplicate sessions.')).toBeTruthy()
  })

  it('leaves the session limit out of the notes when the Host could not be asked', async () => {
    const { view } = bench({ readHostLimits: () => Promise.resolve(null) })
    const dialog = await open(view)
    const noteLines = dialog.getByText(ONE_TIME_NOTE).parentElement
    expect([...noteLines?.children ?? []].map(line => line.textContent)).toEqual([ONE_TIME_NOTE])
  })

  it('uploads the chosen file into the chosen workspace and summarizes the result', async () => {
    const pending = Promise.withResolvers<DeepseekChatImportOutcome>()
    let report: ((progress: ImportProgress) => void) | undefined
    const importArchive = vi.fn<ImportArchive>((_file, _workspace, onProgress) => { report = onProgress; return pending.promise })
    const { view, picker } = bench({ importArchive })
    const dialog = await open(view)
    const submit = dialog.getByRole('button', { name: 'Import' })
    expect(submit).toHaveProperty('disabled', true)
    // The current Session's workspace is preselected.
    expect(dialog.getByRole('button', { name: 'Import into project-one' })).toBeTruthy()
    expect(picker()).toMatchObject({ open: false, selectedId: W1 })
    const file = choose(view)
    expect(dialog.queryByRole('button', { name: /Drop a ZIP file here/ })).toBeNull()
    expect(dialog.getByText('deepseek_data-2026-11-11.zip')).toBeTruthy()
    expect(dialog.getByText('2.0KB')).toBeTruthy()
    expect(dialog.getByRole('button', { name: 'Change' })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: /project-one/ }))
    expect(picker().open).toBe(true)
    expect(view.getByRole('menu', { name: 'workspace menu' })).toBeTruthy()
    act(() => { picker().onPick(W2) })
    expect(picker()).toMatchObject({ open: false, selectedId: W2 })
    expect(dialog.getByRole('button', { name: 'Import into project-two' })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
    expect(importArchive).toHaveBeenCalledWith(file, W2, expect.any(Function), expect.any(AbortSignal))
    // A running import shows the archive and its progress; the only action left cancels it.
    expect(dialog.queryByText(ONE_TIME_NOTE)).toBeNull()
    expect(dialog.queryByRole('button', { name: 'Import' })).toBeNull()
    expect(dialog.queryByRole('button', { name: 'Change' })).toBeNull()
    expect(dialog.getByText('deepseek_data-2026-11-11.zip')).toBeTruthy()
    expect(dialog.getByRole('status').textContent).toBe('Uploading 0%')
    const bar = () => dialog.getByRole('progressbar')
    act(() => { report?.({ phase: 'uploading', fraction: 0.375 }) })
    expect(dialog.getByRole('status').textContent).toBe('Uploading 37%')
    expect([bar().getAttribute('aria-valuenow'), bar().getAttribute('aria-valuemax'), bar().getAttribute('aria-label')])
      .toEqual(['0.375', '1', 'Uploading 37%'])
    // The filled part of the track is the measured part of the phase.
    const fill = (): string | undefined => bar().querySelector<HTMLElement>(':scope > span')?.style.inlineSize
    expect([bar().childElementCount, fill()]).toEqual([1, '37.5%'])
    act(() => { report?.({ phase: 'reading' }) })
    expect(dialog.getByRole('status').textContent).toBe('Importing…')
    // Nothing is measured: two runs sweep the track and the bar reports no value.
    expect([bar().hasAttribute('aria-valuenow'), bar().childElementCount, fill()]).toEqual([false, 2, ''])
    // Before the first Session is written the Host is storing images, so the bar still sweeps.
    act(() => { report?.({ phase: 'importing', done: 0, total: 3 }) })
    expect(dialog.getByRole('status').textContent).toBe('Importing 0/3')
    expect([bar().hasAttribute('aria-valuenow'), bar().childElementCount]).toEqual([false, 2])
    act(() => { report?.({ phase: 'importing', done: 1, total: 3 }) })
    expect(dialog.getByRole('status').textContent).toBe('Importing 1/3')
    expect([bar().getAttribute('aria-valuenow'), bar().getAttribute('aria-valuemax'), bar().childElementCount]).toEqual(['1', '3', 1])
    await act(async () => { pending.resolve({ ok: true, result: RESULT }) })
    expect(dialog.queryByRole('progressbar')).toBeNull()
    expect(dialog.queryByText(ONE_TIME_NOTE)).toBeNull()
    // The result line, then the conversations that failed, then the note on the limit.
    expect(summaryLines(dialog)).toEqual([
      ['Imported 2 sessions into project-two.', 'result'],
      ['1 conversation could not be imported.', 'failed'],
      ['1 older conversation exceeded the import limit and was not imported.', 'note'],
    ])
    fireEvent.click(dialog.getByRole('button', { name: 'Done' }))
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('chooses plural forms by count', async () => {
    const skip = { conversationId: 'c', title: null, reason: 'conversation has no messages' }
    const importArchive = vi.fn(() => Promise.resolve<DeepseekChatImportOutcome>({
      ok: true, result: { ...RESULT, sessionIds: ['s1'], omittedByLimit: 2, skipped: [skip, skip] },
    }))
    const { view } = bench({ importArchive })
    const dialog = await open(view)
    choose(view)
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(summaryLines(dialog)).toEqual([
      ['Imported 1 session into project-one.', 'result'],
      ['2 conversations could not be imported.', 'failed'],
      ['2 older conversations exceeded the import limit and were not imported.', 'note'],
    ])
  })

  it('shows a thrown import error and ignores one after the dialog closed', async () => {
    const importArchive = vi.fn<ImportArchive>()
      .mockRejectedValueOnce(new Error('limits unavailable'))
      .mockRejectedValueOnce('offline')
    const { view } = bench({ importArchive })
    const dialog = await open(view)
    choose(view)
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(view.getByRole('alert').textContent).toBe('Import failed: limits unavailable')
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(view.getByRole('alert').textContent).toBe('Import failed: offline')
    const pending = Promise.withResolvers<DeepseekChatImportOutcome>()
    importArchive.mockReturnValueOnce(pending.promise)
    fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    await act(async () => { pending.reject(new Error('aborted')) })
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('omits empty summary lines and toggles and closes the workspace menu', async () => {
    const importArchive = vi.fn(() => Promise.resolve<DeepseekChatImportOutcome>({
      ok: true, result: { ...RESULT, omittedByLimit: 0, skipped: [] },
    }))
    const { view, picker } = bench({ importArchive })
    const dialog = await open(view)
    fireEvent.click(dialog.getByRole('button', { name: /project-one/ }))
    fireEvent.click(dialog.getByRole('button', { name: /project-one/ }))
    expect(picker().open).toBe(false)
    fireEvent.click(dialog.getByRole('button', { name: /project-one/ }))
    act(() => { picker().onClose() })
    expect(picker().open).toBe(false)
    choose(view)
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(dialog.getByRole('status').textContent).toBe('Imported 2 sessions into project-one.')
  })

  it('labels the automatic first-use workspace by its localized name, in the field and in the summary', async () => {
    const importArchive = vi.fn(() => Promise.resolve<DeepseekChatImportOutcome>({
      ok: true, result: { ...RESULT, omittedByLimit: 0, skipped: [] },
    }))
    const { view } = bench({ current: 's-default', importArchive })
    const dialog = await open(view)
    expect(dialog.getByRole('button', { name: 'Import into Default workspace' })).toBeTruthy()
    choose(view)
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(importArchive).toHaveBeenCalledWith(expect.any(File), 'w3', expect.any(Function), expect.any(AbortSignal))
    expect(dialog.getByRole('status').textContent).toBe('Imported 2 sessions into Default workspace.')
  })

  it('starts without a workspace when the current Session belongs to none', async () => {
    const { view, picker } = bench({ current: 'loose' })
    const dialog = await open(view)
    expect(dialog.getByRole('button', { name: 'Import into Choose workspace' })).toBeTruthy()
    expect(picker().selectedId).toBeUndefined()
    choose(view)
    expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', true)
  })

  it('opens the browser file chooser from the drop zone and from the change action, and ignores an empty selection', async () => {
    const { view } = bench()
    const dialog = await open(view)
    const input = view.getByLabelText('Export file') as HTMLInputElement
    const click = vi.spyOn(input, 'click')
    fireEvent.click(dropZone(dialog))
    expect(click).toHaveBeenCalledOnce()
    expect(input.accept).toBe('.zip,application/zip')
    fireEvent.change(input, { target: { files: [] } })
    expect(dropZone(dialog)).toBeTruthy()
    choose(view)
    fireEvent.click(dialog.getByRole('button', { name: 'Change' }))
    expect(click).toHaveBeenCalledTimes(2)
  })

  it('takes a dropped archive, on the empty zone and on the chosen file, and marks the zone while a file is dragged over it', async () => {
    const { view } = bench()
    const dialog = await open(view)
    const zone = dropZone(dialog)
    const files = (file: File) => ({ dataTransfer: { types: ['Files'], files: [file], dropEffect: 'none' } })
    // Dragged text is not a file: the zone stays inert and the browser keeps its default.
    const text = createEvent.dragOver(zone, { dataTransfer: { types: ['text/plain'], files: [] } })
    fireEvent(zone, text)
    expect(text.defaultPrevented).toBe(false)
    expect(dialog.queryByText('Release to choose this file')).toBeNull()
    const entering = files(archive())
    const enter = createEvent.dragEnter(zone, entering)
    fireEvent(zone, enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(entering.dataTransfer.dropEffect).toBe('copy')
    expect(zone.className).toContain('dragging')
    const over = createEvent.dragOver(zone, files(archive()))
    fireEvent(zone, over)
    expect(over.defaultPrevented).toBe(true)
    expect(zone.className).toContain('dragging')
    // Crossing onto the zone's own text reports a leave that keeps the mark.
    dragLeave(zone, dropZone(dialog))
    expect(zone.className).toContain('dragging')
    dragLeave(zone, document.body)
    expect(dialog.queryByText('Release to choose this file')).toBeNull()
    fireEvent.dragOver(zone, files(archive()))
    fireEvent.drop(zone, files(archive('first.zip')))
    expect(dialog.getByText('first.zip')).toBeTruthy()
    expect(dialog.queryByText('Release to choose this file')).toBeNull()
    // A browser that reports no MIME type is recognized by the file name, and the reverse.
    const card = dialog.getByText('first.zip').closest('[data-zip-drop]')
    if (!(card instanceof HTMLElement)) throw new Error('chosen-file card not rendered')
    // A file dragged over the chosen-file card marks it as the place a drop replaces.
    fireEvent.dragOver(card, files(archive()))
    expect(card.className).toContain('dragging')
    expect(dialog.getByText('Drop a ZIP file here, or click to choose')).toBeTruthy()
    expect(dialog.getByText('first.zip').closest('[class*="concealed"]')).toBeTruthy()
    dragLeave(card, document.body)
    expect(card.className).not.toContain('dragging')
    fireEvent.dragOver(card, files(archive()))
    fireEvent.drop(card, files(archive('SECOND.ZIP', '')))
    expect(dialog.getByText('SECOND.ZIP')).toBeTruthy()
    fireEvent.drop(card, files(archive('export', 'application/x-zip-compressed')))
    expect(dialog.getByText('export')).toBeTruthy()
    // A drop without a file changes nothing.
    fireEvent.drop(card, { dataTransfer: { types: ['Files'], files: [] } })
    expect(dialog.getByText('export')).toBeTruthy()
  })

  it('keeps a file drag over the zone or the chosen file from document listeners, and lets other drags reach them', async () => {
    const { view } = bench()
    const dialog = await open(view)
    const seen: string[] = []
    const record = (event: Event) => { seen.push(event.type) }
    const kinds = ['dragenter', 'dragover', 'dragleave', 'drop']
    for (const kind of kinds) document.addEventListener(kind, record)
    try {
      const files = (file: File) => ({ dataTransfer: { types: ['Files'], files: [file] } })
      const zone = dropZone(dialog)
      const enter = createEvent.dragEnter(zone, files(archive()))
      fireEvent(zone, enter)
      expect(enter.defaultPrevented).toBe(true)
      expect(zone.className).toContain('dragging')
      fireEvent.dragOver(zone, files(archive()))
      dragLeave(zone, document.body)
      fireEvent.drop(zone, files(archive('first.zip')))
      const card = dialog.getByText('first.zip').closest('[data-zip-drop]')
      if (!(card instanceof HTMLElement)) throw new Error('chosen-file card not rendered')
      fireEvent.dragEnter(card, files(archive()))
      fireEvent.dragOver(card, files(archive()))
      dragLeave(card, document.body)
      fireEvent.drop(card, files(archive('second.zip')))
      expect(dialog.getByText('second.zip')).toBeTruthy()
      // A page listener for dropped files, such as the composer's, receives none of these events.
      expect(seen).toEqual([])
      // Dragged text is not taken: the events continue to the document and the card is not marked.
      const text = { dataTransfer: { types: ['text/plain'], files: [] } }
      const textEnter = createEvent.dragEnter(card, text)
      fireEvent(card, textEnter)
      expect(textEnter.defaultPrevented).toBe(false)
      fireEvent.dragOver(card, text)
      expect(card.className).not.toContain('dragging')
      fireEvent.dragLeave(card, text)
      expect(seen).toEqual(['dragenter', 'dragover', 'dragleave'])
      // Dropped text is left to the browser as well: the card keeps its file and the drop reaches the document.
      const textDrop = createEvent.drop(card, text)
      fireEvent(card, textDrop)
      expect(textDrop.defaultPrevented).toBe(false)
      expect(dialog.getByText('second.zip')).toBeTruthy()
      expect(seen).toEqual(['dragenter', 'dragover', 'dragleave', 'drop'])
    } finally {
      for (const kind of kinds) document.removeEventListener(kind, record)
    }
  })

  it('reports a rejected ZIP replacement in a toast and keeps the previous selection', async () => {
    const { view, importArchive } = bench()
    const dialog = await open(view)
    choose(view)
    choose(view, archive('notes.txt', 'text/plain'))
    expect(view.getByRole('alert').textContent).toBe('The file is not a readable ZIP archive.')
    // The rejected file is not kept, so nothing can be submitted.
    expect(dialog.getByText('deepseek_data-2026-11-11.zip')).toBeTruthy()
    expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', false)
    expect(importArchive).not.toHaveBeenCalled()
    choose(view)
    expect(dialog.queryByRole('alert')).toBeNull()
    expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', false)
  })

  it.each([
    [{ reason: 'too-large', limit: 512 * 1024 * 1024 }, 'The file is too large: the limit is 512MB.', true],
    // A Host failure knows its own limit, so its message is shown instead of the pre-check one.
    [{ reason: 'too-large' }, 'gateway closed', true],
    [{ reason: 'unreadable-archive' }, 'The file is not a readable ZIP archive.', true],
    [{ reason: 'missing-manifest' }, 'This is not a DeepSeek export: manifest.json is missing.', true],
    [{ reason: 'missing-index' }, 'This is not a DeepSeek export: chat_session_index.json is missing or unreadable.', true],
    [{ reason: 'unsupported-version' }, 'This export format version is not supported.', true],
    [{ reason: 'no-conversations' }, 'The export contains no conversations that can be imported.', true],
    [{ reason: 'workspace-not-found' }, 'The chosen workspace no longer exists. Choose another one.', false],
    [{ reason: 'busy' }, 'Another import is running. Try again later.', false],
    [{ reason: 'staging-failed' }, 'Could not save the export to disk. Check the free disk space and try again.', false],
    [{ reason: 'upload-failed' }, 'Upload failed: gateway closed', false],
    [{ reason: 'unknown' }, 'Import failed: gateway closed', false],
  ] as const)('reports a %o failure outside the dialog while retaining its file selection', async (failure, text, _marksArchive) => {
    const importArchive = vi.fn(() => Promise.resolve<DeepseekChatImportOutcome>({ ok: false, message: 'gateway closed', ...failure }))
    const { view, picker } = bench({ importArchive })
    const dialog = await open(view)
    const name = choose(view).name
    const card = () => dialog.getByText(name).closest('div')?.parentElement?.className ?? ''
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(view.getByRole('alert').textContent).toBe(text)
    expect(card().includes('invalid')).toBe(false)
    expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', false)
    choose(view)
    expect(dialog.queryByRole('alert')).toBeNull()
    expect(card()).not.toContain('invalid')
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    act(() => { picker().onPick(W2) })
    expect(dialog.queryByRole('alert')).toBeNull()
  })

  it('aborts the running import when the dialog closes and ignores its late progress and outcome', async () => {
    const pending = Promise.withResolvers<DeepseekChatImportOutcome>()
    let report: ((progress: ImportProgress) => void) | undefined
    const importArchive = vi.fn<ImportArchive>((_file, _workspace, onProgress) => { report = onProgress; return pending.promise })
    const { view } = bench({ importArchive })
    const dialog = await open(view)
    choose(view)
    fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(importArchive.mock.calls[0]?.[3].aborted).toBe(true)
    act(() => { report?.({ phase: 'importing', done: 1, total: 2 }) })
    await act(async () => { pending.resolve({ ok: true, result: RESULT }) })
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('aborts the running import when the row unmounts', async () => {
    const importArchive = vi.fn<ImportArchive>(() => new Promise(() => {}))
    const { view } = bench({ importArchive })
    const dialog = await open(view)
    choose(view)
    fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
    view.unmount()
    expect(importArchive.mock.calls[0]?.[3].aborted).toBe(true)
  })

  describe('account source', () => {
    const SIGNED_IN = { offered: true, signedIn: true, canSignIn: true }
    const SIGNED_OUT = { offered: true, signedIn: false, canSignIn: true }
    const tab = (dialog: Dialog, name: string) => dialog.getByRole('tab', { name })

    it('opens on the signed-in account, names it, and imports it into the chosen workspace', async () => {
      const pending = Promise.withResolvers<DeepseekChatImportOutcome>()
      let report: ((progress: ImportProgress) => void) | undefined
      const importAccount = vi.fn<ImportAccount>((_workspace, onProgress) => { report = onProgress; return pending.promise })
      const profile = Promise.withResolvers<DeepseekChatImportAccount | null>()
      const { view } = bench({ account: SIGNED_IN, importAccount, loadAccount: () => profile.promise })
      const dialog = await open(view)
      expect(dialog.getByRole('tablist', { name: 'Import from' })).toBeTruthy()
      expect([tab(dialog, 'From account').getAttribute('aria-selected'), tab(dialog, 'Upload ZIP file').getAttribute('aria-selected')])
        .toEqual(['true', 'false'])
      expect(dialog.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab(dialog, 'From account').id)
      // The archive input belongs to the upload source only.
      expect(dialog.queryByLabelText('Export file')).toBeNull()
      // Until the profile arrives the card shows skeleton lines instead of a placeholder name.
      expect(dialog.queryByText('DeepSeek account')).toBeNull()
      expect(dialog.getByRole('tabpanel').querySelector('[aria-busy="true"]')).toBeTruthy()
      await act(async () => { profile.resolve(ADA) })
      expect(dialog.getByText('Ada')).toBeTruthy()
      expect(dialog.getByText('138****0000')).toBeTruthy()
      expect(dialog.getByText(ONE_TIME_NOTE)).toBeTruthy()
      expect(dialog.getByText(LIMIT_NOTE)).toBeTruthy()
      fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
      expect(importAccount).toHaveBeenCalledWith(W1, expect.any(Function), expect.any(AbortSignal))
      // A running account import keeps the account card above its progress.
      expect(dialog.getByText('Ada')).toBeTruthy()
      expect(dialog.queryByRole('tablist')).toBeNull()
      const bar = () => dialog.getByRole('progressbar')
      expect(dialog.getByRole('status').textContent).toBe('Requesting your chat export…')
      expect(bar().hasAttribute('aria-valuenow')).toBe(false)
      const hint = /The export continues after you close this dialog/
      expect(dialog.queryByText(hint)).toBeNull()
      act(() => { report?.({ phase: 'waiting' }) })
      expect(dialog.getByRole('status').textContent).toBe('DeepSeek is exporting your chats…')
      expect(dialog.getByText(hint)).toBeTruthy()
      expect(bar().hasAttribute('aria-valuenow')).toBe(false)
      act(() => { report?.({ phase: 'downloading', received: 1024, total: null }) })
      expect(dialog.getByRole('status').textContent).toBe('Downloading, 1.0KB received')
      expect(bar().hasAttribute('aria-valuenow')).toBe(false)
      expect(dialog.queryByText(hint)).toBeNull()
      // An empty download declares a size the fraction cannot use.
      act(() => { report?.({ phase: 'downloading', received: 0, total: 0 }) })
      expect(dialog.getByRole('status').textContent).toBe('Downloading, 0B received')
      expect(bar().hasAttribute('aria-valuenow')).toBe(false)
      act(() => { report?.({ phase: 'downloading', received: 300, total: 800 }) })
      expect(dialog.getByRole('status').textContent).toBe('Downloading 37%')
      expect([bar().getAttribute('aria-valuenow'), bar().getAttribute('aria-valuemax')]).toEqual(['300', '800'])
      act(() => { report?.({ phase: 'importing', done: 2, total: 2 }) })
      expect(dialog.getByRole('status').textContent).toBe('Importing 2/2')
      const result = { ...RESULT, omittedByLimit: 0, skipped: [] }
      await act(async () => { pending.resolve({ ok: true, result, reusedExportAt: 1_700_000_000_000 }) })
      // The export the server already had is older than this import, so the summary says when it was written.
      expect(summaryLines(dialog)).toEqual([
        ['Imported 2 sessions into project-one.', 'result'],
        ['This export was created on time 1700000000000. Later chats are not included.', 'note'],
      ])
    })

    it('summarizes a new export without an export time', async () => {
      const result = { ...RESULT, omittedByLimit: 0, skipped: [] }
      const importAccount = vi.fn(() => Promise.resolve<DeepseekChatImportOutcome>({ ok: true, result }))
      const { view } = bench({ account: SIGNED_IN, importAccount })
      const dialog = await open(view)
      await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
      expect(dialog.getByRole('status').textContent).toBe('Imported 2 sessions into project-one.')
    })

    it('opens on the account while signed out, offers the sign-in there, and keeps the upload one tab away', async () => {
      const { view, signIn, loadAccount, setAccount } = bench({ account: SIGNED_OUT })
      const dialog = await open(view)
      expect(tab(dialog, 'From account').getAttribute('aria-selected')).toBe('true')
      expect(dialog.queryByLabelText('Export file')).toBeNull()
      // The upload needs no sign-in.
      fireEvent.click(tab(dialog, 'Upload ZIP file'))
      expect(dropZone(dialog)).toBeTruthy()
      fireEvent.click(tab(dialog, 'From account'))
      expect(dialog.getByText('Sign in to DeepSeek to import your chats directly.')).toBeTruthy()
      expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', true)
      expect(loadAccount).not.toHaveBeenCalled()
      fireEvent.click(dialog.getByRole('button', { name: 'Sign in' }))
      expect(signIn).toHaveBeenCalledOnce()
      // A page that cannot open the sign-in dialog shows the prompt alone.
      setAccount({ canSignIn: false })
      expect(dialog.queryByRole('button', { name: 'Sign in' })).toBeNull()
      // The sign-in completes elsewhere; the card replaces the prompt.
      setAccount({ signedIn: true })
      expect(dialog.queryByText('Sign in to DeepSeek to import your chats directly.')).toBeNull()
      expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', false)
      expect(loadAccount).toHaveBeenCalledOnce()
    })

    it.each([
      ['a profile that cannot be read', null, 'DeepSeek account', null],
      ['a profile without a name', { name: null, contact: 'a***@example.invalid', avatarUrl: null }, 'DeepSeek account', 'a***@example.invalid'],
      ['a profile without a contact', { name: 'Ada', contact: null, avatarUrl: null }, 'Ada', null],
    ] as const)('names the account from %s', async (_name, profile, name, contact) => {
      const { view, loadAccount } = bench({ account: SIGNED_IN, loadAccount: () => Promise.resolve(profile) })
      const dialog = await open(view)
      await act(async () => { await loadAccount.mock.results[0]?.value })
      // The card stacks the portrait, the name, and the contact line, which keeps its height without a contact.
      const card = dialog.getByText(name).parentElement
      expect(card?.childElementCount).toBe(3)
      expect(card?.lastElementChild?.textContent).toBe(contact ?? '\u00a0')
      expect(card?.querySelector('img')).toBeNull()
    })

    it('shows the picture of the profile, and the placeholder glyph when the picture does not load', async () => {
      const loading = Promise.withResolvers<DeepseekChatImportAccount | null>()
      const { view } = bench({ account: SIGNED_IN, loadAccount: () => loading.promise })
      const dialog = await open(view)
      const portrait = (name = 'Ada') => dialog.getByText(name).parentElement?.firstElementChild
      // Before the profile arrives the card shows a bare portrait circle and skeleton lines.
      const loadingCard = dialog.getByRole('tabpanel').querySelector('[aria-busy="true"]')
      expect(loadingCard?.querySelector('svg')).toBeNull()
      expect(loadingCard?.querySelectorAll('[aria-hidden="true"]').length).toBe(3)
      await act(async () => { loading.resolve({ ...ADA, avatarUrl: 'https://cdn.example.invalid/ada.png' }) })
      const picture = portrait()?.querySelector('img')
      expect([picture?.getAttribute('src'), picture?.getAttribute('alt'), picture?.getAttribute('referrerpolicy')])
        .toEqual(['https://cdn.example.invalid/ada.png', '', 'no-referrer'])
      expect(portrait()?.querySelector('svg')).toBeNull()
      if (picture === null || picture === undefined) throw new Error('the card shows no picture')
      fireEvent.error(picture)
      expect(portrait()?.querySelector('img')).toBeNull()
      expect(portrait()?.querySelector('svg')).toBeTruthy()
    })

    it('reads the profile again for the next sign-in, and drops a profile that arrives after its card left', async () => {
      const first = Promise.withResolvers<DeepseekChatImportAccount | null>()
      const loads = [first.promise, Promise.resolve<DeepseekChatImportAccount | null>({ name: 'Grace', contact: null, avatarUrl: null })]
      const { view, loadAccount, setAccount } = bench({ account: SIGNED_IN, loadAccount: () => loads.shift() ?? Promise.resolve(null) })
      const dialog = await open(view)
      // The account signs out before its profile arrives.
      setAccount({ signedIn: false })
      await act(async () => { first.resolve(ADA) })
      setAccount({ signedIn: true })
      await act(async () => { await loadAccount.mock.results[1]?.value })
      expect(dialog.queryByText('Ada')).toBeNull()
      expect(dialog.getByText('Grace')).toBeTruthy()
      // Leaving the account tab and returning keeps this sign-in's profile; nothing is read again.
      fireEvent.click(tab(dialog, 'Upload ZIP file'))
      fireEvent.click(tab(dialog, 'From account'))
      expect(dialog.getByText('Grace')).toBeTruthy()
      expect(dialog.getByRole('tabpanel').querySelector('[aria-busy="true"]')).toBeNull()
      expect(loadAccount).toHaveBeenCalledTimes(2)
    })

    it('reads the profile again when the account changes without a sign-out, and shows the account stored now', async () => {
      const loads = [Promise.resolve<DeepseekChatImportAccount | null>(ADA),
        Promise.resolve<DeepseekChatImportAccount | null>({ name: 'Grace', contact: null, avatarUrl: null })]
      const { view, loadAccount, setAccount } = bench({ account: SIGNED_IN, loadAccount: () => loads.shift() ?? Promise.resolve(null) })
      const dialog = await open(view)
      await act(async () => { await loadAccount.mock.results[0]?.value })
      expect(dialog.getByText('Ada')).toBeTruthy()
      // The stored account was replaced while the status stayed signed in: only the revision moves.
      setAccount({ signedIn: true, revision: 1 })
      expect(dialog.queryByText('Ada')).toBeNull()
      expect(dialog.getByRole('tabpanel').querySelector('[aria-busy="true"]')).toBeTruthy()
      await act(async () => { await loadAccount.mock.results[1]?.value })
      expect(dialog.getByText('Grace')).toBeTruthy()
      // A publication with the same revision keeps the profile.
      setAccount({ signedIn: true, revision: 1 })
      expect(dialog.getByText('Grace')).toBeTruthy()
      expect(loadAccount).toHaveBeenCalledTimes(2)
    })

    it('keeps reading the profile while the upload source is shown, and shows it on return without loading again', async () => {
      const loading = Promise.withResolvers<DeepseekChatImportAccount | null>()
      const { view, loadAccount } = bench({ account: SIGNED_IN, loadAccount: () => loading.promise })
      const dialog = await open(view)
      // The read started with the dialog; switching the source neither restarts nor drops it.
      fireEvent.click(tab(dialog, 'Upload ZIP file'))
      fireEvent.click(tab(dialog, 'From account'))
      expect(dialog.getByRole('tabpanel').querySelector('[aria-busy="true"]')).toBeTruthy()
      fireEvent.click(tab(dialog, 'Upload ZIP file'))
      await act(async () => { loading.resolve(ADA) })
      fireEvent.click(tab(dialog, 'From account'))
      expect(dialog.getByText('Ada')).toBeTruthy()
      expect(dialog.getByRole('tabpanel').querySelector('[aria-busy="true"]')).toBeNull()
      expect(loadAccount).toHaveBeenCalledOnce()
    })

    it.each([
      ['signed-out', 'Your DeepSeek sign-in has expired. Sign in again.'],
      ['no-chat-account', 'The signed-in DeepSeek account has no chat history.'],
      ['account-request-failed', 'Could not reach DeepSeek. Try again later.'],
      ['export-failed', 'DeepSeek could not export your chats. Try again later.'],
      ['export-timeout', 'The export is not finished yet. Click Import again later to keep waiting for it.'],
      ['download-failed', 'Could not download the export. Try again.'],
      ['staging-failed', 'Could not save the export to disk. Check the free disk space and try again.'],
      ['request-failed', 'The import request failed: gateway closed'],
      // An oversized export is the Host's finding; the account source has no archive box to mark.
      ['too-large', 'gateway closed'],
    ] as const)('explains a %s failure under the account card and clears it when the source changes', async (reason, text) => {
      const importAccount = vi.fn(() => Promise.resolve<DeepseekChatImportOutcome>({ ok: false, reason, message: 'gateway closed' }))
      const { view } = bench({ account: SIGNED_IN, importAccount })
      const dialog = await open(view)
      await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
      expect(view.getByRole('alert').textContent).toBe(text)
      expect(dialog.getByRole('tabpanel').innerHTML).not.toContain('invalid')
      expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', false)
      fireEvent.click(tab(dialog, 'Upload ZIP file'))
      expect(dialog.queryByRole('alert')).toBeNull()
      expect(dropZone(dialog)).toBeTruthy()
    })

    it('stops following the import when the dialog closes', async () => {
      const importAccount = vi.fn<ImportAccount>(() => new Promise(() => {}))
      const { view } = bench({ account: SIGNED_IN, importAccount })
      const dialog = await open(view)
      fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
      expect(importAccount.mock.calls[0]?.[2].aborted).toBe(true)
      expect(view.queryByRole('dialog')).toBeNull()
    })

    it('falls back to the upload when the account import stops being offered', async () => {
      const { view, setAccount } = bench({ account: SIGNED_IN })
      const dialog = await open(view)
      setAccount({ offered: false, signedIn: true })
      expect(dialog.queryByRole('tablist')).toBeNull()
      expect(dropZone(dialog)).toBeTruthy()
    })
  })
})
