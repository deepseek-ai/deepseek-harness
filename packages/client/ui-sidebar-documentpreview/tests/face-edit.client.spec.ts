/**
 * Edit mode through `textFace`: what a load shows, what a save sends, how the draft follows the file's metadata, who is
 * asked before it is dropped, and races staged with manually settled reads, writes, and version checks (`LT-01`,
 * `LT-04`, `LT-06`, `LT-07`).
 */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceFileStat, WorkspaceFileText } from '@deepseek-ai/dsh-api-workspace-files/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ResourceSnapshot, Resources } from '@deepseek-ai/dsh-client-resources/client'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { textFace, type DocumentEditing } from '../src/client/face.ts'
import type { DocumentFileBytes, ReadDocumentBytes, ReadWorkspaceFilePage, StatDocument, WriteDocumentBytes } from '../src/client/rpc.ts'
import { createTextStore, diskChanged, editPhase } from '../src/client/store.ts'
import { UnsavedTabs } from '../src/client/unsaved.ts'
import { ABSOLUTE_PATH, ADDRESS, FILE, PATH, SESSION, TAB_ID, complete, page, stat } from './fixtures.client.ts'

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
    count: () => pending.length,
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
  const source = vi.fn<Resources['source']>(() => metadata)
  const resources: Resources = { source, register: () => () => {}, pin: () => {} }
  const pages = staged<WorkspaceFileText>()
  const reads = staged<DocumentFileBytes>()
  const writes = staged<WorkspaceFileStat>()
  const stats = staged<WorkspaceFileStat>()
  const write = vi.fn<WriteDocumentBytes>((_file, _data, _options, signal) => writes.push(signal))
  const unsaved = new UnsavedTabs()
  const release = vi.fn()
  const retain = vi.fn<NonNullable<DocumentEditing['retain']>>(() => release)
  const live = new AbortController()
  onTestFinished(() => { live.abort() })
  const inject = textFace(
    vi.fn<ReadWorkspaceFilePage>((_session, _location, _offset, signal) => pages.push(signal)),
    vi.fn<ReadDocumentBytes>((_file, signal) => reads.push(signal)),
    resources,
    { write, stat: vi.fn<StatDocument>((_file, signal) => stats.push(signal)), unsaved, retain },
  )
  const face = inject(SESSION, instance.actions)
  face.setResources(TAB_ID, [ADDRESS], live.signal)
  return {
    face, pages, reads, writes, stats, write, unsaved, retain, release, source, metadata, live,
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

it('orders draft states with saving first, then conflict, unsaved, and clean', () => {
  const draft = { document: { bom: '', eol: '\n' } as const, dirty: false, saving: false, outsideChange: false }
  expect([undefined, draft].map(editPhase)).toEqual(['clean', 'clean'])
  expect(editPhase({ ...draft, dirty: true })).toBe('unsaved')
  for (const dirty of [false, true]) {
    expect(editPhase({ ...draft, dirty, saveConflict: 'modified' as const })).toBe('conflict')
    expect(editPhase({ ...draft, dirty, saving: true })).toBe('saving')
    expect(editPhase({ ...draft, dirty, saving: true, saveConflict: 'deleted' as const })).toBe('saving')
  }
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
      edit: { dirty: false, saving: false, outsideChange: false },
    })
    expect(Object.keys(h.tab()!.pages)).toEqual(['1'])
  })
})

describe('saving', () => {
  it('writes the BOM and line ending of the file back over the version the draft is based on, save after save', async () => {
    const h = await editing('\ufeffa\r\n')
    const { document } = h.tab()!.edit!
    expect(await save(h, 'b\n', stat('v2'))).toBe(true)
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'b\n' } }, version: 'v2', edit: { dirty: false, saving: false } })
    expect(await save(h, 'c\n', stat('v3'))).toBe(true)
    expect(h.write.mock.calls.map(([file, data, options]) => [file, [...data], options])).toEqual([
      [FILE, [0xef, 0xbb, 0xbf, 0x62, 13, 10], { kind: 'replace', baseVersion: 'v1' }],
      [FILE, [0xef, 0xbb, 0xbf, 0x63, 13, 10], { kind: 'replace', baseVersion: 'v2' }],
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

  it('goes on with the draft when the renderer asks for the face again', async () => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    const saved = h.injectAgain().saveEdit(TAB_ID, FILE, h.signal, 'two\n')
    h.writes.take().resolve(stat('v2'))
    await expect(saved).resolves.toBe(true)
  })

  it.each(['read-only', 'closed', 'unknown'] as const)('does nothing for a tab that is %s', async (state) => {
    const h = await editing()
    const tabId = state === 'unknown' ? 'tab-9' as TabId : TAB_ID
    if (state === 'read-only') h.face.exitEdit(tabId)
    if (state === 'closed') h.live.abort()
    const before = h.tabs()
    h.face.setDirty(tabId, true)
    h.face.cancelSaveConflict(tabId)
    h.face.exitEdit(tabId)
    await expect(h.face.saveEdit(tabId, FILE, h.signal, 'two')).resolves.toBe(false)
    if (state === 'closed') {
      h.face.loadEdit(tabId, FILE, h.signal)
      h.face.toggleAutoRefresh(tabId, h.signal)
    }
    await expect(h.face.confirmLeave(tabId)).resolves.toBe(true)
    expect(h.tabs()).toEqual(before)
    expect(h.write).not.toHaveBeenCalled()
  })
})

