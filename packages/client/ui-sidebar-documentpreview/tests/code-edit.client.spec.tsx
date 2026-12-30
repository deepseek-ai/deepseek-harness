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
import { ABSOLUTE_PATH, SESSION, TAB_ID, codeViewerFactory, complete, harness, page, stat } from './fixtures.client.ts'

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

function refused(error: RemoteFailure) {
  return { ok: false as const, error }
}

/** The preview of one `.ts` file whose first page is version `v1`, with a second viewer to switch to. */
function openPreview() {
  onTestFinished(installCodeMirrorGeometry())
  const base = harness({ 1: page(1, ['const a = 1'], false) }, TAB_ID, ADDRESS)
  base.bytes.mockResolvedValue(complete('const a = 1\nconst b = 2\n'))
  let editor: PreviewEditor | undefined
  let ownerScrollportRef: DocumentBodyOwner['scrollportRef'] | undefined
  // One identity across renders, as the owner's own callback has.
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
  const view = render(element())
  const get = (marker: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-${marker}]`)
  const click = async (marker: string): Promise<void> => {
    const button = await waitFor(() => {
      const button = get(marker)
      expect(button, marker).toHaveProperty('disabled', false)
      return button!
    })
    // What a click asks for may wait for the answer to a question, which settles as a promise.
    await act(async () => { fireEvent.click(button) })
  }
  return {
    base, bytes: base.bytes, ...base.access, tabActions: base.tabActions, get, click,
    /** Start edit mode and wait for the complete text. */
    edit: async () => {
      await click('code-viewer-edit')
      await waitFor(() => { expect(get('code-viewer-editing')).not.toBeNull() })
    },
    /** The editor's text, saved or not. */
    text: () => editor?.view.state.doc.toString(),
    type: (value: string) => {
      act(() => { editor!.view.dispatch({ changes: { from: 0, to: editor!.view.state.doc.length, insert: value } }) })
    },
    undo: () => { fireEvent.keyDown(editor!.view.contentDOM, { key: 'z', ctrlKey: true }) },
    openFile: (address: string) => { act(() => { openFile!(address) }) },
    /** Install a viewer that automatic selection prefers to the code viewer. */
    installViewer: () => {
      definitions = [{ ...code, id: 'new-viewer', title: () => 'New' }, ...definitions]
      view.rerender(element())
    },
    /** Ask from outside the tab body whether its unsaved text may go, as closing the tab does. */
    confirm: () => {
      let answer: Promise<boolean> | undefined
      act(() => { answer = base.access.unsaved.confirm(SESSION, TAB_ID) })
      return answer
    },
    /** Publish what the disk now holds: a version, or a failure to read the file's metadata. */
    disk: (next: string | RemoteFailure) => {
      act(() => {
        base.setFailure(typeof next === 'string' ? undefined : next)
        if (typeof next === 'string') base.setVersion(next)
      })
      view.rerender(element())
    },
    rerender: () => { view.rerender(element()) },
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
    await waitFor(() => { expect(h.get('textpreview-edit-failed')?.textContent).toBe('error.saveFailed(message=offline)') })
    h.write.mockResolvedValueOnce(refused(new RemoteError('workspace-file/too-large', 'big', { path: FILE.path, limit: 1024 })))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('textpreview-edit-failed')?.textContent).toBe('error.editTooLarge(limit=1 KB)') })

    h.write.mockResolvedValueOnce(stat('v2'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('code-viewer-dirty')).toBeNull() })
    expect(h.get('textpreview-edit-failed')).toBeNull()
    expect(h.write.mock.lastCall?.slice(0, 3)).toEqual(
      [FILE, new TextEncoder().encode('mine\n'), { kind: 'replace', baseVersion: 'v1' }],
    )
    await h.click('code-viewer-exit-edit')
    expect(h.text()).toBe('mine\n')
  })

  it.each([
    [refused(offline), 'error.unavailable(message=offline)'],
    [complete(Uint8Array.of(0xd6, 0xd0)), 'error.notUtf8'],
    [unreadable, 'error.unavailable(message=Error: gone)'],
  ])('stays read-only and says why when the complete file cannot be edited', async (answer, line) => {
    const h = openPreview()
    h.bytes.mockResolvedValueOnce(answer)
    await h.click('code-viewer-edit')
    await waitFor(() => { expect(h.get('textpreview-edit-failed')?.textContent).toBe(line) })
    expect(h.get('code-viewer-editing')).toBeNull()
    expect(h.text()).toBe('const a = 1')
    // The next attempt clears the reason before its answer arrives.
    h.bytes.mockReturnValueOnce(new Promise(() => {}))
    await h.click('code-viewer-edit')
    expect(h.get('textpreview-edit-failed')).toBeNull()
  })

  it('follows the disk while nothing is unsaved, and keeps typed text when a reload fails', async () => {
    const h = openPreview()
    await h.edit()
    h.bytes.mockResolvedValueOnce(complete('theirs\n', 'v2'))
    h.disk('v2')
    await waitFor(() => { expect(h.text()).toBe('theirs\n') })
    expect(h.get('code-viewer-editing')).not.toBeNull()

    h.type('mine\n')
    h.bytes.mockResolvedValueOnce(refused(offline))
    await h.click('textpreview-tool="reload"')
    await h.click('textpreview-unsaved-discard')
    await waitFor(() => { expect(h.get('textpreview-edit-failed')?.textContent).toBe('error.unavailable(message=offline)') })
    expect(h.text()).toBe('mine\n')
    expect(h.get('code-viewer-save')).toHaveProperty('disabled', false)
  })

  it('does not repeat a failed read of the same version, and reads the next version', async () => {
    const h = openPreview()
    await h.edit()
    h.bytes.mockResolvedValue(refused(offline))
    h.disk('v2')
    await waitFor(() => { expect(h.get('textpreview-edit-failed')).not.toBeNull() })
    expect(h.get('textpreview-changed')).not.toBeNull()
    h.rerender()
    expect(h.bytes).toHaveBeenCalledTimes(2)

    h.bytes.mockResolvedValue(complete('theirs\n', 'v3'))
    h.disk('v3')
    await waitFor(() => { expect(h.text()).toBe('theirs\n') })
    expect(h.get('textpreview-edit-failed')).toBeNull()
    expect(h.get('textpreview-changed')).toBeNull()

    // Leaving edit mode after a failed reload refreshes the read-only preview.
    h.bytes.mockResolvedValue(refused(offline))
    h.disk('v4')
    await waitFor(() => { expect(h.get('textpreview-edit-failed')).not.toBeNull() })
    h.base.script(1, page(1, ['theirs again'], true, 'v4'))
    await h.click('code-viewer-exit-edit')
    await waitFor(() => { expect(h.text()).toBe('theirs again') })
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
    expect(h.text()).toBe('mine!\n')
    expect(h.get('code-viewer-dirty')).not.toBeNull()
    expect(h.confirm()).toBeInstanceOf(Promise)
    expect(h.get('textpreview-unsaved-discard')).not.toBeNull()
  })

  it('shows a load failure without false conflict, and follows the disk again once edits are undone', async () => {
    const h = openPreview()
    await h.edit()
    h.bytes.mockResolvedValue(refused(offline))
    h.disk('v2')
    await waitFor(() => { expect(h.get('textpreview-edit-failed')).not.toBeNull() })
    h.type('mine\n')
    await act(async () => {})
    expect(h.bytes).toHaveBeenCalledTimes(2)
    expect(h.get('textpreview-edit-failed')).not.toBeNull()
    expect(h.get('textpreview-conflict')).toBeNull()

    h.bytes.mockResolvedValue(complete('theirs\n', 'v3'))
    h.disk('v3')
    await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    // Undoing every change returns to clean, so the editor follows the disk automatically.
    h.undo()
    await waitFor(() => { expect(h.text()).toBe('theirs\n') })
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.get('textpreview-edit-failed')).toBeNull()
    await h.click('code-viewer-exit-edit')
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
  })

  it('asks before leaving while a save is pending, also once its change is undone, and then keeps the undone text unsaved', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    const answer = Promise.withResolvers<ReturnType<typeof stat>>()
    h.write.mockReturnValueOnce(answer.promise)
    await h.click('code-viewer-save')
    h.undo()
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
    await h.click('code-viewer-exit-edit')
    expect(h.get('textpreview-unsaved-discard')).not.toBeNull()

    // The disk holds the change now, so the text without it is what a departure would lose.
    await act(async () => { answer.resolve(stat('v2')) })
    await waitFor(() => { expect(h.get('code-viewer-save')).toHaveProperty('disabled', false) })
    expect(h.get('textpreview-unsaved-discard')).not.toBeNull()
    expect(h.get('code-viewer-dirty')).not.toBeNull()
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
  })

  it('keeps text unsaved that was undone during a save whose outcome is unknown', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof h.write>>>()
    h.write.mockReturnValueOnce(answer.promise)
    await h.click('code-viewer-save')
    h.undo()
    await act(async () => { answer.resolve(refused(offline)) })
    // The Host stored the text all the same, so the disk no longer holds what the editor shows.
    h.bytes.mockResolvedValue(complete('mine\n', 'v2'))
    h.disk('v2')
    await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
  })

  it('finishes a force save over an outside change when the text is undone meanwhile', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.bytes.mockResolvedValue(complete('theirs\n', 'theirs'))
    h.disk('theirs')
    await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    // Saving is still enabled; Host refusal opens the force-save dialog.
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

    // Metadata still reports the version that the save replaced.
    h.bytes.mockResolvedValue(complete('mine\n', 'v2'))
    await act(async () => { answer.resolve(stat('v2')) })
    await waitFor(() => { expect(h.get('code-viewer-save')).toHaveProperty('disabled', false) })
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
  })

  it('force saves with the latest disk version after confirmation, or reloads from the dialog', async () => {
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
    // The file changed once more; the overwrite replaces what the disk holds at that moment.
    h.stat.mockResolvedValueOnce(stat('latest'))
    h.write.mockResolvedValueOnce(stat('v2'))
    h.bytes.mockResolvedValue(complete('mine\n', 'v2'))
    await h.click('textpreview-force-save-confirm')
    await waitFor(() => { expect(h.base.instance.getSnapshot().byTab[TAB_ID]).toMatchObject({ version: 'v2', edit: { dirty: false } }) })
    expect(h.write.mock.lastCall?.slice(0, 3)).toEqual(
      [FILE, new TextEncoder().encode('mine\n'), { kind: 'replace', baseVersion: 'latest' }],
    )
    expect(h.text()).toBe('mine\n')
    await h.click('code-viewer-exit-edit')
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
  })

  it('shows the file on disk when edit mode ends in a conflict', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.bytes.mockResolvedValue(complete('theirs\n', 'theirs'))
    h.disk('theirs')
    await waitFor(() => { expect(h.get('textpreview-conflict')).not.toBeNull() })
    h.base.script(1, page(1, ['theirs'], true, 'theirs'))
    await h.click('code-viewer-exit-edit')
    await h.click('textpreview-unsaved-discard')
    await waitFor(() => { expect(h.text()).toBe('theirs') })
  })

  it('keeps the draft when a plugin takes the metadata away or offers a preferred viewer', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.installViewer()
    expect(h.text()).toBe('mine\n')
    h.base.useResource.mockReturnValue({ status: 'none', value: undefined, failure: undefined })
    h.rerender()
    expect(h.text()).toBe('mine\n')
    expect(h.get('code-viewer-editing')).not.toBeNull()
    expect(h.get('code-viewer-dirty')).not.toBeNull()
  })

  it('passes over a new version with the same content, and keeps unsaved text and the undo history', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.write.mockResolvedValueOnce(stat('v2'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('code-viewer-dirty')).toBeNull() })

    // The system may add an attribute to a file some time after it was saved.
    h.bytes.mockResolvedValue(complete('mine\n', 'v2+attribute'))
    h.disk('v2+attribute')
    await waitFor(() => { expect(h.base.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v2+attribute') })
    h.undo()
    expect(h.text()).toBe('const a = 1\nconst b = 2\n')
    expect(h.get('code-viewer-dirty')).not.toBeNull()

    h.bytes.mockResolvedValue(complete('mine\n', 'v2+attributes'))
    h.disk('v2+attributes')
    await waitFor(() => { expect(h.base.instance.getSnapshot().byTab[TAB_ID]?.version).toBe('v2+attributes') })
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.get('textpreview-changed')).toBeNull()
    h.write.mockResolvedValueOnce(stat('v3'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('code-viewer-dirty')).toBeNull() })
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
    await waitFor(() => { expect(h.get('code-viewer-dirty')).toBeNull() })

    // Two quick saves: metadata still reports the first one while the next edit is typed.
    h.type('mine 2\n')
    h.write.mockResolvedValueOnce(stat('v3'))
    h.bytes.mockResolvedValue(complete('mine 2\n', 'v3'))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('code-viewer-dirty')).toBeNull() })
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
    expect(h.get('textpreview-changed')).toBeNull()
    expect(h.get('textpreview-conflict')?.querySelectorAll('button')).toHaveLength(0)
    // Nobody asked to leave the text, so no question interrupts the typing.
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
    expect(h.get('code-viewer-save')).toHaveProperty('disabled', false)

    // Reloading through the existing header control asks to discard and takes the disk file.
    h.bytes.mockResolvedValueOnce(complete('theirs\n', 'theirs'))
    await h.click('textpreview-tool="reload"')
    await h.click('textpreview-unsaved-discard')
    await waitFor(() => { expect(h.text()).toBe('theirs\n') })
    expect(h.get('code-viewer-dirty')).toBeNull()
    expect(h.get('textpreview-conflict')).toBeNull()

    // A deleted file has no content to compare with, so only the next save finds the conflict.
    h.bytes.mockClear()
    h.disk(deleted)
    h.type('mine again\n')
    await act(async () => {})
    expect(h.bytes).not.toHaveBeenCalled()
    expect(h.get('textpreview-conflict')).toBeNull()
    expect(h.get('textpreview-meta-failed')).not.toBeNull()
    h.write.mockResolvedValueOnce(refused(changed))
    h.bytes.mockResolvedValueOnce(refused(deleted))
    await h.click('code-viewer-save')
    await waitFor(() => { expect(h.get('textpreview-force-save-confirm')).not.toBeNull() })
    h.stat.mockResolvedValueOnce(refused(deleted))
    h.write.mockResolvedValueOnce(stat('v2'))
    await h.click('textpreview-force-save-confirm')
    await waitFor(() => { expect(h.get('code-viewer-dirty')).toBeNull() })
    expect(h.write.mock.lastCall?.[2]).toEqual({ kind: 'create' })
  })

  it('asks before leaving unsaved text, and does what was asked once the user discards it', async () => {
    const h = openPreview()
    await h.edit()
    h.openFile(OTHER_ADDRESS)
    expect(h.tabActions.openResource).toHaveBeenCalledExactlyOnceWith(OTHER_ADDRESS, { replaceTab: true })
    expect(h.get('textpreview-unsaved-discard')).toBeNull()

    await h.edit()
    h.type('mine\n')
    await h.click('code-viewer-exit-edit')
    await h.click('textpreview-unsaved-cancel')
    expect(h.get('textpreview-unsaved-cancel')).toBeNull()
    expect(h.text()).toBe('mine\n')

    h.openFile(OTHER_ADDRESS)
    expect(h.tabActions.openResource).toHaveBeenCalledOnce()
    await h.click('textpreview-unsaved-discard')
    expect(h.tabActions.openResource).toHaveBeenCalledTimes(2)

    // A file that already has a tab takes this tab's place neither before nor after a question.
    await h.edit()
    h.type('mine\n')
    h.base.openAddresses.add(OTHER_ADDRESS)
    h.openFile(OTHER_ADDRESS)
    expect(h.tabActions.openResource).toHaveBeenCalledTimes(3)
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
    expect(h.text()).toBe('mine\n')

    await h.click('document-viewer-menu')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Code' }))
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
    await h.click('document-viewer-menu')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Other' }))
    await h.click('textpreview-unsaved-discard')
    expect(h.get('other-viewer')).not.toBeNull()
  })

  it('shows a question asked from outside the tab body, and passes its answer on without touching the draft', async () => {
    const h = openPreview()
    await h.edit()
    expect(h.confirm()).toBeUndefined()
    h.type('mine\n')
    const kept = h.confirm()
    await h.click('textpreview-unsaved-cancel')
    await expect(kept).resolves.toBe(false)
    expect(h.get('textpreview-unsaved-cancel')).toBeNull()

    const dropped = h.confirm()
    await h.click('textpreview-unsaved-discard')
    await expect(dropped).resolves.toBe(true)
    expect(h.get('textpreview-unsaved-discard')).toBeNull()
    expect(h.text()).toBe('mine\n')
    // The tab body leaves closing to whoever asked.
    expect(h.tabActions.close).not.toHaveBeenCalled()
  })

  it.each(['reload', 'switch the viewer', 'open another file'] as const)('keeps the text and the editor when the user declines to %s', async (request) => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    if (request === 'reload') await h.click('textpreview-tool="reload"')
    else if (request === 'open another file') h.openFile(OTHER_ADDRESS)
    else {
      await h.click('document-viewer-menu')
      fireEvent.click(screen.getByRole('menuitem', { name: 'Other' }))
    }
    await h.click('textpreview-unsaved-cancel')
    expect(h.get('textpreview-unsaved-cancel')).toBeNull()
    expect(h.get('code-viewer-editing')).not.toBeNull()
    expect(h.get('other-viewer')).toBeNull()
    expect(h.text()).toBe('mine\n')
    expect(h.bytes).toHaveBeenCalledOnce()
    expect(h.tabActions.openResource).not.toHaveBeenCalled()
  })

  it('refuses an earlier request to leave when another one asks in the same tab', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    await h.click('code-viewer-exit-edit')
    const closing = h.confirm()
    await h.click('textpreview-unsaved-discard')
    await expect(closing).resolves.toBe(true)
    // Only the latest request goes ahead, so edit mode has not ended.
    expect(h.get('code-viewer-editing')).not.toBeNull()
    expect(h.text()).toBe('mine\n')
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

  it('announces an outside change to clean text while automatic refresh is off, and follows it once it is on again', async () => {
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
  })

  it('keeps the editor when a directory takes the place of the file, and shows the directory after editing', async () => {
    const h = openPreview()
    await h.edit()
    h.type('mine\n')
    h.disk(new RemoteError('workspace-file/not-regular-file', 'a directory', { path: FILE.path, kind: 'directory' }))
    expect(h.text()).toBe('mine\n')
    expect(h.tabActions.close).not.toHaveBeenCalled()

    await h.click('code-viewer-exit-edit')
    await h.click('textpreview-unsaved-discard')
    await waitFor(() => { expect(h.tabActions.openTab).toHaveBeenCalledWith('files', { params: { path: FILE.path }, replaceTab: true }) })
  })
})
