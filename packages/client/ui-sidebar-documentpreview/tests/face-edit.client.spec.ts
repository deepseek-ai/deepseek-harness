/**
 * Edit mode through `textFace`: what a load shows, what a save sends, how conflicts and failures leave the draft, and
 * races staged with manually settled reads, writes, and version checks (`LT-01`, `LT-04`, `LT-06`, `LT-07`).
 */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceFileStat, WorkspaceFileText } from '@deepseek-ai/dsh-api-workspace-files/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ResourceSnapshot, Resources } from '@deepseek-ai/dsh-client-resources/client'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { textFace } from '../src/client/face.ts'
import type { DocumentFileBytes, ReadDocumentBytes, ReadWorkspaceFilePage, StatDocument, WriteDocumentBytes } from '../src/client/rpc.ts'
import { createTextStore, diskChanged, editPhase } from '../src/client/store.ts'
import { UnsavedTabs } from '../src/client/unsaved.ts'
import { ABSOLUTE_PATH, ADDRESS, FILE, PATH, SESSION, TAB_ID, complete, page, sessionHolds, stat } from './fixtures.client.ts'

/** Remote calls that settle only when the spec says so, oldest first. */
function staged<T>() {
  const pending: { resolve: (result: RemoteResult<T>) => void; signal: AbortSignal }[] = []
  return {
    push: (signal: AbortSignal): Promise<RemoteResult<T>> => {
      const { promise, resolve } = Promise.withResolvers<RemoteResult<T>>()
      pending.push({ resolve, signal })
      return promise
    },
    take: () => {
      const call = pending.shift()
      if (call === undefined) throw new Error('no outstanding call')
      return call
    },
  }
}

/** Let settled calls reach the store. */
const drain = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

const conflicting = { ok: false as const, error: new RemoteError('workspace-file/conflict', 'changed', { path: PATH }) }
const missing = { ok: false as const, error: new RemoteError('workspace-file/not-found', 'missing', { path: PATH }) }
const offline = { ok: false as const, error: new RemoteError('gateway/internal', 'offline', {}) }

function bench() {
  const instance = createTextStore().create()
  const metadata = createSnapshotStore<ResourceSnapshot<WorkspaceFileStat>>({
    status: 'live', value: { absolutePath: ABSOLUTE_PATH, version: 'v1', bytes: 1 }, failure: undefined,
  })
  const resources: Resources = { source: () => metadata, register: () => () => {}, pin: () => {} }
  const pages = staged<WorkspaceFileText>()
  const reads = staged<DocumentFileBytes>()
  const writes = staged<WorkspaceFileStat>()
  const stats = staged<WorkspaceFileStat>()
  const write = vi.fn<WriteDocumentBytes>((_file, _data, _expectedVersion, signal) => writes.push(signal))
  const sessions = sessionHolds()
  const unsaved = new UnsavedTabs(sessions)
  const live = new AbortController()
  onTestFinished(() => { live.abort() })
  const inject = textFace(
    vi.fn<ReadWorkspaceFilePage>((_session, _location, _offset, signal) => pages.push(signal)),
    vi.fn<ReadDocumentBytes>((_file, signal) => reads.push(signal)),
    resources,
    { write, stat: vi.fn<StatDocument>((_file, signal) => stats.push(signal)), unsaved },
  )
  const face = inject(SESSION, instance.actions)
  face.setResources(TAB_ID, [ADDRESS], live.signal)
  return {
    face, pages, reads, writes, stats, write, unsaved, live, held: sessions.held,
    /** The face of the same store after the Session's standard sources changed. */
    injectAgain: () => inject(SESSION, instance.actions),
    signal: live.signal,
    tabs: () => instance.getSnapshot().byTab,
    tab: () => instance.getSnapshot().byTab[TAB_ID],
    /** Report another version of the file, as its metadata resource does. */
    announce: (version: string) => {
      metadata.set({ status: 'live', value: { absolutePath: ABSOLUTE_PATH, version, bytes: 1 }, failure: undefined })
    },
  }
}
type Bench = ReturnType<typeof bench>