/** Save `text` as a force save after a conflict; the check of the disk version waits for the spec. */
async function forceSave(h: Bench, text: string) {
  await saveOver(h, text, theirs)
  expect(editPhase(h.tab()?.edit)).toBe('conflict')
  expect(h.tab()?.edit?.saveConflict).toBe('modified')
  const saved = h.face.saveEdit(TAB_ID, FILE, h.signal, text)
  expect(h.tab()?.edit).toMatchObject({ saving: true, saveConflict: undefined })
  expect(editPhase(h.tab()?.edit)).toBe('saving')
  return { saved, check: h.stats.take() }
}

describe('force saving after a conflict', () => {
  it.each(['the check fails', 'the write fails', 'the file changes again', 'the file disappears'] as const)('handles %s', async (outcome) => {
    const h = await editing()
    const { saved, check } = await forceSave(h, 'mine\n')
    check.resolve(outcome === 'the check fails' ? offline : stat('latest'))
    await drain()
    if (outcome !== 'the check fails') h.writes.take().resolve(outcome === 'the write fails' ? offline : conflicting)
    await drain()
    if (outcome === 'the file changes again') h.reads.take().resolve(complete('theirs again\n', 'later'))
    if (outcome === 'the file disappears') h.reads.take().resolve(missing)
    await expect(saved).resolves.toBe(false)
    expect(h.write).toHaveBeenCalledTimes(outcome === 'the check fails' ? 1 : 2)
    expect(h.write.mock.lastCall?.[2]).toEqual({ kind: 'replace', baseVersion: outcome === 'the check fails' ? 'v1' : 'latest' })
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, version: 'v1' })
    if (outcome === 'the file changes again' || outcome === 'the file disappears') {
      expect(editPhase(h.tab()?.edit)).toBe('conflict')
      expect(h.tab()?.edit?.saveConflict).toBe(outcome === 'the file disappears' ? 'deleted' : 'modified')
      expect(h.tab()?.editFailure).toBeUndefined()
    } else {
      expect(editPhase(h.tab()?.edit)).toBe('unsaved')
      expect(h.tab()?.editFailure).toMatchObject({ kind: 'save', error: { message: 'offline' } })
    }
  })

  it('LT-01: writes nothing once a reload has replaced it while it checks the disk', async () => {
    const h = await editing()
    const { saved, check } = await forceSave(h, 'mine\n')
    h.announce('v5')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v5', true)
    h.reads.take().resolve(complete('disk\n', 'v5'))
    await drain()
    const reloaded = h.tab()
    check.resolve(stat('latest'))
    await expect(saved).resolves.toBe(false)
    expect(h.write).toHaveBeenCalledOnce()
    expect(h.tab()).toBe(reloaded)
  })

  it('keeps the draft and reports the failure when reloading after a conflict fails', async () => {
    const h = await editing()
    await saveOver(h, 'mine\n', theirs)
    h.face.cancelSaveConflict(TAB_ID)
    expect(editPhase(h.tab()?.edit)).toBe('unsaved')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'theirs', true)
    h.reads.take().resolve(offline)
    await drain()
    expect(h.tab()).toMatchObject({
      editFailure: { kind: 'load', error: { message: 'offline' } }, loading: false, edit: { dirty: true },
    })
    expect(diskChanged(h.tab()!, 'theirs')).toBe(true)
  })
})

