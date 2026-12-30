// @vitest-environment jsdom
/** Editing in the assembled preview: the real code viewer and editor over scripted reads, writes, and file metadata. */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { PreviewEditor } from '@deepseek-ai/dsh-client-ui-code-viewer/src/client/editor.ts'
import type { FileNavigatorInput } from '@deepseek-ai/dsh-client-ui-sidebar-files/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextPreview, type TextPreviewProps } from '../src/client/TextPreview.tsx'
import { CodeBody } from '../src/client/code/CodeBody.tsx'
import type { DocumentBodyOwner, DocumentPreviewProps } from '../src/client/document/contract.ts'
import type { DocumentPreviewDefinition } from '../src/client/document/registry.ts'
import type { DocumentFileBytes } from '../src/client/rpc.ts'
import { installCodeMirrorGeometry } from './codemirror-geometry.ts'
import { ABSOLUTE_PATH, SESSION, TAB_ID, codeViewerFactory, complete, failure, harness, page, settle, stat } from './fixtures.client.ts'

const CODE_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
const ADDRESS = 'dsh-resource://file/session/s-1/work/demo.ts'
const OTHER_ADDRESS = 'dsh-resource://file/session/s-1/work/other.ts'
const FILE = { sessionId: SESSION, path: 'work/demo.ts' }

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const changed = new RemoteError('workspace-file/conflict', 'changed', { path: FILE.path })
const deleted = new RemoteError('workspace-file/not-found', 'deleted', { path: FILE.path })
const offline = new RemoteError('gateway/internal', 'offline', {})
const unreadable: RemoteResult<DocumentFileBytes> = { ok: true, value: {
  absolutePath: ABSOLUTE_PATH, version: 'v1', offset: 0, eof: true, bytes: 1,
  data: Object.assign(new Blob(), { arrayBuffer: () => Promise.reject(new Error('gone')) }),
} }
const refused = (error: RemoteFailure) => ({ ok: false as const, error })