/** Preview the first page of version `v1`, then load all of it for editing. */
async function editing(body: string | Uint8Array = 'one\n'): Promise<Bench> {
  const h = bench()
  h.face.loadPage(TAB_ID, FILE, 1, h.signal, 'v1')
  h.pages.take().resolve(page(1, ['one'], false))
  await drain()
  h.face.loadEdit(TAB_ID, FILE, h.signal, 'v1')
  h.reads.take().resolve(complete(body))
  await drain()
  return h
}

/** Type and start saving `text`; the write waits for the spec. */
function startSave(h: Bench, text: string) {
  h.face.setDirty(TAB_ID, true)
  const saved = h.face.saveEdit(TAB_ID, FILE, h.signal, text)
  return { saved, write: h.writes.take() }
}

/** Save `text` and report it clean once it is stored, as the viewer does when nothing else was typed. */
async function save(h: Bench, text: string, answer: RemoteResult<WorkspaceFileStat>): Promise<boolean> {
  const { saved, write } = startSave(h, text)
  write.resolve(answer)
  const stored = await saved
  if (stored) h.face.setDirty(TAB_ID, false)
  return stored
}

/** Save `text` over a file whose version changed, which makes the face compare `disk` with what the draft is based on. */
async function saveOver(h: Bench, text: string, disk: RemoteResult<DocumentFileBytes>) {
  const { saved, write } = startSave(h, text)
  write.resolve(conflicting)
  await drain()
  h.reads.take().resolve(disk)
  await drain()
  return saved
}
const theirs = complete('theirs\n', 'theirs')
const unreadable: RemoteResult<DocumentFileBytes> = { ok: true, value: {
  absolutePath: ABSOLUTE_PATH, version: 'v1', offset: 0, eof: true, bytes: 1,
  data: Object.assign(new Blob(), { arrayBuffer: () => Promise.reject(new Error('gone')) }),
} }

it('has one state at a time, and only a clean draft can be left or follow the disk', () => {
  const draft = { document: { bom: '', eol: '\n' } as const, dirty: false, saving: false, conflict: false }
  expect([undefined, draft].map(editPhase)).toEqual(['clean', 'clean'])
  // A pending save may already have changed the disk, so its text is unsaved also once every change is undone.
  for (const change of [{ dirty: true }, { saving: true }, { dirty: true, saving: true }]) {
    expect(editPhase({ ...draft, ...change })).toBe('unsaved')
    expect(editPhase({ ...draft, ...change, conflict: true })).toBe('conflict')
  }
  expect(editPhase({ ...draft, conflict: true })).toBe('conflict')
})

describe('starting to edit', () => {
  it('replaces the loaded pages with the complete text, and drops a page that arrives later', async () => {
    const h = bench()
    h.face.loadPage(TAB_ID, FILE, 1, h.signal, 'v1')
    h.pages.take().resolve(page(1, ['one', 'two'], false))
    await drain()
    h.face.loadPage(TAB_ID, FILE, 3, h.signal, 'v1')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v1')
    expect(h.tab()).toMatchObject({ loading: true, pages: { 1: { text: 'one\ntwo' } } })
    expect(h.tab()?.edit).toBeUndefined()

    h.reads.take().resolve(complete('one\r\ntwo\r\nthree', 'v2'))
    await drain()
    h.pages.take().resolve(page(3, ['three'], true))
    await drain()
    expect(h.tab()).toMatchObject({
      pages: { 1: { text: 'one\ntwo\nthree', lines: 3 } }, eof: true, version: 'v2', loading: false,
      edit: { dirty: false, saving: false, conflict: false },
    })
    expect(Object.keys(h.tab()!.pages)).toEqual(['1'])
  })

  it.each([
    ['the Host cannot read it', offline, { kind: 'load', error: { message: 'offline' } }],
    ['it is not UTF-8', complete(Uint8Array.of(0x61, 0xff)), { kind: 'not-utf8' }],
    ['the browser cannot read the answer', unreadable, { kind: 'load', error: { message: 'Error: gone' } }],
  ] as const)('keeps the read-only preview when %s, and clears the reason with the next attempt', async (_case, answer, failure) => {
    const h = bench()
    h.face.loadPage(TAB_ID, FILE, 1, h.signal, 'v1')
    h.pages.take().resolve(page(1, ['one'], false))
    await drain()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v1')
    h.reads.take().resolve(answer)
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one' } }, eof: false, loading: false, editFailure: failure })
    expect(h.tab()?.edit).toBeUndefined()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v1')
    expect(h.tab()?.editFailure).toBeUndefined()
  })
})