describe('a version that changed', () => {
  it('is replaced by a save once the content turns out to be the same', async () => {
    const h = await editing()
    const { saved, write } = startSave(h, 'mine\n')
    write.resolve(conflicting)
    await drain()
    h.reads.take().resolve(complete('one\n', 'touched'))
    await drain()
    h.writes.take().resolve(stat('v2'))
    await expect(saved).resolves.toBe(true)
    expect(h.write.mock.calls.map(call => call[2])).toEqual([
      { kind: 'replace', baseVersion: 'v1' }, { kind: 'replace', baseVersion: 'touched' },
    ])
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'mine\n' } }, version: 'v2', edit: { outsideChange: false, saveConflict: undefined } })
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
    h.announce('v5')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v5', true)
    h.reads.take().resolve(complete('disk\n', 'v5'))
    await drain()
    const reloaded = h.tab()
    expect(reloaded).toMatchObject({ pages: { 1: { text: 'disk\n' } }, edit: { dirty: false, saving: false } })
    write.resolve(stat('v2'))
    await expect(saved).resolves.toBe(false)
    expect(h.tab()).toBe(reloaded)
  })

  it('LT-07: typing during an automatic reload keeps the typed text, and raises the outside-change notice', async () => {
    const h = await editing()
    h.announce('v2')
    expect(h.tab()?.editLoading).toBe('refresh')
    h.face.setDirty(TAB_ID, true)
    expect(h.tab()?.loading).toBe(true)
    h.reads.take().resolve(complete('disk\n', 'v2'))
    await drain()
    expect(h.tab()).toMatchObject({
      pages: { 1: { text: 'one\n' } }, loading: false, edit: { dirty: true, outsideChange: true },
    })
    // The same disk version is not read again; a newer version is compared and can clear the notice when bytes match.
    h.announce('v2')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v2')
    expect(h.tab()?.loading).toBe(false)
    h.announce('v3')
    h.reads.take().resolve(complete('one\n', 'v3'))
    await drain()
    expect(h.tab()?.edit?.outsideChange).toBe(false)
  })

  it('LT-07: a reload that the user asked for drops the text it was asked to drop, whatever is typed meanwhile', async () => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    const { document } = h.tab()!.edit!
    h.announce('v2')
    const comparison = h.reads.take()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v2', true)
    expect(comparison.signal.aborted).toBe(true)
    expect(h.tab()?.editLoading).toBe('replace')
    h.face.setDirty(TAB_ID, false)
    h.face.setDirty(TAB_ID, true)
    h.reads.take().resolve(complete('one\n', 'v2'))
    await drain()
    expect(h.tab()?.edit).toMatchObject({ dirty: false, outsideChange: false })
    // The text is the one it was before, so only another object tells the editor to drop what was typed.
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, edit: { document } })
    expect(h.tab()?.edit?.document).not.toBe(document)
  })

  it('LT-01: metadata that lags behind a reload reports no change', async () => {
    const h = await editing()
    h.announce('v2')
    h.reads.take().resolve(complete('disk\n', 'v3'))
    await drain()
    expect(h.reads.count()).toBe(0)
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

describe('following the file on disk', () => {
  it('watches the address of the tab, takes over clean text, and stops with edit mode', async () => {
    const h = await editing()
    expect(h.source).toHaveBeenLastCalledWith(ADDRESS)
    const { document } = h.tab()!.edit!
    h.announce('v2')
    h.reads.take().resolve(complete('disk\n', 'v2'))
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'disk\n' } }, version: 'v2', edit: { dirty: false, outsideChange: false } })
    expect(h.tab()?.edit?.document).not.toBe(document)
    expect(h.retain).toHaveBeenCalledExactlyOnceWith(SESSION, TAB_ID)

    h.metadata.set({ status: 'failed', value: undefined, failure: missing.error })
    h.face.exitEdit(TAB_ID)
    h.announce('v3')
    expect(h.reads.count()).toBe(0)
  })

  it('derives the watched address from the file while the tab has named none', async () => {
    const h = bench()
    const tabId = 'tab-2' as TabId
    h.face.setResources(tabId, [], h.signal)
    h.source.mockClear()
    h.face.loadEdit(tabId, FILE, h.signal, 'v1')
    h.reads.take().resolve(complete('one\n'))
    await drain()
    expect(h.source).toHaveBeenCalledExactlyOnceWith(ADDRESS)
  })

  it('LT-09: catches up with versions reported while a complete read was in flight', async () => {
    const h = bench()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v1')
    h.announce('v2')
    h.reads.take().resolve(complete('one\n'))
    await drain()
    const refresh = h.reads.take()
    h.announce('v3')
    expect(h.reads.count()).toBe(0)
    refresh.resolve(complete('two\n', 'v2'))
    await drain()
    h.reads.take().resolve(complete('three\n', 'v3'))
    await drain()
    expect(h.reads.count()).toBe(0)
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'three\n' } }, version: 'v3', loading: false })
  })

  it('leaves clean text alone while automatic refresh is off, and catches up once it is on again', async () => {
    const h = await editing()
    h.face.toggleAutoRefresh(TAB_ID, h.signal)
    h.announce('v2')
    expect(h.reads.count()).toBe(0)
    // Unsaved text is still compared, because a save would run into the change.
    h.face.setDirty(TAB_ID, true)
    h.announce('v3')
    h.reads.take().resolve(complete('disk\n', 'v3'))
    await drain()
    expect(h.tab()?.edit?.outsideChange).toBe(true)
    h.face.setDirty(TAB_ID, false)
    expect(h.tab()?.edit?.outsideChange).toBe(false)
    expect(h.reads.count()).toBe(0)

    h.face.toggleAutoRefresh(TAB_ID, h.signal)
    expect(h.tab()?.autoRefresh).toBe(true)
    h.reads.take().resolve(complete('disk\n', 'v3'))
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'disk\n' } }, version: 'v3' })
  })

  it('takes over the disk once an outside change is no longer in the way of unsaved text', async () => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    h.announce('v2')
    h.reads.take().resolve(complete('disk\n', 'v2'))
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, edit: { dirty: true, outsideChange: true } })
    h.face.setDirty(TAB_ID, false)
    h.reads.take().resolve(complete('disk\n', 'v2'))
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'disk\n' } }, edit: { dirty: false, outsideChange: false } })
  })

  it('reads a version that failed to load only once', async () => {
    const h = await editing()
    h.announce('v2')
    h.reads.take().resolve(offline)
    await drain()
    h.announce('v2')
    expect(h.reads.count()).toBe(0)
    expect(h.tab()?.editFailure).toMatchObject({ kind: 'load', failedDiskVersion: 'v2' })
    h.announce('v3')
    expect(h.reads.count()).toBe(1)
  })

  it.each(['its own', 'another'] as const)('waits for a pending save before it compares %s version', async (writer) => {
    const h = await editing()
    const { saved, write } = startSave(h, 'mine\n')
    h.announce(writer === 'its own' ? 'v2' : 'theirs')
    expect(h.reads.count()).toBe(0)
    write.resolve(stat('v2'))
    await saved
    expect(h.reads.count()).toBe(writer === 'its own' ? 0 : 1)
  })

  it('compares a change that arrived during a force-save question once the user cancels it', async () => {
    const h = await editing()
    await saveOver(h, 'mine\n', theirs)
    h.announce('theirs')
    expect(h.reads.count()).toBe(0)
    h.face.cancelSaveConflict(TAB_ID)
    h.reads.take().resolve(theirs)
    await drain()
    expect(h.tab()?.edit).toMatchObject({ dirty: true, outsideChange: true, saveConflict: undefined })
  })
})

