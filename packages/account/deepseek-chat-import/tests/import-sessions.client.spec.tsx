// @vitest-environment jsdom
import { allowAllAccess, contextMenuHook, makeTranslate, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { act, cleanup, createEvent, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { GlobalStandardProps, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspacePickerInput } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { ImportSessionsRow } from '../src/client/ImportSessions.tsx'
import type { DeepseekChatImportOutcome, ImportSessionsRowProps } from '../src/client/ImportSessions.tsx'
import type { UploadProgress } from '../src/client/upload.ts'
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
  workspaceId: id as WorkspaceId, title, path: `/home/a/${title}`, sessionIds,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const workspaces: WorkspaceSnapshot = {
  items: [view('w1', 'project-one', [sid('s-current')]), view('w2', 'project-two', []), view('w3', 'default-workspace', [sid('s-default')])],
  archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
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

function bench(options: { allowed?: boolean; current?: string; importArchive?: ImportArchive } = {}) {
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
  // The common vocabulary supplies the default Workspace's name, as the lookup chain does in the application.
  const t = makeTranslate(en, { 'workspace.defaultName': 'Default workspace' })
  const props: ImportSessionsRowProps = { ...standard, importArchive, renderFactorySlot, t }
  const rendered = render(<ImportSessionsRow {...props} />)
  return {
    view: rendered, useRemoteAccess, importArchive,
    picker: () => {
      if (picker === undefined) throw new Error('workspace picker not rendered')
      return picker
    },
  }
}

/** Click the row's action and scope later queries to the dialog, whose primary action shares the row action's name. */
function open(view: ReturnType<typeof render>) {
  fireEvent.click(view.getByRole('button', { name: 'Import' }))
  return within(view.getByRole('dialog', { name: 'Import DeepSeek chats' }))
}

/** Queries scoped to the import dialog. */
type Dialog = ReturnType<typeof open>

const archive = (name = 'deepseek_data-2026-11-11.zip', type = 'application/zip') => new File([new Uint8Array(2048)], name, { type })

function choose(view: ReturnType<typeof render>, file = archive()) {
  const input = view.getByLabelText('Export file') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  return file
}

/** Leave `target` for `to`; jsdom has no DragEvent, so the related target is defined on the generic event. */
function dragLeave(target: HTMLElement, to: Element) {
  const event = createEvent.dragLeave(target)
  Object.defineProperty(event, 'relatedTarget', { value: to })
  fireEvent(target, event)
}

/** The note shown before an import starts. */
const ONE_TIME_NOTE = 'The import runs once. Later chats on the DeepSeek website are not synced automatically.'

/** The drop zone before a file is chosen. */
const dropZone = (dialog: Dialog) => dialog.getByRole('button', { name: /Drop a ZIP file here/ })

afterEach(cleanup)

describe('ImportSessionsRow', () => {
  it('renders nothing for a Peer without import access', () => {
    const { view, useRemoteAccess } = bench({ allowed: false })
    expect(view.container.childElementCount).toBe(0)
    expect(useRemoteAccess).toHaveBeenCalledWith('deepseekChatImport/limits')
  })

  it('shows the title, the description, and the action that opens the dialog', () => {
    const { view } = bench()
    expect(view.getByText('Import DeepSeek chats')).toBeTruthy()
    expect(view.getByText('Upload a ZIP export from the DeepSeek website to bring your chats into DSH and continue them.')).toBeTruthy()
    expect(view.queryByRole('dialog')).toBeNull()
    const dialog = open(view)
    expect(dropZone(dialog).getAttribute('aria-describedby')).toBe(dialog.getByText('deepseek_data-*.zip, exported from the DeepSeek website').id)
    // The note leads with the exclamation glyph.
    expect(dialog.getByText(ONE_TIME_NOTE).previousElementSibling?.getAttribute('data-icon')).toBe('dsw-icon-warning-outline-regular')
  })

  it('uploads the chosen file into the chosen workspace and summarizes the result', async () => {
    const pending = Promise.withResolvers<DeepseekChatImportOutcome>()
    let report: ((progress: UploadProgress) => void) | undefined
    const importArchive = vi.fn<ImportArchive>((_file, _workspace, onProgress) => { report = onProgress; return pending.promise })
    const { view, picker } = bench({ importArchive })
    const dialog = open(view)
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
    expect([bar().getAttribute('value'), bar().getAttribute('max'), bar().getAttribute('aria-label')]).toEqual(['0.375', '1', 'Uploading 37%'])
    act(() => { report?.({ phase: 'reading' }) })
    expect(dialog.getByRole('status').textContent).toBe('Importing…')
    expect(bar().hasAttribute('value')).toBe(false)
    act(() => { report?.({ phase: 'importing', done: 1, total: 3 }) })
    expect(dialog.getByRole('status').textContent).toBe('Importing 1/3')
    expect([bar().getAttribute('value'), bar().getAttribute('max')]).toEqual(['1', '3'])
    await act(async () => { pending.resolve({ ok: true, result: RESULT }) })
    expect(dialog.queryByRole('progressbar')).toBeNull()
    expect(dialog.queryByText(ONE_TIME_NOTE)).toBeNull()
    expect(dialog.getByRole('status').textContent).toBe([
      'Imported 2 sessions into project-two.',
      '1 older conversation exceeded the import limit and was not imported.',
      '1 conversation could not be imported.',
    ].join(''))
    fireEvent.click(dialog.getByRole('button', { name: 'Done' }))
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('chooses plural forms by count', async () => {
    const skip = { conversationId: 'c', title: null, reason: 'conversation has no messages' }
    const importArchive = vi.fn(() => Promise.resolve<DeepseekChatImportOutcome>({
      ok: true, result: { ...RESULT, sessionIds: ['s1'], omittedByLimit: 2, skipped: [skip, skip] },
    }))
    const { view } = bench({ importArchive })
    const dialog = open(view)
    choose(view)
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(dialog.getByRole('status').textContent).toBe([
      'Imported 1 session into project-one.',
      '2 older conversations exceeded the import limit and were not imported.',
      '2 conversations could not be imported.',
    ].join(''))
  })

  it('shows a thrown import error and ignores one after the dialog closed', async () => {
    const importArchive = vi.fn<ImportArchive>()
      .mockRejectedValueOnce(new Error('limits unavailable'))
      .mockRejectedValueOnce('offline')
    const { view } = bench({ importArchive })
    const dialog = open(view)
    choose(view)
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(dialog.getByRole('alert').textContent).toBe('Import failed: limits unavailable')
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(dialog.getByRole('alert').textContent).toBe('Import failed: offline')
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
    const dialog = open(view)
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
    const dialog = open(view)
    expect(dialog.getByRole('button', { name: 'Import into Default workspace' })).toBeTruthy()
    choose(view)
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(importArchive).toHaveBeenCalledWith(expect.any(File), 'w3', expect.any(Function), expect.any(AbortSignal))
    expect(dialog.getByRole('status').textContent).toBe('Imported 2 sessions into Default workspace.')
  })

  it('starts without a workspace when the current Session belongs to none', () => {
    const { view, picker } = bench({ current: 'loose' })
    const dialog = open(view)
    expect(dialog.getByRole('button', { name: 'Import into Choose workspace' })).toBeTruthy()
    expect(picker().selectedId).toBeUndefined()
    choose(view)
    expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', true)
  })

  it('opens the browser file chooser from the drop zone and from the change action, and ignores an empty selection', () => {
    const { view } = bench()
    const dialog = open(view)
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

  it('takes a dropped archive, on the empty zone and on the chosen file, and marks the zone while a file is dragged over it', () => {
    const { view } = bench()
    const dialog = open(view)
    const zone = dropZone(dialog)
    const files = (file: File) => ({ dataTransfer: { types: ['Files'], files: [file] } })
    // Dragged text is not a file: the zone stays inert and the browser keeps its default.
    const text = createEvent.dragOver(zone, { dataTransfer: { types: ['text/plain'], files: [] } })
    fireEvent(zone, text)
    expect(text.defaultPrevented).toBe(false)
    expect(dialog.queryByText('Release to choose this file')).toBeNull()
    const over = createEvent.dragOver(zone, files(archive()))
    fireEvent(zone, over)
    expect(over.defaultPrevented).toBe(true)
    expect(dialog.getByText('Release to choose this file')).toBeTruthy()
    // Crossing onto the zone's own text reports a leave that keeps the mark.
    dragLeave(zone, dialog.getByText('Release to choose this file'))
    expect(dialog.getByText('Release to choose this file')).toBeTruthy()
    dragLeave(zone, document.body)
    expect(dialog.queryByText('Release to choose this file')).toBeNull()
    fireEvent.dragOver(zone, files(archive()))
    fireEvent.drop(zone, files(archive('first.zip')))
    expect(dialog.getByText('first.zip')).toBeTruthy()
    expect(dialog.queryByText('Release to choose this file')).toBeNull()
    // A browser that reports no MIME type is recognized by the file name, and the reverse.
    const card = dialog.getByText('first.zip').closest('div')?.parentElement
    if (!(card instanceof HTMLElement)) throw new Error('chosen-file card not rendered')
    // A file dragged over the chosen-file card marks it as the place a drop replaces.
    fireEvent.dragOver(card, files(archive()))
    expect(card.className).toContain('dragging')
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

  it('rejects a file that is not a ZIP archive without uploading it, and clears the rejection on the next choice', () => {
    const { view, importArchive } = bench()
    const dialog = open(view)
    choose(view)
    choose(view, archive('notes.txt', 'text/plain'))
    expect(dialog.getByRole('alert').textContent).toBe('The file is not a readable ZIP archive.')
    // The rejected file is not kept, so nothing can be submitted.
    expect(dropZone(dialog).className).toContain('invalid')
    expect(dialog.getByRole('button', { name: 'Import' })).toHaveProperty('disabled', true)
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
    [{ reason: 'upload-failed' }, 'Upload failed: gateway closed', false],
    [{ reason: 'unknown' }, 'Import failed: gateway closed', false],
  ] as const)('explains a %o failure, marks the archive only for its own defects, and clears it on a new choice', async (failure, text, marksArchive) => {
    const importArchive = vi.fn(() => Promise.resolve<DeepseekChatImportOutcome>({ ok: false, message: 'gateway closed', ...failure }))
    const { view, picker } = bench({ importArchive })
    const dialog = open(view)
    const name = choose(view).name
    const card = () => dialog.getByText(name).closest('div')?.parentElement?.className ?? ''
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Import' })) })
    expect(dialog.getByRole('alert').textContent).toBe(text)
    expect(card().includes('invalid')).toBe(marksArchive)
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
    let report: ((progress: UploadProgress) => void) | undefined
    const importArchive = vi.fn<ImportArchive>((_file, _workspace, onProgress) => { report = onProgress; return pending.promise })
    const { view } = bench({ importArchive })
    const dialog = open(view)
    choose(view)
    fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(importArchive.mock.calls[0]?.[3].aborted).toBe(true)
    act(() => { report?.({ phase: 'importing', done: 1, total: 2 }) })
    await act(async () => { pending.resolve({ ok: true, result: RESULT }) })
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('aborts the running import when the row unmounts', () => {
    const importArchive = vi.fn<ImportArchive>(() => new Promise(() => {}))
    const { view } = bench({ importArchive })
    const dialog = open(view)
    choose(view)
    fireEvent.click(dialog.getByRole('button', { name: 'Import' }))
    view.unmount()
    expect(importArchive.mock.calls[0]?.[3].aborted).toBe(true)
  })
})