describe('saving', () => {
  it('writes the BOM and line ending of the file back over the version the draft is based on, save after save', async () => {
    const h = await editing('\ufeffa\r\n')
    const { document } = h.tab()!.edit!
    expect(await save(h, 'b\n', stat('v2'))).toBe(true)
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'b\n' } }, version: 'v2', edit: { dirty: false, saving: false } })
    expect(await save(h, 'c\n', stat('v3'))).toBe(true)
    expect(h.write.mock.calls.map(([file, data, expectedVersion]) => [file, [...data], expectedVersion])).toEqual([
      [FILE, [0xef, 0xbb, 0xbf, 0x62, 13, 10], 'v1'],
      [FILE, [0xef, 0xbb, 0xbf, 0x63, 13, 10], 'v2'],
    ])
    // The editor goes on with the document it has, and with it the undo history.
    expect(h.tab()?.edit?.document).toBe(document)

    // Metadata may still report the version that was loaded, or already the one that was saved.
    for (const version of ['v1', 'v3']) expect(diskChanged(h.tab()!, version)).toBe(false)
    h.announce('v2')
    h.face.exitEdit(TAB_ID)
    h.announce('v3')
    expect(h.tab()?.resourcesDirty).toBe(false)
    h.announce('v4')
    expect(h.tab()?.resourcesDirty).toBe(true)
  })

  it('leaves text that was typed after the save began unsaved', async () => {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    write.resolve(stat('v2'))
    await expect(saved).resolves.toBe(true)
    expect(h.tab()).toMatchObject({ version: 'v2', edit: { dirty: true, saving: false } })
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(true)
  })

  it('goes on with the draft when the renderer asks for the face again', async () => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    const saved = h.injectAgain().saveEdit(TAB_ID, FILE, h.signal, 'two\n')
    h.writes.take().resolve(stat('v2'))
    await expect(saved).resolves.toBe(true)
  })

  it('keeps the draft and its base after a failure', async () => {
    const h = await editing()
    expect(await save(h, 'two\n', offline)).toBe(false)
    expect(h.tab()).toMatchObject({
      pages: { 1: { text: 'one\n' } }, version: 'v1', editFailure: { kind: 'save', error: { message: 'offline' } },
      edit: { dirty: true, saving: false, conflict: false },
    })
    expect(await save(h, 'two\n', stat('v2'))).toBe(true)
    expect(h.tab()?.editFailure).toBeUndefined()
  })

  it.each(['read-only', 'closed', 'unknown'] as const)('does nothing for a tab that is %s', async (state) => {
    const h = await editing()
    const tabId = state === 'unknown' ? 'tab-9' as TabId : TAB_ID
    if (state === 'read-only') h.face.exitEdit(tabId)
    if (state === 'closed') h.live.abort()
    const before = h.tabs()
    h.face.setDirty(tabId, true)
    h.face.exitEdit(tabId)
    await expect(h.face.saveEdit(tabId, FILE, h.signal, 'two')).resolves.toBe(false)
    if (state === 'closed') h.face.loadEdit(tabId, FILE, h.signal)
    expect(h.tabs()).toEqual(before)
    expect(h.write).not.toHaveBeenCalled()
  })
})

/** Save `text` in a conflict, which overwrites what the disk holds; the check of its version waits for the spec. */
async function overwrite(h: Bench, text: string) {
  await saveOver(h, text, theirs)
  expect(editPhase(h.tab()?.edit)).toBe('conflict')
  const saved = h.face.saveEdit(TAB_ID, FILE, h.signal, text)
  expect(h.tab()?.edit).toMatchObject({ saving: true, conflict: true })
  return { saved, check: h.stats.take() }
}