describe('leaving unsaved text', () => {
  const asking = (h: Bench) => h.tab()?.edit?.asking === true

  it('goes ahead at once while nothing is unsaved', async () => {
    const h = await editing()
    await expect(h.face.confirmLeave(TAB_ID)).resolves.toBe(true)
    expect(asking(h)).toBe(false)
  })

  it.each([true, false])('asks in the tab and passes the answer %s on, keeping the draft', async (confirmed) => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    const answer = h.face.confirmLeave(TAB_ID)
    expect(asking(h)).toBe(true)
    h.face.answerUnsaved(TAB_ID, confirmed)
    await expect(answer).resolves.toBe(confirmed)
    expect(asking(h)).toBe(false)
    expect(h.tab()?.edit?.dirty).toBe(true)
    // Whoever closes the tab from outside its body drops the draft before the tab goes.
    h.unsaved.discard(SESSION, TAB_ID)
    expect(h.tab()?.edit).toBeUndefined()
  })

  it.each([
    ['is allowed once a pending save stores the text', 'stored', true],
    ['stays open once a pending save fails', 'failed', undefined],
    ['is refused once the tab closes', 'closed', false],
  ] as const)('LT-07: an unanswered question %s', async (_case, outcome, settled) => {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    const answered = vi.fn()
    void h.face.confirmLeave(TAB_ID).then(answered)
    if (outcome === 'closed') h.live.abort()
    write.resolve(outcome === 'failed' ? offline : stat('v2'))
    // The viewer reports the stored text as clean when nothing else was typed.
    if (await saved) {
      expect(asking(h)).toBe(true)
      h.face.setDirty(TAB_ID, false)
    }
    await drain()
    if (settled === undefined) expect(answered).not.toHaveBeenCalled()
    else expect(answered).toHaveBeenCalledExactlyOnceWith(settled)
    expect(asking(h)).toBe(settled === undefined)
  })
})

it.each(['close', 'viewer change', 'exit'] as const)('lets the tab go on %s', async (leave) => {
  const h = await editing()
  h.face.setDirty(TAB_ID, true)
  expect(h.release).not.toHaveBeenCalled()
  if (leave === 'close') h.live.abort()
  else if (leave === 'exit') h.face.exitEdit(TAB_ID)
  else h.face.prepareRenderer(TAB_ID, h.signal, 'office')
  expect(h.unsaved.confirm(SESSION, TAB_ID)).toBeUndefined()
  expect(h.release).toHaveBeenCalledOnce()
})
