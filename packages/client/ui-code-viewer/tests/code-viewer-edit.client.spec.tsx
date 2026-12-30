// @vitest-environment jsdom
/** Edit mode of the viewer: which text it edits, what it reports and saves, and what a pending save or a conflict blocks. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { redo, undo, undoDepth } from '@codemirror/commands'
import { SlotTestRuntime, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import ShortcutsService from '@deepseek-ai/dsh-client-shortcuts/src/client/index.ts'
import { apply, inject } from '../src/client/index.ts'
import { CodeViewer } from '../src/client/code-viewer.tsx'
import type { CodeViewerEditState, CodeViewerProps, CodeViewerScrollNavigation } from '../src/client/LazyCodeViewer.tsx'
import { en } from '../src/client/locales.ts'
import { installCodeMirrorGeometry } from './codemirror-geometry.ts'

let restoreGeometry: () => void
beforeEach(() => { restoreGeometry = installCodeMirrorGeometry() })
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  restoreGeometry()
  vi.restoreAllMocks()
})

const translate: CodeViewerProps['t'] = key => en[key as keyof typeof en]

/** Render a viewer whose caller starts out in read-only mode with `code`. */
function viewer(code = 'one\ntwo\n') {
  const calls = {
    onEnterEdit: vi.fn(), onExitEdit: vi.fn(), onDirtyChange: vi.fn<(dirty: boolean) => void>(),
    onSave: vi.fn<CodeViewerEditState['onSave']>(() => true),
  }
  let handle: CodeViewerScrollNavigation | undefined
  const scrollportRef: CodeViewerProps['scrollportRef'] = (_scrollport, navigation) => { handle = navigation }
  let props: CodeViewerProps = {
    code, path: 'demo.ts', scrollportRef, onLoadFailure: vi.fn(), t: translate,
    registerEditor: () => () => {},
    useFindShortcut: select => select(undefined),
    useSaveShortcut: select => select({ keys: ['⌘', 'S'], aria: 'Meta+S' }),
    useColorScheme: select => select('light'),
    edit: { editing: false, ...calls },
  }
  const view = render(<CodeViewer {...props} />)
  const cm = EditorView.findFromDOM(view.container.querySelector<HTMLElement>('.cm-editor')!)!
  const button = (name: string): HTMLElement => view.getByRole('button', { name })
  return {
    ...calls, cm, button, container: view.container,
    /** What the viewer lets its caller do. */
    handle: () => handle,
    text: () => cm.state.doc.toString(),
    type: (from: number, to: number, insert: string) => { act(() => { cm.dispatch({ changes: { from, to, insert } }) }) },
    /** What the caller passes next: edit state, and the text it holds. */
    set: (edit: Partial<CodeViewerEditState> | undefined, code = props.code) => {
      props = { ...props, code, edit: edit && { ...calls, editing: false, ...props.edit, ...edit } }
      view.rerender(<CodeViewer {...props} />)
    },
  }
}

/** The document that edit mode starts from; another object stands for a reload. */
const loaded = {}