describe('saving in a conflict', () => {
  it.each([
    ['the version now on disk', stat('latest'), 'latest'],
    ['nothing after a deletion', missing, null],
  ] as const)('replaces %s, and ends the conflict', async (_case, found, replaced) => {
    const h = await editing()
    const { saved, check } = await overwrite(h, 'mine\n')
    check.resolve(found)
    await drain()
    expect(h.write.mock.lastCall?.[2]).toBe(replaced)
    h.writes.take().resolve(stat('v2'))
    await expect(saved).resolves.toBe(true)
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'mine\n' } }, version: 'v2', edit: { saving: false, conflict: false } })
    await save(h, 'mine again\n', stat('v3'))
    expect(h.write.mock.lastCall?.[2]).toBe('v2')
  })

  it.each(['the check fails', 'the write fails', 'the file changes again'] as const)('stays in conflict when %s', async (outcome) => {
    const h = await editing()
    const { saved, check } = await overwrite(h, 'mine\n')
    check.resolve(outcome === 'the check fails' ? offline : stat('latest'))
    await drain()
    if (outcome !== 'the check fails') h.writes.take().resolve(outcome === 'the write fails' ? offline : conflicting)
    await drain()
    if (outcome === 'the file changes again') h.reads.take().resolve(complete('theirs again\n', 'later'))
    await expect(saved).resolves.toBe(false)
    expect(h.write).toHaveBeenCalledTimes(outcome === 'the check fails' ? 1 : 2)
    expect(editPhase(h.tab()?.edit)).toBe('conflict')
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, version: 'v1' })
    if (outcome === 'the file changes again') expect(h.tab()?.editFailure).toBeUndefined()
    else expect(h.tab()?.editFailure).toMatchObject({ kind: 'save', error: { message: 'offline' } })
  })

  it.each(['a reload', 'the end of edit mode'] as const)('LT-01: writes nothing once %s has replaced it while it checks the disk', async (then) => {
    const h = await editing()
    const { saved, check } = await overwrite(h, 'mine\n')
    if (then === 'a reload') {
      h.face.loadEdit(TAB_ID, FILE, h.signal, 'v5', true)
      h.reads.take().resolve(complete('disk\n', 'v5'))
      await drain()
    } else {
      h.face.exitEdit(TAB_ID)
    }
    const after = h.tab()
    check.resolve(stat('latest'))
    await expect(saved).resolves.toBe(false)
    expect(h.write).toHaveBeenCalledOnce()
    expect(h.tab()).toBe(after)
  })

  it('leaves the conflict when the file cannot be read instead', async () => {
    const h = await editing()
    await saveOver(h, 'mine\n', theirs)
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'theirs', true)
    h.reads.take().resolve(offline)
    await drain()
    expect(h.tab()).toMatchObject({
      editFailure: { kind: 'load', error: { message: 'offline' } }, loading: false, edit: { dirty: true, conflict: true },
    })
    expect(diskChanged(h.tab()!, 'theirs')).toBe(true)
  })
})

