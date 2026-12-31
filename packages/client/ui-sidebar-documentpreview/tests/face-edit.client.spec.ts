/**
 * Edit mode through `textFace`: what a load shows, what a save sends, how the draft follows the file's metadata, who is
 * asked before it is dropped, and races staged with manually settled reads, writes, and version checks (`LT-01`,
 * `LT-04`, `LT-06`, `LT-07`, `LT-09`).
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

const drain = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })
const conflicting = { ok: false as const, error: new RemoteError('workspace-file/conflict', 'changed', { path: PATH }) }
const missing = { ok: false as const, error: new RemoteError('workspace-file/not-found', 'missing', { path: PATH }) }
const offline = { ok: false as const, error: new RemoteError('gateway/internal', 'offline', {}) }
const theirs = complete('theirs\n', 'theirs')

function bench() {
  const instance = createTextStore().create()
  const metadata = createSnapshotStore<ResourceSnapshot<WorkspaceFileStat>>({
    status: 'live', value: { absolutePath: ABSOLUTE_PATH, version: 'v1', bytes: 1 }, failure: undefined,
  })
  const source = vi.fn<Resources['source']>(() => metadata)
  const [pages, reads, writes, stats] = [
    staged<WorkspaceFileText>(), staged<DocumentFileBytes>(), staged<WorkspaceFileStat>(), staged<WorkspaceFileStat>(),
  ]
  const write = vi.fn<WriteDocumentBytes>((_file, _data, _options, signal) => writes.push(signal))
  const unsaved = new UnsavedTabs()
  const release = vi.fn()
  const retain = vi.fn<NonNullable<DocumentEditing['retain']>>(() => release)
  const notifyFailure = vi.fn<NonNullable<DocumentEditing['notifyFailure']>>()
  const live = new AbortController()
  onTestFinished(() => { live.abort() })
  const inject = textFace(
    vi.fn<ReadWorkspaceFilePage>((_session, _location, _offset, signal) => pages.push(signal)),
    vi.fn<ReadDocumentBytes>((_file, signal) => reads.push(signal)),
    { source, register: () => () => {}, pin: () => {} },
    {
      write, stat: vi.fn<StatDocument>((_file, signal) => stats.push(signal)), unsaved, retain, notifyFailure,
      tabState: (_sessionId, id) => instance.getSnapshot().byTab[id],
    },
  )
  const face = inject(SESSION, instance.actions)
  face.setResources(TAB_ID, [ADDRESS], live.signal)
  return {
    face, pages, reads, writes, stats, write, unsaved, retain, release, notifyFailure, source, metadata, live, signal: live.signal,
    injectAgain: () => inject(SESSION, instance.actions),
    tabs: () => instance.getSnapshot().byTab,
    tab: () => instance.getSnapshot().byTab[TAB_ID],
    announce: (version: string) => {
      metadata.set({ status: 'live', value: { absolutePath: ABSOLUTE_PATH, version, bytes: 1 }, failure: undefined })
    },
  }
}
type Bench = ReturnType<typeof bench>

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

const startSave = (h: Bench, text: string, face = h.face) => {
  h.face.setDirty(TAB_ID, true)
  return { saved: face.saveEdit(TAB_ID, FILE, h.signal, text), write: h.writes.take() }
}

async function saveOver(h: Bench, text: string, disk: RemoteResult<DocumentFileBytes>) {
  const { saved, write } = startSave(h, text)
  write.resolve(conflicting)
  await drain()
  h.reads.take().resolve(disk)
  await drain()
  return saved
}

it('orders draft states with saving first, then conflict, unsaved, and clean', () => {
  const draft = { document: { bom: '', eol: '\n' } as const, dirty: false, saving: false, outsideChange: false }
  expect([undefined, draft, { ...draft, dirty: true }].map(editPhase)).toEqual(['clean', 'clean', 'unsaved'])
  for (const dirty of [false, true]) {
    expect([
      editPhase({ ...draft, dirty, saveConflict: 'modified' }),
      editPhase({ ...draft, dirty, saving: true }),
      editPhase({ ...draft, dirty, saving: true, saveConflict: 'deleted' }),
    ]).toEqual(['conflict', 'saving', 'saving'])
  }
})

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

describe('saving and conflicts', () => {
  it('writes the BOM and line ending back over the base version across face re-injections', async () => {
    const h = await editing('\ufeffa\r\n')
    const { document } = h.tab()!.edit!
    for (const [text, version, face] of [['b\n', 'v2', h.face], ['c\n', 'v3', h.injectAgain()]] as const) {
      const { saved, write } = startSave(h, text, face)
      write.resolve(stat(version))
      await expect(saved).resolves.toBe(true)
      h.face.setDirty(TAB_ID, false)
    }
    expect(h.write.mock.calls.map(([file, data, options]) => [file, [...data], options])).toEqual([
      [FILE, [0xef, 0xbb, 0xbf, 0x62, 13, 10], { kind: 'replace', baseVersion: 'v1' }],
      [FILE, [0xef, 0xbb, 0xbf, 0x63, 13, 10], { kind: 'replace', baseVersion: 'v2' }],
    ])
    expect(h.tab()?.edit?.document).toBe(document)
    expect(['v1', 'v3'].map(version => diskChanged(h.tab()!, version))).toEqual([false, false])
    h.announce('v2')
    h.face.exitEdit(TAB_ID)
    h.announce('v3')
    expect(h.tab()?.resourcesDirty).toBe(false)
    h.announce('v4')
    expect(h.tab()?.resourcesDirty).toBe(true)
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
    if (state === 'closed') h.face.loadEdit(tabId, FILE, h.signal)
    await expect(h.face.confirmLeave(tabId)).resolves.toBe(true)
    expect(h.tabs()).toEqual(before)
    expect(h.write).not.toHaveBeenCalled()
    if (state === 'unknown') {
      h.face.toggleAutoRefresh(tabId)
      expect(h.tabs()[tabId]?.autoRefresh).toBe(false)
    }
  })

  it.each(['the check fails', 'the write fails', 'the file changes again', 'the file disappears'] as const)('force save handles when %s', async (outcome) => {
    const h = await editing()
    await saveOver(h, 'mine\n', theirs)
    expect(editPhase(h.tab()?.edit)).toBe('conflict')
    const saved = h.face.saveEdit(TAB_ID, FILE, h.signal, 'mine\n')
    expect(editPhase(h.tab()?.edit)).toBe('saving')
    h.stats.take().resolve(outcome === 'the check fails' ? offline : stat('latest'))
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
      expect(h.tab()?.edit?.saveConflict).toBe(outcome === 'the file disappears' ? 'deleted' : 'modified')
      expect(h.tab()?.editFailure).toBeUndefined()
    } else {
      expect(editPhase(h.tab()?.edit)).toBe('unsaved')
      expect(h.tab()?.editFailure).toMatchObject({ kind: 'save', error: { message: 'offline' } })
    }
  })

  it('replaces a changed version once its content turns out to be the same', async () => {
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

  it('announces each failed load and save once without a mounted preview, and none that succeeds, conflicts, or is abandoned', async () => {
    const h = await editing()
    for (const answer of [offline, offline, stat('v2')]) {
      const { saved, write } = startSave(h, 'mine\n')
      write.resolve(answer)
      await expect(saved).resolves.toBe(answer.ok)
    }
    await saveOver(h, 'mine again\n', theirs)
    const load = async (answer: RemoteResult<DocumentFileBytes>, leave?: () => void): Promise<void> => {
      h.face.loadEdit(TAB_ID, FILE, h.signal, 'v3', true)
      const read = h.reads.take()
      leave?.()
      read.resolve(answer)
      await drain()
    }
    await load(complete(Uint8Array.of(0xd6, 0xd0), 'v3'))
    await load(offline, () => { h.face.exitEdit(TAB_ID) })
    await load(offline)
    expect(h.notifyFailure.mock.calls).toEqual([
      [{ kind: 'save', error: offline.error }],
      [{ kind: 'save', error: offline.error }],
      [{ kind: 'not-utf8', failedDiskVersion: 'v3' }],
      [{ kind: 'load', error: offline.error, failedDiskVersion: 'v3' }],
    ])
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
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, version: 'v1', loading: false, edit: { dirty: true, saving: false } })
  })

  it.each(['save', 'force-save check'] as const)('LT-01: a reload replaces the draft and ignores the abandoned %s', async (pending) => {
    const h = await editing()
    if (pending === 'force-save check') await saveOver(h, 'two\n', theirs)
    else h.face.setDirty(TAB_ID, true)
    const saved = h.face.saveEdit(TAB_ID, FILE, h.signal, 'two\n')
    const call = pending === 'force-save check' ? h.stats.take() : h.writes.take()
    h.announce('v5')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v5', true)
    h.reads.take().resolve(complete('disk\n', 'v5'))
    await drain()
    const reloaded = h.tab()
    expect(reloaded).toMatchObject({ pages: { 1: { text: 'disk\n' } }, edit: { dirty: false, saving: false } })
    call.resolve(stat('v2'))
    await expect(saved).resolves.toBe(false)
    expect(h.write).toHaveBeenCalledOnce()
    expect(h.tab()).toBe(reloaded)
  })

  it('LT-07: typing during an automatic reload keeps the typed text, and raises the outside-change notice', async () => {
    const h = await editing()
    h.announce('v2')
    expect(h.tab()?.editLoading).toBe('refresh')
    h.face.setDirty(TAB_ID, true)
    h.reads.take().resolve(complete('disk\n', 'v2'))
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, loading: false, edit: { dirty: true, outsideChange: true } })
    h.announce('v2')
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v2')
    expect(h.tab()?.loading).toBe(false)
    h.announce('v3')
    h.reads.take().resolve(complete('one\n', 'v3'))
    await drain()
    expect(h.tab()?.edit?.outsideChange).toBe(false)
  })

  it('LT-07: a user reload drops the text it was asked to drop, whatever is typed meanwhile', async () => {
    const h = await editing()
    h.face.setDirty(TAB_ID, true)
    const { document } = h.tab()!.edit!
    h.announce('v2')
    const comparison = h.reads.take()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v2', true)
    expect([comparison.signal.aborted, h.tab()?.editLoading]).toEqual([true, 'replace'])
    h.face.setDirty(TAB_ID, false)
    h.face.setDirty(TAB_ID, true)
    h.reads.take().resolve(complete('one\n', 'v2'))
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'one\n' } }, edit: { document, dirty: false, outsideChange: false } })
    expect(h.tab()?.edit?.document).not.toBe(document)
  })

  it.each(['the refusal', 'the content'] as const)('LT-06: drops a conflicting save when edit mode ends before %s arrives', async (pending) => {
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
    expect([h.write.mock.calls.length, h.tab()?.edit]).toEqual([1, undefined])
  })

  it.each(['exit', 'close', 'viewer change'] as const)('LT-06: %s during a save drops its late answer and releases holds', async (leave) => {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    expect(h.release).not.toHaveBeenCalled()
    if (leave === 'exit') h.face.exitEdit(TAB_ID)
    else if (leave === 'close') h.live.abort()
    else h.face.prepareRenderer(TAB_ID, h.signal, 'office')
    expect(write.signal.aborted).toBe(true)
    write.resolve(stat('v2'))
    await expect(saved).resolves.toBe(false)
    expect([h.tab()?.edit, h.unsaved.confirm(SESSION, TAB_ID), h.release.mock.calls.length]).toEqual([undefined, undefined, 1])
    if (leave === 'exit') expect(h.tab()?.pages[1]?.text).toBe('one\n')
  })

  it.each([
    ['ending edit mode', (h: Bench) => { h.face.exitEdit(TAB_ID) }],
    ['reloading the preview', (h: Bench) => { h.face.reloadPages(TAB_ID, FILE, h.signal, 'v1') }],
    ['switching the viewer', (h: Bench) => { h.face.prepareRenderer(TAB_ID, h.signal, 'office') }],
  ])('LT-06: %s while the complete file loads keeps edit mode from starting', async (_case, leave) => {
    const h = bench()
    h.face.loadEdit(TAB_ID, FILE, h.signal, 'v1')
    const read = h.reads.take()
    leave(h)
    const left = h.tab()
    expect(read.signal.aborted).toBe(true)
    read.resolve(complete('one\n'))
    await drain()
    expect([h.tab(), h.tab()?.edit]).toEqual([left, undefined])
  })
})

describe('following the file on disk', () => {
  it('keeps the edited text over a version that is not UTF-8, and records the failure only until text is loaded again', async () => {
    const h = await editing()
    h.announce('binary')
    h.reads.take().resolve(complete(Uint8Array.of(0xd6, 0xd0), 'binary'))
    await drain()
    expect(h.tab()).toMatchObject({
      pages: { 1: { text: 'one\n' } }, version: 'v1', edit: { dirty: false },
      editFailure: { kind: 'not-utf8', failedDiskVersion: 'binary' },
    })
    h.announce('v2')
    h.reads.take().resolve(complete('two\n', 'v2'))
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'two\n' } }, version: 'v2' })
    expect(h.tab()?.editFailure).toBeUndefined()
  })

  it.each(['v1', undefined])('records a file that is not UTF-8 under the version its metadata reported when the read started (%s)', async (reported) => {
    const h = bench()
    h.face.loadEdit(TAB_ID, FILE, h.signal, reported)
    h.reads.take().resolve(complete(Uint8Array.of(0xd6, 0xd0), 'v2'))
    await drain()
    expect(h.tab()?.editFailure).toEqual({ kind: 'not-utf8', failedDiskVersion: reported })
    h.face.reloadPages(TAB_ID, FILE, h.signal, reported)
    expect(h.tab()?.editFailure).toBeUndefined()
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
    expect([h.reads.count(), h.tab()?.pages[1]?.text, h.tab()?.version]).toEqual([0, 'three\n', 'v3'])
  })

  it('LT-01: follows clean text when auto-refresh is on, reads a failed version once, and defers during save or conflict', async () => {
    const h = await editing()
    expect([h.source.mock.lastCall?.[0], h.retain.mock.calls]).toEqual([ADDRESS, [[SESSION, TAB_ID]]])
    const { document } = h.tab()!.edit!
    h.announce('v2')
    h.reads.take().resolve(complete('two\n', 'v3'))
    await drain()
    expect(h.reads.count()).toBe(0)
    expect(['v2', 'v3', 'v4'].map(version => diskChanged(h.tab()!, version))).toEqual([false, false, true])
    expect(h.tab()?.edit?.document).not.toBe(document)

    h.face.toggleAutoRefresh(TAB_ID)
    h.announce('v4')
    expect(h.reads.count()).toBe(0)
    h.face.setDirty(TAB_ID, true)
    h.announce('v5')
    h.reads.take().resolve(complete('five\n', 'v5'))
    await drain()
    expect(h.tab()?.edit?.outsideChange).toBe(true)
    h.face.setDirty(TAB_ID, false)
    expect(h.reads.count()).toBe(0)
    h.face.toggleAutoRefresh(TAB_ID)
    h.reads.take().resolve(complete('five\n', 'v5'))
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'five\n' } }, version: 'v5' })

    h.announce('v6')
    h.reads.take().resolve(offline)
    await drain()
    h.announce('v6')
    expect(h.reads.count()).toBe(0)
    h.announce('v7')
    h.reads.take().resolve(complete('seven\n', 'v7'))
    await drain()

    const own = startSave(h, 'eight\n')
    h.announce('v8')
    expect(h.reads.count()).toBe(0)
    own.write.resolve(stat('v8'))
    await own.saved
    h.face.setDirty(TAB_ID, false)
    expect(h.reads.count()).toBe(0)

    const concurrent = startSave(h, 'nine\n')
    h.announce('other')
    expect(h.reads.count()).toBe(0)
    concurrent.write.resolve(stat('v9'))
    await concurrent.saved
    expect(h.reads.count()).toBe(1)
    h.reads.take().resolve(complete('other\n', 'other'))
    await drain()

    await saveOver(h, 'mine\n', theirs)
    h.announce('theirs')
    expect(h.reads.count()).toBe(0)
    h.face.cancelSaveConflict(TAB_ID)
    h.reads.take().resolve(theirs)
    await drain()
    expect(h.tab()?.edit).toMatchObject({ dirty: true, outsideChange: true, saveConflict: undefined })
    h.face.setDirty(TAB_ID, false)
    h.reads.take().resolve(theirs)
    await drain()
    expect(h.tab()).toMatchObject({ pages: { 1: { text: 'theirs\n' } }, version: 'theirs' })

    h.metadata.set({ status: 'failed', value: undefined, failure: missing.error })
    h.face.exitEdit(TAB_ID)
    h.announce('v10')
    expect(h.reads.count()).toBe(0)
  })
})

it('LT-07: asks before leaving unsaved text and settles open questions across save, failure, and close', async () => {
  const clean = await editing()
  await expect(clean.face.confirmLeave(TAB_ID)).resolves.toBe(true)
  clean.face.setDirty(TAB_ID, true)
  const declined = clean.face.confirmLeave(TAB_ID)
  expect(clean.tab()?.edit?.asking).toBe(true)
  clean.face.answerUnsaved(TAB_ID, false)
  await expect(declined).resolves.toBe(false)
  clean.unsaved.discard(SESSION, TAB_ID)
  expect(clean.tab()?.edit).toBeUndefined()

  for (const [outcome, settled] of [['stored', true], ['failed', undefined], ['closed', false]] as const) {
    const h = await editing()
    const { saved, write } = startSave(h, 'two\n')
    const answered = vi.fn()
    void h.face.confirmLeave(TAB_ID).then(answered)
    if (outcome === 'closed') h.live.abort()
    write.resolve(outcome === 'failed' ? offline : stat('v2'))
    if (await saved) h.face.setDirty(TAB_ID, false)
    await drain()
    if (settled === undefined) expect(answered).not.toHaveBeenCalled()
    else expect(answered).toHaveBeenCalledExactlyOnceWith(settled)
    expect(h.tab()?.edit?.asking === true).toBe(settled === undefined)
  }
})