describe('edit mode', () => {
  it('starts and ends when the caller agrees, and shows the text the caller holds after it ends', () => {
    const v = viewer()
    expect(v.cm.state.readOnly).toBe(true)
    expect(v.cm.contentDOM.getAttribute('aria-readonly')).toBe('true')
    fireEvent.click(v.button('Edit'))
    expect(v.onEnterEdit).toHaveBeenCalledOnce()
    expect(v.cm.state.readOnly).toBe(true)

    // The caller may have shown only the first page of the file until now.
    v.set({ editing: true, document: loaded }, 'one\ntwo\nthree\n')
    expect(v.cm.state.readOnly).toBe(false)
    expect(v.cm.contentDOM.getAttribute('aria-readonly')).toBe('false')
    expect(v.text()).toBe('one\ntwo\nthree\n')
    expect(undoDepth(v.cm.state)).toBe(0)

    v.type(0, 3, 'ONE')
    fireEvent.click(v.button('Exit edit mode'))
    expect(v.onExitEdit).toHaveBeenCalledOnce()
    expect(v.text()).toBe('ONE\ntwo\nthree\n')
    v.set({ editing: false })
    expect(v.cm.state.readOnly).toBe(true)
    expect(v.text()).toBe('one\ntwo\nthree\n')
    expect(undoDepth(v.cm.state)).toBe(0)
    expect(v.button('Copy')).toBeTruthy()
  })

  it('reports unsaved changes while the text differs from the last saved one', async () => {
    const v = viewer()
    v.set({ editing: true, document: loaded })
    expect(v.onDirtyChange).not.toHaveBeenCalled()
    v.type(0, 3, '1')
    expect(v.onDirtyChange).toHaveBeenLastCalledWith(true)
    v.type(0, 1, 'one')
    expect(v.onDirtyChange.mock.calls).toEqual([[true], [false]])

    v.type(0, 3, '1')
    v.set({ dirty: true })
    expect(v.container.querySelector('[data-code-viewer-dirty]')).not.toBeNull()
    v.onSave.mockResolvedValueOnce(false)
    // The press keeps focus in the text, so typing goes on after a save.
    expect(fireEvent.mouseDown(v.button('Save'))).toBe(false)
    await act(async () => { fireEvent.click(v.button('Save')) })
    expect(v.onSave).toHaveBeenLastCalledWith('1\ntwo\n')
    expect(v.onDirtyChange).toHaveBeenLastCalledWith(true)
    await act(async () => { fireEvent.click(v.button('Save')) })
    expect(v.onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('reports text typed during a save as unsaved', async () => {
    const v = viewer()
    v.set({ editing: true, document: loaded, dirty: true })
    v.type(0, 3, '1')
    const stored = Promise.withResolvers<boolean>()
    v.onSave.mockReturnValueOnce(stored.promise)
    fireEvent.click(v.button('Save'))
    v.type(0, 1, '2')
    await act(async () => { stored.resolve(true) })
    expect(v.onDirtyChange).toHaveBeenLastCalledWith(true)
    act(() => { undo(v.cm) })
    expect(v.onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('leaves the keys of app shortcuts to the app', async () => {
    const v = viewer()
    v.set({ editing: true, document: loaded })
    // Toggling a comment needs the language, whose grammar loads on demand.
    await vi.waitFor(() => { expect(v.cm.state.languageDataAt('commentTokens', 0)).not.toEqual([]) })
    const press = (init: KeyboardEventInit): boolean => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      act(() => { v.cm.contentDOM.dispatchEvent(event) })
      return event.defaultPrevented
    }
    expect(press({ key: '/', ctrlKey: true })).toBe(false)
    expect(press({ key: 'u', altKey: true })).toBe(false)
    expect(v.text()).toBe('one\ntwo\n')
    expect(press({ key: ']', ctrlKey: true })).toBe(true)
    expect(press({ key: 'z', ctrlKey: true })).toBe(true)
    // CodeMirror finds the unshifted key by its code. `fireEvent` returns false once a handler prevented the default.
    expect(fireEvent.keyDown(v.cm.contentDOM, { key: 'Z', keyCode: 90, ctrlKey: true, shiftKey: true })).toBe(false)
    expect(v.text()).toBe('  one\ntwo\n')
  })

  it('saves for its caller in a conflict, also text without a change, and reports the outcome', async () => {
    const v = viewer()
    v.set(undefined)
    await act(async () => { v.handle()!.save!() })
    expect(v.onSave).not.toHaveBeenCalled()

    v.set({ editing: true, document: loaded, dirty: false, conflict: true })
    expect(v.button('Save')).toHaveProperty('disabled', true)
    await act(async () => { v.handle()!.save!() })
    expect(v.onSave).toHaveBeenCalledExactlyOnceWith('one\ntwo\n')
    // The caller counts the text as unsaved until the viewer has compared it with the stored one.
    expect(v.onDirtyChange.mock.calls).toEqual([[false]])
  })

  it('undoes typing after a save back to the saved text first, and then the saved change', async () => {
    const v = viewer()
    v.set({ editing: true, document: loaded, dirty: true })
    v.type(0, 0, 'a')
    await act(async () => { fireEvent.click(v.button('Save')) })
    v.type(1, 1, 'b')
    act(() => { undo(v.cm) })
    expect(v.text()).toBe('aone\ntwo\n')
    expect(v.onDirtyChange).toHaveBeenLastCalledWith(false)
    act(() => { undo(v.cm) })
    expect(v.text()).toBe('one\ntwo\n')
    expect(v.onDirtyChange).toHaveBeenLastCalledWith(true)
    act(() => { redo(v.cm) })
    expect(v.onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('takes a loaded text only with another document, and keeps the cursor and scroll offset', () => {
    const lines = Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n')
    const v = viewer(lines)
    v.set({ editing: true, document: loaded })
    v.type(0, 4, 'LINE')
    v.set({}, `${lines}\nsaved elsewhere`)
    expect(v.text()).toBe(lines.replace('line', 'LINE'))

    act(() => { v.cm.dispatch({ selection: { anchor: 900 } }) })
    const restore = vi.spyOn(v.cm, 'requestMeasure')
    v.set({ document: {} })
    expect(v.text()).toBe(`${lines}\nsaved elsewhere`)
    expect(v.cm.state.selection.main.head).toBe(900)
    expect(restore).toHaveBeenCalled()
    expect(undoDepth(v.cm.state)).toBe(0)
    expect(v.onDirtyChange.mock.calls).toEqual([[true], [false]])

    v.set({ document: {} }, 'short')
    expect(v.cm.state.selection.main.head).toBe(5)

    // Dropping the typed text of a file that did not change loads the text that the viewer already has.
    v.type(0, 5, 'typed')
    v.set({ document: {} }, 'short')
    expect(v.text()).toBe('short')
    expect(undoDepth(v.cm.state)).toBe(0)
  })

  it('takes text during a save, and looks the same whether a save or load is pending or not', () => {
    const v = viewer()
    v.set({ loading: true })
    expect(v.button('Edit')).toHaveProperty('disabled', true)
    v.set({ editing: true, loading: false, dirty: true, document: loaded })
    v.type(0, 3, '1')
    const look = v.cm.dom.outerHTML

    v.set({ saving: true })
    expect(v.cm.dom.outerHTML).toBe(look)
    expect(v.cm.state.readOnly).toBe(false)
    expect(v.button('Saving...')).toHaveProperty('disabled', true)
    expect(v.button('Saving...').querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(v.button('Exit edit mode')).toHaveProperty('disabled', false)

    v.set({ saving: false, loading: true })
    expect(v.cm.dom.outerHTML).toBe(look.replace('aria-readonly="false"', 'aria-readonly="true"'))
    expect(v.cm.state.readOnly).toBe(true)
    expect(v.button('Save')).toHaveProperty('disabled', true)
    expect(v.button('Save').querySelector('[data-state="ongoing"]')).toBeNull()
    expect(v.button('Exit edit mode')).toHaveProperty('disabled', false)
    act(() => { undo(v.cm) })
    expect(v.text()).toBe('1\ntwo\n')

    v.set({ loading: false })
    act(() => { undo(v.cm) })
    expect(v.text()).toBe('one\ntwo\n')
  })

  it('shows the same columns beside the text in and outside edit mode', () => {
    const v = viewer()
    const columns = () => [...v.container.querySelector('.cm-gutters')!.children].map(node => node.className)
    const readOnly = columns()
    v.set({ editing: true, document: loaded })
    expect(columns()).toEqual(readOnly)
  })

  it('saves nothing while an input method composes or an outside change is unresolved', () => {
    const v = viewer()
    v.set({ editing: true, dirty: true, document: loaded })
    const editor = v.container.querySelector('.cm-editor')!
    for (const end of ['compositionEnd', 'blur'] as const) {
      fireEvent.compositionStart(editor)
      expect(v.button('Save')).toHaveProperty('disabled', true)
      fireEvent[end](editor)
      expect(v.button('Save')).toHaveProperty('disabled', false)
    }
    v.set({ conflict: true })
    expect(v.button('Save')).toHaveProperty('disabled', true)
    v.set({ conflict: false, dirty: false })
    expect(v.button('Save')).toHaveProperty('disabled', true)
  })

  it('edits and saves every carriage return, although the read-only text hides the ones at line ends', () => {
    const code = 'a\r\nb\rc\n\r'
    const v = viewer(code)
    expect(v.text()).toBe('a\nb\rc\n')
    v.set({ editing: true, document: loaded, dirty: true })
    expect(v.text()).toBe(code)
    v.type(0, 0, 'x')
    fireEvent.click(v.button('Save'))
    expect(v.onSave).toHaveBeenCalledExactlyOnceWith(`x${code}`)
    v.set({ editing: false })
    expect(v.text()).toBe('a\nb\rc\n')
  })

  it('pastes CRLF line breaks as LF', () => {
    const v = viewer('')
    v.set({ editing: true, document: loaded })
    act(() => {
      v.cm.contentDOM.dispatchEvent(Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
        clipboardData: { getData: (type: string) => (type === 'text/plain' ? 'a\r\nb' : ''), types: ['text/plain'] },
      }))
    })
    expect(v.text()).toBe('a\nb')
  })

  it.each([
    ['nothing', true], ['the Edit button', true], ['the find field', false], ['another control', false],
  ] as const)('starts with %s focused', (focused, takesFocus) => {
    const v = viewer()
    const other = document.createElement('input')
    document.body.append(other)
    if (focused === 'the Edit button') v.button('Edit').focus()
    if (focused === 'another control') other.focus()
    if (focused === 'the find field') {
      fireEvent.click(v.button('Find in file'))
      v.container.querySelector<HTMLInputElement>('.cm-search input')!.focus()
    }
    v.set({ editing: true, document: loaded })
    expect(document.activeElement === v.cm.contentDOM).toBe(takesFocus)
  })
})

describe('Mod+S', () => {
  /** Mount the plugin under the macOS keyboard service; `override` binds another command to ⌘S. */
  async function mounted(edit: Partial<CodeViewerEditState>, override = false) {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const runtime = await SlotTestRuntime.create()
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.mount(ShortcutsService, syncedConfig({}))
    if (override) {
      const shortcuts = runtime.ctx.get('shortcuts')!
      const catalog = createSnapshotStore([{
        id: 'custom.save' as ShortcutCommandId, modified: true, issue: null, binding: { code: 'KeyS', modifiers: ['meta'] },
      }], { flush: 'sync' })
      vi.spyOn(shortcuts, 'catalog', 'get').mockReturnValue(catalog as never)
    }
    await runtime.mount({ inject: [...inject], apply })
    const onSave = vi.fn(() => true)
    const state: CodeViewerEditState = {
      editing: true, document: loaded, dirty: true, onEnterEdit: vi.fn(), onExitEdit: vi.fn(), onDirtyChange: vi.fn(), onSave, ...edit,
    }
    await runtime.root.declare({}, ({ renderFactorySlot }: PropsRenderFactories) => (
      <>{renderFactorySlot('code.viewer', { code: 'alpha alpha\n', path: 'demo.ts', edit: state, onLoadFailure: vi.fn() })}</>
    ))
    const view = runtime.renderRoot()
    await vi.waitFor(() => { expect(view.container.querySelector('.cm-editor')).not.toBeNull() })
    const cm = EditorView.findFromDOM(view.container.querySelector<HTMLElement>('.cm-editor')!)!
    const press = (target: Element, code: string): boolean => {
      const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, metaKey: true })
      act(() => { target.dispatchEvent(event) })
      return event.defaultPrevented
    }
    return { runtime, view, cm, onSave, press }
  }

  it('saves from the text and the find panel, and leaves editing keys to CodeMirror', async () => {
    const h = await mounted({})
    try {
      expect(h.view.getByRole('button', { name: 'Save' }).getAttribute('aria-keyshortcuts')).toBe('Meta+S')
      expect(h.press(h.cm.contentDOM, 'KeyS')).toBe(true)
      expect(h.onSave).toHaveBeenCalledExactlyOnceWith('alpha alpha\n')
      expect(h.press(h.cm.contentDOM, 'KeyF')).toBe(true)
      expect(h.press(h.view.getByRole('textbox', { name: 'Find' }), 'KeyS')).toBe(true)
      expect(h.onSave).toHaveBeenCalledTimes(2)
      expect(h.press(h.cm.contentDOM, 'KeyV')).toBe(false)
    } finally {
      await h.runtime.dispose()
    }
  })

  it.each([
    ['takes the key without saving while a save is pending', { saving: true }, false, true],
    ['takes the key without saving while a load replaces the text', { loading: true }, false, true],
    ['takes the key without saving when nothing changed', { dirty: false }, false, true],
    ['leaves the key to the browser outside edit mode', { editing: false }, false, false],
    ['leaves the key to a command the user bound to it', {}, true, false],
  ] as const)('%s', async (_case, edit, override, consumed) => {
    const h = await mounted(edit, override)
    try {
      expect(h.press(h.cm.contentDOM, 'KeyS')).toBe(consumed)
      expect(h.onSave).not.toHaveBeenCalled()
    } finally {
      await h.runtime.dispose()
    }
  })
})