describe('a version that changed', () => {
  it.each([false, true])('keeps the text and its undo history when the content is the same, with unsaved text: %s', async (dirty) => {
    const h = await editing()
    h.face.setDirty(TAB_ID, dirty)
    const { document } = h.tab()!.edit!
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'touched')
    h.reads.take().resolve(complete('one\n', 'touched'))
    await drain()
    expect(h.tab()).toMatchObject({
      version: 'touched', loading: false, edit: { dirty, conflict: false },
    })
    expect(h.tab()?.edit?.document).toBe(document)
    expect(diskChanged(h.tab()!, 'touched')).toBe(false)
    await save(h, 'mine\n', stat('v2'))
    expect(h.write.mock.lastCall?.[2]).toBe('touched')
  })

  it.each([
    ['holds other content', theirs, undefined],
    ['is gone', missing, undefined],
    ['cannot be read', offline, { kind: 'load', observedVersion: 'theirs' }],
  ] as const)('is a conflict with unsaved text when it %s', async (_case, answer, editFailure) => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'theirs')
    h.reads.take().resolve(answer)
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, edit: { dirty: true, conflict: true } })
    // Undoing the changes ends neither the conflict nor the reason why the file could not be read.
    h.face.setDirty(TAB_ID, false)
    expect(editPhase(h.tab()?.edit)).toBe('conflict')
    if (editFailure === undefined) expect(h.tab()?.editFailure).toBeUndefined()
    else expect(h.tab()?.editFailure).toMatchObject(editFailure)
    // The preview still has to show the other content once edit mode has ended.
    h.face.exitEdit(TAB_ID)
    expect(diskChanged(h.tab()!, 'theirs')).toBe(true)
  })

  it('is replaced by a save once the content turns out to be the same', async () => {
    const h = await editing()
    const { saved, write } = startSave(h, 'mine\n')
    write.resolve(conflicting)
    await drain()
    h.reads.take().resolve(complete('one\n', 'touched'))
    await drain()
    h.writes.take().resolve(stat('v2'))
    await expect(saved).resolves.toBe(true)
    expect(h.write.mock.calls.map(call => call[2])).toEqual(['v1', 'touched'])
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'mine\n' } }, version: 'v2', edit: { conflict: false } })
  })

  it.each(['the refusal', 'the content'] as const)('LT-06: is left alone when edit mode ends before %s arrives', async (pending) => {
    const h = await editing()
    const { saved, write } = startSave(h, 'mine\n')
    if (pending === 'the refusal') h.face.exitEdit(TAB_ID)
    write.resolve(conflicting)
    await drain()
    if (pending === 'the content') {
      const read = h.reads.take()
      h.face.exitEdit(TAB_ID)
      read.resolve(complete('one\n', 'touched'))
    }
    await expect(saved).resolves.toBe(false)
    expect(h.write).toHaveBeenCalledOnce()
    expect(h.tab()?.edit).toBeUndefined()
  })
})