/** The preview of one `.ts` file whose first page is version `v1`, with a second viewer to switch to. */
function openPreview() {
  onTestFinished(installCodeMirrorGeometry())
  const base = harness({ 1: page(1, ['const a = 1'], false) }, TAB_ID, ADDRESS)
  base.bytes.mockResolvedValue(complete('const a = 1\nconst b = 2\n'))
  let editor: PreviewEditor | undefined
  let ownerScrollportRef: DocumentBodyOwner['scrollportRef'] | undefined
  const scrollportRef: DocumentBodyOwner['scrollportRef'] = (scrollport, navigation) => {
    editor = navigation as PreviewEditor | undefined
    ownerScrollportRef?.(scrollport, navigation)
  }
  let openFile: ((address: string) => void) | undefined
  const code: DocumentPreviewDefinition = {
    id: CODE_ID, extensions: ['ts'], priority: 'builtin', title: () => 'Code', loading: 'text-pages', wrap: true, sourceLines: true,
  }
  let definitions = [code, { ...code, id: 'other-viewer', title: () => 'Other' }]
  const factory: PropsRenderFactories['renderFactorySlot'] = (name, input, options) => {
    if (name !== 'sidebar.files.navigator') return codeViewerFactory(name, input, options)
    openFile = (input as FileNavigatorInput).onOpen
    return null
  }
  const element = () => {
    const props = base.props()
    const renderSlot: TextPreviewProps['renderSlot'] = (key: string, input: unknown, options?: { entryKey?: string }) => {
      if (key !== 'sidebar.right.tab.document') return null
      if (options?.entryKey !== CODE_ID) return createElement('div', { 'data-other-viewer': '' })
      const owner = input as DocumentBodyOwner
      ownerScrollportRef = owner.scrollportRef
      return createElement(CodeBody, {
        ...props as Omit<DocumentPreviewProps, keyof DocumentBodyOwner>, ...owner, scrollportRef, renderFactorySlot: factory,
        t: (key: string) => key,
      })
    }
    return (
      <TextPreview {...props} useDocumentPreviews={select => select(definitions)} renderSlot={renderSlot} renderFactorySlot={factory} />
    )
  }
  let view = render(element())
  const get = (marker: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-${marker}]`)
  const click = async (marker: string): Promise<void> => {
    const button = await waitFor(() => {
      const button = get(marker)
      expect(button, marker).toHaveProperty('disabled', false)
      return button!
    })
    await act(async () => { fireEvent.click(button) })
  }
  return {
    base, bytes: base.bytes, ...base.access, tabActions: base.tabActions, get, click,
    edit: async () => {
      await click('code-viewer-edit')
      await waitFor(() => { expect(get('code-viewer-editing')).not.toBeNull() })
    },
    text: () => editor?.view.state.doc.toString(),
    /** Whether the tab is marked as holding unsaved changes. */
    dirty: () => base.access.marks() > 0,
    /** The portal toast (`role="alert"`) rendered in `document.body`, if any. */
    toast: () => screen.queryAllByRole('alert').find(node => node.parentElement === document.body),
    type: (value: string) => {
      act(() => { editor!.view.dispatch({ changes: { from: 0, to: editor!.view.state.doc.length, insert: value } }) })
    },
    undo: () => { fireEvent.keyDown(editor!.view.contentDOM, { key: 'z', ctrlKey: true }) },
    openFile: (address: string) => { act(() => { openFile!(address) }) },
    installViewer: () => {
      definitions = [{ ...code, id: 'new-viewer', title: () => 'New' }, ...definitions]
      view.rerender(element())
    },
    confirm: () => {
      let answer: Promise<boolean> | undefined
      act(() => { answer = base.access.unsaved.confirm(SESSION, TAB_ID) })
      return answer
    },
    disk: (next: string | RemoteFailure) => {
      act(() => {
        base.setFailure(typeof next === 'string' ? undefined : next)
        if (typeof next === 'string') base.setVersion(next)
      })
      view.rerender(element())
    },
    rerender: () => { view.rerender(element()) },
    /** Switch away from the tab and back, which unmounts a read-only body. */
    remount: () => {
      view.unmount()
      view = render(element())
    },
  }
}

describe('editing a code preview', () => {
  it('edits the complete file after previewing its first page, and names what kept a save from the disk', async () => {
    const h = openPreview()
    await waitFor(() => { expect(h.text()).toBe('const a = 1') })
    await h.edit()
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
    expect(h.get('textpreview-more')).toBeNull()

    h.type('mine\n')
    h.write.mockResolvedValueOnce(refused(offline))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.saveFailed(message=offline)') })
    h.write.mockResolvedValueOnce(refused(new RemoteError('workspace-file/too-large', 'big', { path: FILE.path, limit: 1024 })))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.editTooLarge(limit=1 KB)') })
    h.write.mockResolvedValueOnce(refused(changed))
    h.bytes.mockResolvedValueOnce(complete('theirs\n', 'theirs'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('textpreview-force-save-confirm')).not.toBeNull() })
    expect(h.toast()).toBeUndefined()
    h.stat.mockResolvedValueOnce(refused(offline))
    await h.click('textpreview-force-save-confirm')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.saveFailed(message=offline)') })
    expect(h.dirty()).toBe(true)

    h.write.mockResolvedValueOnce(stat('v2'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.dirty()).toBe(false) })
    expect(h.toast()).toBeUndefined()
    expect(h.write.mock.lastCall?.slice(0, 3)).toEqual(
      [FILE, new TextEncoder().encode('mine\n'), { kind: 'replace', baseVersion: 'v1' }],
    )
    await h.click('code-viewer-exit-edit')
    expect(h.text()).toBe('mine\n')
  })

  it.each([
    [refused(offline), 'error.unavailable(message=offline)'],
    [unreadable, 'error.unavailable(message=Error: gone)'],
  ])('stays read-only and says why when the complete file cannot be read, and tries again on request', async (answer, line) => {
    const h = openPreview()
    h.bytes.mockResolvedValueOnce(answer)
    await h.click('code-viewer-edit')
    await waitFor(() => { expect(h.toast()?.textContent).toBe(line) })
    expect(h.get('code-viewer-editing')).toBeNull()
    expect(h.text()).toBe('const a = 1')
    await h.edit()
    expect(h.toast()).toBeUndefined()
  })

  it('withdraws the Edit button from a file that is not UTF-8 until the disk holds another version or the reader reloads', async () => {
    const h = openPreview()
    const offered = () => h.get('code-viewer-edit') !== null
    await h.click('textpreview-tool="auto-refresh"')
    h.bytes.mockResolvedValueOnce(complete(Uint8Array.of(0xd6, 0xd0)))
    await h.click('code-viewer-edit')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.notUtf8') })
    expect([offered(), h.get('code-viewer-editing'), h.text()]).toEqual([false, null, 'const a = 1'])

    h.disk('v2')
    expect(offered()).toBe(true)
    h.disk('v1')
    expect(offered()).toBe(false)
    await h.click('textpreview-tool="reload"')
    await waitFor(() => { expect(offered()).toBe(true) })
    await h.edit()
    await h.click('code-viewer-exit-edit')
    expect(offered()).toBe(true)
  })

  it('withdraws the Edit button at once while metadata still reports the version before the one that is not UTF-8', async () => {
    const h = openPreview()
    h.bytes.mockResolvedValueOnce(complete(Uint8Array.of(0xd6, 0xd0), 'v2'))
    await h.click('code-viewer-edit')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.notUtf8') })
    expect(h.get('code-viewer-edit')).toBeNull()

    h.base.script(1, page(1, ['const a = 3'], true, 'v3'))
    h.disk('v3')
    await waitFor(() => { expect([h.text(), h.get('code-viewer-edit') !== null]).toEqual(['const a = 3', true]) })
  })

  it('withdraws the Edit button from a file that is not UTF-8 without metadata until the reader reloads', async () => {
    const h = openPreview()
    await waitFor(() => { expect(h.get('code-viewer-edit')).not.toBeNull() })
    act(() => { h.base.setVersion(undefined) })
    h.rerender()
    h.bytes.mockResolvedValueOnce(complete(Uint8Array.of(0xd6, 0xd0)))
    await h.click('code-viewer-edit')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.notUtf8') })
    expect(h.get('code-viewer-edit')).toBeNull()
    await h.click('textpreview-tool="reload"')
    await waitFor(() => { expect(h.get('code-viewer-edit')).not.toBeNull() })
    expect(h.toast()).toBeUndefined()
  })

  it('withdraws the Edit button once a later page turns out not to be text', async () => {
    const h = openPreview()
    await waitFor(() => { expect(h.get('code-viewer-edit')).not.toBeNull() })
    h.base.script(2, failure('workspace-file/not-text'))
    await h.click('textpreview-more')
    await waitFor(() => { expect(h.get('textpreview-failed="workspace-file/not-text"')).not.toBeNull() })
    expect([h.get('code-viewer-edit'), h.text()]).toEqual([null, 'const a = 1'])
  })

  it('follows the disk when auto-refresh is on, announces changes when off, and retries only newer versions', async () => {
    const h = openPreview()
    await h.edit()
    await h.click('textpreview-tool="auto-refresh"')
    h.bytes.mockResolvedValue(complete('theirs\n', 'v2'))
    h.disk('v2')
    expect(h.get('textpreview-changed')).not.toBeNull()
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
    await h.click('textpreview-tool="auto-refresh"')
    await waitFor(() => { expect(h.text()).toBe('theirs\n') })
    expect(h.get('textpreview-changed')).toBeNull()

    h.bytes.mockResolvedValue(refused(offline))
    h.disk('v3')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.unavailable(message=offline)') })
    expect(h.get('textpreview-changed')).not.toBeNull()
    h.rerender()
    expect(h.bytes).toHaveBeenCalledTimes(3)

    h.bytes.mockResolvedValue(complete('theirs 2\n', 'v4'))
    h.disk('v4')
    await waitFor(() => { expect(h.text()).toBe('theirs 2\n') })
    expect(h.get('textpreview-changed')).toBeNull()
    expect(h.toast()).toBeUndefined()

    h.type('mine\n')
    h.bytes.mockResolvedValueOnce(refused(offline))
    await h.click('textpreview-tool="reload"')
    await h.click('textpreview-unsaved-discard')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.unavailable(message=offline)') })
    expect(h.text()).toBe('mine\n')
    expect(h.get('code-viewer-save')).toHaveProperty('disabled', false)

    const previousToast = h.toast()
    h.undo()
    h.bytes.mockResolvedValue(refused(offline))
    h.disk('v5')
    await waitFor(() => {
      expect(h.toast()?.textContent).toBe('error.unavailable(message=offline)')
      expect(h.toast()).not.toBe(previousToast)
    })
    h.base.script(1, page(1, ['theirs again'], true, 'v5'))
    await h.click('code-viewer-exit-edit')
    await waitFor(() => { expect(h.text()).toBe('theirs again') })
  })

  it('fades the global failure toast, replays consecutive identical failures, and skips retrying a dismissed version', async () => {
    const h = openPreview()
    await waitFor(() => { expect(h.get('code-viewer-edit')).not.toBeNull() })
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const flush = async (): Promise<void> => {
      await settle()
      await settle()
    }

    h.bytes.mockResolvedValueOnce(complete(Uint8Array.of(0xd6, 0xd0)))
    await act(async () => { fireEvent.click(h.get('code-viewer-edit')!) })
    await flush()
    expect(h.toast()?.textContent).toBe('error.notUtf8')
    act(() => { vi.advanceTimersByTime(3999) })
    expect(h.toast()?.textContent).toBe('error.notUtf8')
    act(() => { vi.advanceTimersByTime(1) })
    expect(h.toast()).toBeUndefined()
    h.rerender()
    expect(h.toast()).toBeUndefined()

    h.disk('v2')
    await flush()
    h.bytes.mockResolvedValueOnce(complete('const a = 1\n', 'v2'))
    await act(async () => { fireEvent.click(h.get('code-viewer-edit')!) })
    await flush()
    expect(h.get('code-viewer-editing')).not.toBeNull()

    h.bytes.mockResolvedValue(refused(offline))
    h.disk('v3')
    await flush()
    const firstToast = h.toast()
    expect(firstToast?.textContent).toBe('error.unavailable(message=offline)')
    act(() => { vi.advanceTimersByTime(3000) })

    // A second failure before the first finishes fading remounts the toast and restarts its 6s window.
    h.disk('v4')
    await flush()
    const secondToast = h.toast()
    expect(secondToast?.textContent).toBe('error.unavailable(message=offline)')
    expect(secondToast).not.toBe(firstToast)
    act(() => { vi.advanceTimersByTime(5999) })
    expect(h.toast()).toBe(secondToast)
    act(() => { vi.advanceTimersByTime(1) })
    expect(h.toast()).toBeUndefined()

    const callsBefore = h.bytes.mock.calls.length
    h.rerender()
    h.disk('v4')
    await flush()
    expect(h.toast()).toBeUndefined()
    expect(h.bytes).toHaveBeenCalledTimes(callsBefore)
  })

  it('stays silent about an announced failure when a read-only tab comes back, and announces the next one', async () => {
    const h = openPreview()
    h.bytes.mockResolvedValueOnce(refused(offline))
    await h.click('code-viewer-edit')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.unavailable(message=offline)') })
    h.remount()
    await act(async () => {})
    expect(h.toast()).toBeUndefined()

    h.bytes.mockResolvedValueOnce(complete(Uint8Array.of(0xd6, 0xd0)))
    await h.click('code-viewer-edit')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.notUtf8') })
    h.remount()
    await waitFor(() => { expect(h.text()).toBe('const a = 1') })
    expect([h.toast(), h.get('code-viewer-edit')]).toEqual([undefined, null])
  })

  it('keeps text unsaved that was typed while a save was pending', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    const answer = Promise.withResolvers<ReturnType<typeof stat>>()
    h.write.mockReturnValueOnce(answer.promise)
    await h.click('code-viewer-save')
    h.type('mine!\n')
    expect(h.get('code-viewer-save')).toHaveProperty('disabled', true)
    await act(async () => { answer.resolve(stat('v2')) })
    await waitFor(() => { expect(h.get('code-viewer-save')).toHaveProperty('disabled', false) })
    expect([h.text(), h.dirty(), h.confirm() instanceof Promise, h.get('textpreview-unsaved-discard') !== null])
      .toEqual(['mine!\n', true, true, true])
  })

  it('announces a load failure once without false conflict, and follows the disk again once edits are undone', async () => {
    const h = openPreview()
    await h.edit()
    h.bytes.mockResolvedValue(refused(offline))
    h.disk('v2')
    await waitFor(() => { expect(h.toast()?.textContent).toBe('error.unavailable(message=offline)') })
    h.type('mine\n')
    await act(async () => {})
    expect(h.bytes).toHaveBeenCalledTimes(2)
    expect(h.get('textpreview-conflict')).toBeNull()

    h.bytes.mockResolvedValue(complete('theirs\n', 'v3'))
    h.disk('v3')
    await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    expect(h.toast()).toBeUndefined()
    h.undo()
    await waitFor(() => { expect(h.text()).toBe('theirs\n') })
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.toast()).toBeUndefined()
    await h.click('code-viewer-exit-edit')
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
  })

  it.each(['stored', 'failed'] as const)('protects text undone during a %s save and keeps it unsaved afterwards', async (outcome) => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof h.write>>>()
    h.write.mockReturnValueOnce(answer.promise)
    await h.click('code-viewer-save')
    h.undo()
    await h.click('code-viewer-exit-edit')
    expect(h.get('textpreview-unsaved-discard')).not.toBeNull()
    if (outcome === 'stored') {
      await act(async () => { answer.resolve(stat('v2')) })
      await waitFor(() => { expect(h.get('code-viewer-save')).toHaveProperty('disabled', false) })
      expect(h.get('textpreview-unsaved-discard')).not.toBeNull()
    } else {
      await h.click('textpreview-unsaved-cancel')
      await act(async () => { answer.resolve(refused(offline)) })
      h.bytes.mockResolvedValue(complete('mine\n', 'v2'))
      h.disk('v2')
      await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    }
    expect([h.text(), h.dirty()]).toEqual(['const a = 1\nconst b = 2\n', true])
  })

  it('finishes a force save over an outside change when the text is undone meanwhile', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.bytes.mockResolvedValue(complete('theirs\n', 'theirs'))
    h.disk('theirs')
    await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    h.write.mockResolvedValueOnce(refused(changed))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('textpreview-force-save-confirm')).not.toBeNull() })

    h.stat.mockResolvedValueOnce(stat('theirs'))
    const answer = Promise.withResolvers<ReturnType<typeof stat>>()
    h.write.mockReturnValueOnce(answer.promise)
    await h.click('textpreview-force-save-confirm')
    await waitFor(() => { expect(h.write).toHaveBeenCalledTimes(2) })
    expect(h.get('textpreview-force-save-confirm')).toBeNull()
    expect(h.get('textpreview-conflict')).not.toBeNull()
    h.undo()
    await act(async () => {})
    expect(h.write.mock.lastCall?.[3].aborted).toBe(false)
    expect(h.get('textpreview-changed')).toBeNull()

    h.bytes.mockResolvedValue(complete('mine\n', 'v2'))
    await act(async () => { answer.resolve(stat('v2')) })
    await waitFor(() => { expect(h.get('code-viewer-save')).toHaveProperty('disabled', false) })
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
  })

  it('force saves with the latest disk version after confirmation, or refreshes the preview on exit', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.bytes.mockResolvedValue(complete('theirs\n', 'theirs'))
    h.disk('theirs')
    await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    h.write.mockResolvedValueOnce(refused(changed))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('textpreview-force-save-cancel')).not.toBeNull() })
    await h.click('textpreview-force-save-cancel')
    expect(h.get('textpreview-force-save-confirm')).toBeNull()
    expect(h.get('textpreview-conflict')).not.toBeNull()

    h.write.mockResolvedValueOnce(refused(changed))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('textpreview-force-save-confirm')).not.toBeNull() })
    h.stat.mockResolvedValueOnce(stat('latest'))
    h.write.mockResolvedValueOnce(stat('v2'))
    h.bytes.mockResolvedValue(complete('mine\n', 'v2'))
    await h.click('textpreview-force-save-confirm')
    await waitFor(() => { expect(h.base.instance.getSnapshot().byTab[TAB_ID]).toMatchObject({ version: 'v2', edit: { dirty: false } }) })
    expect(h.write.mock.lastCall?.slice(0, 3)).toEqual(
      [FILE, new TextEncoder().encode('mine\n'), { kind: 'replace', baseVersion: 'latest' }],
    )
    expect(h.text()).toBe('mine\n')

    h.type('mine 2\n')
    h.bytes.mockResolvedValue(complete('theirs 2\n', 'theirs-2'))
    h.disk('theirs-2')
    await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    h.base.script(1, page(1, ['theirs 2'], true, 'theirs-2'))
    await h.click('code-viewer-exit-edit')
    await h.click('textpreview-unsaved-discard')
    await waitFor(() => { expect(h.text()).toBe('theirs 2') })
  })

  it('keeps the draft across preferred viewers, lost metadata, and directory replacement until edit mode ends', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.installViewer()
    expect(h.text()).toBe('mine\n')
    h.base.useResource.mockReturnValueOnce({ status: 'none', value: undefined, failure: undefined })
    h.rerender()
    expect([h.text(), h.get('code-viewer-editing') !== null, h.dirty()]).toEqual(['mine\n', true, true])
    h.disk(new RemoteError('workspace-file/not-regular-file', 'a directory', { path: FILE.path, kind: 'directory' }))
    expect([h.text(), h.tabActions.close.mock.calls.length]).toEqual(['mine\n', 0])
    await h.click('code-viewer-exit-edit')
    await h.click('textpreview-unsaved-discard')
    await waitFor(() => { expect(h.tabActions.openTab).toHaveBeenCalledWith('files', { params: { path: FILE.path }, replaceTab: true }) })
  })

  it('passes over a new version with the same content, and keeps unsaved text and the undo history', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.write.mockResolvedValueOnce(stat('v2'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.dirty()).toBe(false) })

    h.bytes.mockResolvedValue(complete('mine\n', 'v2+attribute'))
    h.disk('v2+attribute')
    await waitFor(() => { expect(h.base.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v2+attribute') })
    h.undo()
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
    expect(h.dirty()).toBe(true)

    h.bytes.mockResolvedValue(complete('mine\n', 'v2+attributes'))
    h.disk('v2+attributes')
    await waitFor(() => { expect(h.base.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v2+attributes') })
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.get('textpreview-changed')).toBeNull()
    h.write.mockResolvedValueOnce(stat('v3'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.dirty()).toBe(false) })
    expect(h.write.mock.lastCall?.[2]).toEqual({ kind: 'replace', baseVersion: 'v2+attributes' })
  })

  it('reports no conflict for its own save, whichever arrives first: the answer or the new metadata', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    const answer = Promise.withResolvers<ReturnType<typeof stat>>()
    h.write.mockReturnValueOnce(answer.promise)
    await h.click('code-viewer-save')
    h.disk('v2')
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.get('textpreview-changed')).toBeNull()
    await act(async () => { answer.resolve(stat('v2')) })
    await waitFor(() => { expect(h.dirty()).toBe(false) })

    h.type('mine 2\n')
    h.write.mockResolvedValueOnce(stat('v3'))
    h.bytes.mockResolvedValue(complete('mine 2\n', 'v3'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.dirty()).toBe(false) })
    h.type('mine 3\n')
    await waitFor(() => { expect(h.bytes).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(h.base.instance.getSnapshot().byTab[TAB_ID]?.loading).toBe(false) })
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.get('code-viewer-save')).toHaveProperty('disabled', false)
  })

  it('notifies about outside changes without extra buttons, and asks before force saving', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.bytes.mockResolvedValue(complete('theirs\n', 'theirs'))
    h.disk('theirs')
    await waitFor(() => { expect(h.get('textpreview-conflict')?.textContent).toContain('conflictNotice') })
    expect([h.get('textpreview-changed'), h.get('textpreview-conflict')?.querySelectorAll('button').length, h.get('textpreview-unsaved-discard')])
      .toEqual([null, 0, null])
    expect(h.get('code-viewer-save')).toHaveProperty('disabled', false)
    h.bytes.mockResolvedValueOnce(complete('theirs\n', 'theirs'))
    await h.click('textpreview-tool="reload"')
    await h.click('textpreview-unsaved-discard')
    await waitFor(() => { expect(h.text()).toBe('theirs\n') })
    expect([h.dirty(), h.get('textpreview-conflict')]).toEqual([false, null])
    h.bytes.mockClear()
    h.disk(deleted)
    h.type('mine again\n')
    await act(async () => {})
    expect([h.bytes.mock.calls.length, h.get('textpreview-conflict'), h.get('textpreview-meta-failed') !== null]).toEqual([0, null, true])
    h.write.mockResolvedValueOnce(refused(changed))
    h.bytes.mockResolvedValueOnce(refused(deleted))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('textpreview-force-save-confirm')).not.toBeNull() })
    h.stat.mockResolvedValueOnce(refused(deleted))
    h.write.mockResolvedValueOnce(stat('v2'))
    await h.click('textpreview-force-save-confirm')
    await waitFor(() => { expect(h.dirty()).toBe(false) })
    expect(h.write.mock.lastCall?.[2]).toEqual({ kind: 'create' })
  })

  it('asks before leaving unsaved text, lets a later question replace an earlier one, and honors each answer', async () => {
    const h = openPreview()
    await h.edit()
    expect(h.confirm()).toBeUndefined()
    h.openFile(OTHER_ADDRESS)
    expect(h.tabActions.openResource).toHaveBeenCalledExactlyOnceWith(OTHER_ADDRESS, { replaceTab: true })
    expect(h.get('textpreview-unsaved-discard')).toBeNull()

    await h.edit()
    h.type('mine\n')
    await h.click('code-viewer-exit-edit')
    await h.click('textpreview-unsaved-cancel')
    await h.click('textpreview-tool="reload"')
    await h.click('textpreview-unsaved-cancel')
    h.openFile(OTHER_ADDRESS)
    await h.click('textpreview-unsaved-cancel')
    await h.click('document-viewer-menu')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Other' }))
    await h.click('textpreview-unsaved-cancel')
    const kept = h.confirm()
    await h.click('textpreview-unsaved-cancel')
    await expect(kept).resolves.toBe(false)
    expect(h.get('code-viewer-editing')).not.toBeNull()
    expect(h.get('other-viewer')).toBeNull()
    expect(h.bytes).toHaveBeenCalledTimes(2)
    expect(h.tabActions.openResource).toHaveBeenCalledOnce()

    await h.click('code-viewer-exit-edit')
    const closing = h.confirm()
    await h.click('textpreview-unsaved-discard')
    await expect(closing).resolves.toBe(true)
    expect(h.get('code-viewer-editing')).not.toBeNull()
    expect(h.tabActions.close).not.toHaveBeenCalled()

    h.openFile(OTHER_ADDRESS)
    await h.click('textpreview-unsaved-discard')
    expect(h.tabActions.openResource).toHaveBeenCalledTimes(2)

    await h.edit()
    h.type('mine\n')
    h.base.openAddresses.add(OTHER_ADDRESS)
    h.openFile(OTHER_ADDRESS)
    expect(h.tabActions.openResource).toHaveBeenCalledTimes(3)
    expect(h.get('textpreview-unsaved-discard')).toBeNull()

    await h.click('document-viewer-menu')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Code' }))
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
    await h.click('document-viewer-menu')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Other' }))
    await h.click('textpreview-unsaved-discard')
    expect(h.get('other-viewer')).not.toBeNull()
  })

  it.each([
    ['a pending save has stored', 'opens the other file'],
    ['a pending save has stored', 'ends edit mode'],
    ['undoing has restored', 'opens the other file'],
  ] as const)('goes ahead without an answer once %s the text, and %s', async (settled, request) => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    const answer = Promise.withResolvers<ReturnType<typeof stat>>()
    if (settled === 'a pending save has stored') {
      h.write.mockReturnValueOnce(answer.promise)
      await h.click('code-viewer-save')
    }
    if (request === 'ends edit mode') await h.click('code-viewer-exit-edit')
    else h.openFile(OTHER_ADDRESS)
    expect(h.get('textpreview-unsaved-discard')).not.toBeNull()
    expect(h.tabActions.openResource).not.toHaveBeenCalled()
    expect(h.get('code-viewer-editing')).not.toBeNull()

    if (settled === 'a pending save has stored') await act(async () => { answer.resolve(stat('v2')) })
    else await act(async () => { h.undo() })
    await waitFor(() => { expect(h.get('code-viewer-editing')).toBeNull() })
    expect(h.tabActions.openResource).toHaveBeenCalledTimes(request === 'ends edit mode' ? 0 : 1)
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
  })
})