describe('races', () => {
  it('LT-01: a page that loads while a file is edited is no other document to the editor', async () => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    const { edit } = h.tab()!
    h.face.loadPage(TAB_ID, FILE, 2, h.signal, 'v1')
    h.pages.take().resolve(page(2, ['two'], true))
    await drain()
    expect(h.tab()?.edit).toBe(edit)
  })

  it('LT-04: a second save while one is pending never reaches the Host', async () => {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    await expect(h.face.saveEdit(TAB_ID, FILE, h.signal, 'two\n')).resolves.toBe(false)
    write.resolve(stat('v2'))
    await expect(saved).resolves.toBe(true)
    expect(h.write).toHaveBeenCalledOnce()
  })

  it('LT-07: a reload that fails while a save is pending unlocks the draft', async () => {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v1', true)
    expect(write.signal.aborted).toBe(true)
    h.reads.take().resolve(missing)
    await drain()
    write.resolve(stat('v2'))
    await expect(saved).resolves.toBe(false)
    expect(h.tab()).toMatchObject({
      pages: { 1: { text: 'one\n' } }, version: 'v1', loading: false, edit: { dirty: true, saving: false },
    })
  })

  it('LT-01: a reload replaces the draft, and the answer of the save it abandoned changes nothing', async () => {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v5', true)
    h.reads.take().resolve(complete('disk\n', 'v5'))
    await drain()
    const reloaded = h.tab()
    expect(reloaded).toMatchObject({ pages: { 1: { text: 'disk\n' } }, edit: { dirty: false, saving: false } })
    write.resolve(stat('v2'))
    await expect(saved).resolves.toBe(false)
    expect(h.tab()).toBe(reloaded)
  })

  it('LT-07: typing during an automatic reload keeps the typed text, and the change on disk becomes a conflict', async () => {
    const h = await editing()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v2')
    expect(h.tab()?.editLoading).toBe('refresh')
    h.face.setDirty(TAB_ID, true)
    expect(h.tab()?.loading).toBe(true)
    h.reads.take().resolve(complete('disk\n', 'v2'))
    await drain()
    expect(h.tab()).toMatchObject({
      pages: { 1: { text: 'one\n' } }, loading: false, edit: { dirty: true, conflict: true },
    })
  })

  it('LT-07: a reload that the user asked for drops the text it was asked to drop, whatever is typed meanwhile', async () => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    const { document } = h.tab()!.edit!
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v2', true)
    expect(h.tab()?.editLoading).toBe('replace')
    h.face.setDirty(TAB_ID, false)
    h.face.setDirty(TAB_ID, true)
    h.reads.take().resolve(complete('one\n', 'v2'))
    await drain()
    expect(h.tab()?.edit).toMatchObject({ dirty: false, conflict: false })
    // The text is the one it was before, so only another object tells the editor to drop what was typed.
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, edit: { document } })
    expect(h.tab()?.edit?.document).not.toBe(document)
  })

  it.each(['typing', 'undoing the change'] as const)('LT-03: %s during a save neither cancels it nor lets the tab go', async (then) => {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    h.face.setDirty(TAB_ID, false)
    if (then === 'typing') h.face.setDirty(TAB_ID, true)
    expect(write.signal.aborted).toBe(false)
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(true)
    write.resolve(stat('v2'))
    await expect(saved).resolves.toBe(true)
    // The disk holds the saved text; the viewer has not compared its own with that yet.
    expect(editPhase(h.tab()?.edit)).toBe('unsaved')
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(true)
  })

  it('LT-01: metadata that lags behind a reload reports no change', async () => {
    const h = await editing()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v2')
    h.reads.take().resolve(complete('disk\n', 'v3'))
    await drain()
    expect(['v2', 'v3', 'v4'].map(version => diskChanged(h.tab()!, version))).toEqual([false, false, true])
  })

  it.each(['exit', 'close'] as const)('LT-06: %s during a save drops its late answer', async (leave) => {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    if (leave === 'exit') h.face.exitEdit(TAB_ID)
    else h.live.abort()
    expect(write.signal.aborted).toBe(true)
    write.resolve(stat('v2'))
    await expect(saved).resolves.toBe(false)
    expect(h.tab()?.edit).toBeUndefined()
    expect(h.tab()?.pages[1]?.text).toBe(leave === 'close' ? undefined : 'one\n')
  })

  it.each([
    ['ending edit mode', (h: Bench) => { h.face.exitEdit(TAB_ID) }],
    ['reloading the preview', (h: Bench) => { h.face.reloadPages(TAB_ID, FILE, h.signal, 'v1') }],
    ['switching the viewer', (h: Bench) => { h.face.prepareRenderer(TAB_ID, h.signal, 'office') }],
  ])('LT-06: %s while the complete file loads keeps edit mode from starting', async (_case, leave) => {
    const h = bench()
    h.face.loadPage(TAB_ID, FILE, 1, h.signal, 'v1')
    h.pages.take().resolve(page(1, ['one'], false))
    await drain()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v1')
    const read = h.reads.take()
    leave(h)
    const left = h.tab()
    expect(read.signal.aborted).toBe(true)
    read.resolve(complete('one\n'))
    await drain()
    expect(h.tab()).toBe(left)
    expect(h.tab()?.edit).toBeUndefined()
  })
})

describe('closing an unsaved tab', () => {
  it('asks and keeps the Session while the draft has unsaved changes, and stops once they are gone', async () => {
    const h = await editing()
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(false)
    expect(h.held).toEqual([])
    h.face.setDirty(TAB_ID, true)
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(true)
    expect(h.tab()?.closing).toBe(true)
    expect(h.held).toEqual([SESSION])
    h.face.setDirty(TAB_ID, false)
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(false)
    expect(h.held).toEqual([])

    await save(h, 'two\n', stat('v2'))
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(false)
    h.face.setDirty(TAB_ID, true)
    h.face.exitEdit(TAB_ID)
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(false)
  })

  it.each(['close', 'viewer change'] as const)('forgets the draft after a %s', async (leave) => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    if (leave === 'close') h.live.abort()
    else h.face.prepareRenderer(TAB_ID, h.signal, 'office')
    expect(h.unsaved.ask(SESSION, TAB_ID)).toBe(false)
    expect(h.held).toEqual([])
  })
})
