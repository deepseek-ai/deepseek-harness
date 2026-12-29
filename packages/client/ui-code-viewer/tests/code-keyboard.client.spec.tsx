// @vitest-environment jsdom
/**
 * Factory registration, locale lifecycle, and keyboard forwarding through the production keyboard service:
 * the service captures keydown on the window and ui-code-viewer forwards supported keys to the focused editor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { redo, undo } from '@codemirror/commands'
import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { getSearchQuery } from '@codemirror/search'
import { SlotTestRuntime, syncedConfig, themeSnapshot } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemeRuntime } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { ShortcutCommandId, ShortcutFixedInput, ShortcutGesture } from '@deepseek-ai/dsh-client-shortcuts/client'
import { initialShortcutConfig, type ShortcutConfigSnapshot, type ShortcutRevision } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import ShortcutsService from '@deepseek-ai/dsh-client-shortcuts/src/client/index.ts'
import { apply, inject } from '../src/client/index.ts'
import { PreviewEditor } from '../src/client/editor.ts'
import { apply as hostApply } from '../src/index.ts'
import type { CodeViewerInput } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'
import { installCodeMirrorGeometry } from './codemirror-geometry.ts'

const FIND_ID = 'codeViewer.find'
const SAVE_ID = 'codeViewer.save'
type Platform = 'macos' | 'linux'

let runtime: SlotTestRuntime | undefined
let restoreGeometry: () => void
beforeEach(() => {
  restoreGeometry = installCodeMirrorGeometry()
  // Browsers focus a text field on select(); jsdom only records the selection.
  vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (this: HTMLInputElement) {
    this.focus()
    this.setSelectionRange(0, this.value.length)
  })
})
afterEach(async () => {
  await runtime?.dispose()
  runtime = undefined
  restoreGeometry()
  vi.restoreAllMocks()
  delete document.documentElement.dataset.platform
  Reflect.deleteProperty(window, 'dshDesktop')
  Reflect.deleteProperty(navigator, 'clipboard')
  localStorage.clear()
})

/** The modifier that Mod means on `platform`. */
function mod(platform: Platform): KeyboardEventInit {
  return platform === 'macos' ? { metaKey: true } : { ctrlKey: true }
}

/**
 * Dispatch a keydown where the browser does, at the focused element.
 * @returns whether a handler consumed the key.
 */
function press(target: Element, code: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event.defaultPrevented
}

/** Let a clipboard write and the copy feedback it sets settle. */
async function settleClipboard(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

/** Give jsdom the async Clipboard API, holding `contents`. */
function stubClipboard(contents = '') {
  const clipboard = {
    writeText: vi.fn<(text: string) => Promise<void>>(() => Promise.resolve()),
    readText: vi.fn(() => Promise.resolve(contents)),
  }
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
  return clipboard
}

/**
 * Raise the copy event that the context menu and the Edit menu raise; CodeMirror's own handler answers it.
 * @returns the text CodeMirror placed on the clipboard data.
 */
function copyEvent(content: HTMLElement): string | undefined {
  let copied: string | undefined
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { clearData: () => {}, setData: (_type: string, text: string) => { copied = text } },
  })
  act(() => { content.dispatchEvent(event) })
  return copied
}

/**
 * Deliver a keydown straight to the plugin's input observer, as the keyboard service does.
 * @returns whether the observer consumed the key.
 */
function deliver(observer: (input: ShortcutFixedInput) => void, target: Element | null, code: string,
  gesture: Partial<ShortcutGesture> = {}): boolean {
  const consume = vi.fn()
  observer({
    type: 'keydown', consume, context: { region: 'page', modal: null, target },
    gesture: {
      code, control: false, alt: false, shift: false, meta: false, repeat: false, composing: false, defaultPrevented: false,
      ...gesture,
    },
  })
  return consume.mock.calls.length > 0
}

/** Mount the production keyboard service as it starts on a `platform` browser. */
async function keyboard(rt: SlotTestRuntime, platform: Platform) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform === 'macos' ? 'MacIntel' : 'Linux x86_64')
  return await rt.mount(ShortcutsService, syncedConfig({}))
}

/** Start the runtime that `afterEach` disposes, with English copy. */
async function createRuntime() {
  const rt = await SlotTestRuntime.create()
  runtime = rt
  const locale = new LocaleRuntime(rt.ctx)
  rt.ctx.provide('locale', locale)
  rt.slots.installLocale(locale)
  locale.setLocale('en')
  return { rt, locale }
}

/**
 * Mount the code viewer plugin, under the keyboard service of `platform` when one is given, and render one viewer per source.
 * @param sources - text of each viewer, in render order.
 * @param platform - the browser platform the keyboard service detects, or null for a page without the service.
 * @returns the runtime, the rendered page, and controls over the rendered viewers.
 */
async function open(sources: readonly string[], platform: Platform | null = 'linux') {
  const { rt, locale } = await createRuntime()
  if (platform !== null) await keyboard(rt, platform)
  const shortcuts = rt.ctx.get('shortcuts')
  const observe = shortcuts === undefined ? undefined : vi.spyOn(shortcuts, 'observeFixedInput')
  const feature = await rt.mount({ inject: [...inject], apply })
  const page = createSnapshotStore({ sources, generation: 0, scrollportRef: vi.fn<NonNullable<CodeViewerInput['scrollportRef']>>() }, { flush: 'sync' })
  const subscribe = (listener: () => void) => page.subscribe(listener)
  const snapshot = () => page.getSnapshot()
  function Frame({ renderFactorySlot }: PropsRenderFactories) {
    const { sources: shown, generation, scrollportRef } = useSyncExternalStore(subscribe, snapshot)
    return (
      <>
        {shown.map((code, index) => (
          <div key={`${generation}-${index}`}>
            {renderFactorySlot('code.viewer', {
              code,
              path: `source-${index}.ts`,
              wrap: false,
              scrollportRef,
              onLoadFailure: vi.fn(),
            })}
          </div>
        ))}
      </>
    )
  }
  await rt.root.declare({}, Frame)
  const view = rt.renderRoot()
  const editors = (): EditorView[] => [...view.container.querySelectorAll<HTMLElement>('.cm-editor')]
    .map(dom => EditorView.findFromDOM(dom) as EditorView)
  await waitFor(() => { expect(editors()).toHaveLength(sources.length) })
  return {
    rt, locale, view, shortcuts, feature,
    /** The mounted editor of the viewer at `index`. */
    editor: (index: number): EditorView => editors()[index] as EditorView,
    /** The plugin's keyboard observer. */
    observer: (): ((input: ShortcutFixedInput) => void) => observe?.mock.calls[0]?.[0] as (input: ShortcutFixedInput) => void,
    /** Render only the first `count` viewers. */
    show: (count: number) => { act(() => { page.set({ ...page.getSnapshot(), sources: sources.slice(0, count) }) }) },
    /** Remount the viewers under a fresh React key so their editors are replaced. */
    remount: () => {
      act(() => {
        const current = page.getSnapshot()
        page.set({ ...current, generation: current.generation + 1 })
      })
    },
  }
}

/** Open the find panel with the toolbar button and type `query`. */
function search(view: Awaited<ReturnType<typeof open>>['view'], query: string): HTMLInputElement {
  fireEvent.click(view.getByRole('button', { name: 'Find in file' }))
  const input = view.getByRole('textbox', { name: 'Find' }) as HTMLInputElement
  fireEvent.input(input, { target: { value: query } })
  return input
}

describe('code.viewer factory and keyboard forwarding', () => {
  it.each(['macos', 'linux'] as const)('moves the cursor and extends the selection from the source on %s', async (platform) => {
    const lines = Array.from({ length: 400 }, (_, index) => `const value${index} = ${index}`)
    const h = await open([lines.join('\n')], platform)
    const cm = h.editor(0)
    cm.focus()
    const middle = cm.state.doc.line(200).from + 6
    for (const [code, forward] of [['ArrowLeft', false], ['ArrowRight', true], ['ArrowUp', false], ['ArrowDown', true],
      ['Home', false], ['End', true], ['PageUp', false], ['PageDown', true]] as const) {
      for (const shiftKey of [false, true]) {
        act(() => { cm.dispatch({ selection: { anchor: middle } }) })
        expect(press(cm.contentDOM, code, { shiftKey }), `${code} shift=${String(shiftKey)}`).toBe(true)
        const { anchor, head } = cm.state.selection.main
        expect(forward ? head > middle : head < middle, code).toBe(true)
        expect(anchor, `${code} shift=${String(shiftKey)}`).toBe(shiftKey ? middle : head)
      }
    }
    // Held keys repeat their action.
    act(() => { cm.dispatch({ selection: { anchor: middle } }) })
    expect(press(cm.contentDOM, 'ArrowRight', { repeat: true })).toBe(true)
    expect(press(cm.contentDOM, 'ArrowRight', { repeat: true })).toBe(true)
    expect(cm.state.selection.main.head).toBe(middle + 2)
    expect(cm.state.doc.toString()).toBe(lines.join('\n'))
  })

  it.each(['macos', 'linux'] as const)('selects all, selects next occurrences, and opens search with Mod on %s', async (platform) => {
    const text = 'alpha beta\nalpha gamma'
    const h = await open([text], platform)
    const cm = h.editor(0)
    cm.focus()
    // The other platform's modifier is not Mod.
    expect(press(cm.contentDOM, 'KeyA', platform === 'macos' ? { ctrlKey: true } : { metaKey: true })).toBe(false)
    expect(cm.state.selection.main).toMatchObject({ anchor: 0, head: 0 })
    expect(press(cm.contentDOM, 'KeyA', mod(platform))).toBe(true)
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: text.length })
    act(() => { cm.dispatch({ selection: { anchor: 1 } }) })
    expect(press(cm.contentDOM, 'KeyD', mod(platform))).toBe(true)
    expect(press(cm.contentDOM, 'KeyD', mod(platform))).toBe(true)
    expect(cm.state.selection.ranges.map(range => [range.from, range.to])).toEqual([[0, 5], [11, 16]])
    expect(press(cm.contentDOM, 'KeyF', mod(platform))).toBe(true)
    const input = h.view.getByRole('textbox', { name: 'Find' })
    expect(document.activeElement).toBe(input)
    expect(cm.state.doc.toString()).toBe(text)
  })

  it('copies selections from the editor state, including lines the viewport never rendered', async () => {
    const lines = Array.from({ length: 2400 }, (_, index) => `const line${index} = ${index} // ${'source '.repeat(4)}`)
    const source = lines.join('\n')
    const h = await open([source])
    const cm = h.editor(0)
    const clipboard = stubClipboard()
    cm.focus()
    const rendered = () => h.view.container.querySelectorAll('.cm-line').length
    const middle = lines[1200] as string
    // The viewport renders a fraction of the lines, so text read from the DOM would miss the middle of a selection.
    expect(rendered()).toBeLessThan(lines.length / 10)
    expect(cm.contentDOM.textContent).not.toContain(middle)
    expect(press(cm.contentDOM, 'KeyA', { ctrlKey: true })).toBe(true)
    expect(press(cm.contentDOM, 'KeyC', { ctrlKey: true })).toBe(true)
    expect(clipboard.writeText).toHaveBeenCalledTimes(1)
    expect(clipboard.writeText.mock.lastCall?.[0] === source).toBe(true)
    expect(rendered()).toBeLessThan(lines.length / 4)
    expect(cm.contentDOM.textContent).not.toContain(middle)
    const from = cm.state.doc.line(10).from + 3
    const to = cm.state.doc.line(2300).from + 7
    act(() => { cm.dispatch({ selection: { anchor: from, head: to } }) })
    expect(cm.contentDOM.textContent).not.toContain(middle)
    expect(document.getSelection()?.toString().length).toBeLessThan(to - from)
    expect(press(cm.contentDOM, 'KeyC', { ctrlKey: true })).toBe(true)
    expect(clipboard.writeText).toHaveBeenCalledTimes(2)
    expect(clipboard.writeText.mock.lastCall?.[0] === source.slice(from, to)).toBe(true)
    await settleClipboard()
    expect(h.view.queryByRole('status')).toBeNull()
  })

  it('writes the same text for Mod+C as CodeMirror gives the copy event', async () => {
    const lines = Array.from({ length: 2400 }, (_, index) => `const line${index} = ${index}`)
    const source = lines.join('\n')
    const h = await open([source])
    const cm = h.editor(0)
    const clipboard = stubClipboard()
    cm.focus()
    const copies = (): [string | undefined, string | undefined] => {
      const event = copyEvent(cm.contentDOM)
      expect(press(cm.contentDOM, 'KeyC', { ctrlKey: true })).toBe(true)
      return [event, clipboard.writeText.mock.lastCall?.[0]]
    }
    // A backward range across lines the viewport never rendered.
    const from = cm.state.doc.line(12).from + 1
    const to = cm.state.doc.line(2300).from + 5
    act(() => { cm.dispatch({ selection: { anchor: to, head: from } }) })
    expect(cm.contentDOM.textContent).not.toContain(lines[1200])
    const range = copies()
    expect(range[0] === source.slice(from, to) && range[1] === source.slice(from, to)).toBe(true)
    // Several ranges that Mod+D selected.
    act(() => { cm.dispatch({ selection: { anchor: cm.state.doc.line(5).from + 1 } }) })
    expect(press(cm.contentDOM, 'KeyD', { ctrlKey: true })).toBe(true)
    expect(press(cm.contentDOM, 'KeyD', { ctrlKey: true })).toBe(true)
    expect(cm.state.selection.ranges).toHaveLength(2)
    expect(copies()).toEqual(['const\nconst', 'const\nconst'])
    // Without a selection, both copy each line holding a cursor once.
    act(() => {
      cm.dispatch({ selection: EditorSelection.create([
        EditorSelection.cursor(cm.state.doc.line(3).from), EditorSelection.cursor(cm.state.doc.line(3).from + 4),
        EditorSelection.cursor(cm.state.doc.line(7).to),
      ]) })
    })
    const linewise = `${lines[2] as string}\n${lines[6] as string}`
    expect(copies()).toEqual([linewise, linewise])
    expect(cm.state.doc.toString() === source).toBe(true)
  })

  it('consumes paste without reading the clipboard or changing the source', async () => {
    const h = await open(['alpha beta'])
    const cm = h.editor(0)
    const clipboard = stubClipboard('pasted text')
    cm.focus()
    act(() => { cm.dispatch({ selection: { anchor: 0, head: 5 } }) })
    expect(press(cm.contentDOM, 'KeyV', { ctrlKey: true })).toBe(true)
    await settleClipboard()
    expect(cm.state.doc.toString()).toBe('alpha beta')
    expect(cm.state.selection.main).toMatchObject({ anchor: 0, head: 5 })
    expect(clipboard.readText).not.toHaveBeenCalled()
    expect(clipboard.writeText).not.toHaveBeenCalled()
  })

  it('reports a failed Mod+C until a later copy succeeds', async () => {
    const h = await open(['alpha beta'])
    const cm = h.editor(0)
    const clipboard = stubClipboard()
    clipboard.writeText.mockRejectedValueOnce(new Error('permission denied'))
    cm.focus()
    act(() => { cm.dispatch({ selection: { anchor: 0, head: 5 } }) })
    expect(press(cm.contentDOM, 'KeyC', { ctrlKey: true })).toBe(true)
    await settleClipboard()
    expect(h.view.getByRole('status').textContent).toBe(en.copyFailed)
    expect(h.view.getByRole('button', { name: en.copyFailed })).toBeTruthy()
    expect(press(cm.contentDOM, 'KeyC', { ctrlKey: true })).toBe(true)
    await settleClipboard()
    expect(h.view.queryByRole('status')).toBeNull()
    expect(h.view.getByRole('button', { name: 'Copy' })).toBeTruthy()
    expect(clipboard.writeText.mock.calls).toEqual([['alpha'], ['alpha']])
  })

  it('moves between matches with Enter in the query field and closes the panel with Escape', async () => {
    const h = await open(['alpha beta alpha'])
    const cm = h.editor(0)
    const input = search(h.view, 'alpha')
    expect(document.activeElement).toBe(input)
    expect(press(input, 'Enter')).toBe(true)
    expect(cm.state.selection.main.from).toBe(0)
    fireEvent.click(h.view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(11)
    expect(press(input, 'Enter', { repeat: true })).toBe(true)
    expect(cm.state.selection.main.from).toBe(0)
    expect(press(input, 'Enter', { shiftKey: true })).toBe(true)
    expect(cm.state.selection.main.from).toBe(11)
    fireEvent.click(h.view.getByRole('button', { name: 'Previous' }))
    expect(cm.state.selection.main.from).toBe(0)
    expect(press(input, 'NumpadEnter')).toBe(true)
    expect(cm.state.selection.main.from).toBe(11)
    expect(press(input, 'NumpadEnter', { shiftKey: true })).toBe(true)
    expect(cm.state.selection.main.from).toBe(0)
    // Enter and Escape with any other modifier keep their browser behavior.
    expect(press(input, 'Enter', { ctrlKey: true })).toBe(false)
    expect(press(input, 'Escape', { shiftKey: true })).toBe(false)
    expect(cm.state.selection.main.from).toBe(0)
    expect(press(input, 'Escape')).toBe(true)
    expect(h.view.queryByRole('textbox', { name: 'Find' })).toBeNull()
    expect(document.activeElement).toBe(cm.contentDOM)
    expect(cm.state.doc.toString()).toBe('alpha beta alpha')
  })

  it('selects the query again with Mod+F anywhere in the panel without replacing it', async () => {
    const h = await open(['alpha beta alpha'], 'macos')
    const cm = h.editor(0)
    const input = search(h.view, 'alpha|beta')
    fireEvent.click(h.view.getByRole('button', { name: 'Regular expression' }))
    fireEvent.click(h.view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 5 })
    input.setSelectionRange(3, 3)
    expect(press(input, 'KeyF', { metaKey: true })).toBe(true)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 10])
    const matchCase = h.view.getByRole('button', { name: 'Match case' })
    matchCase.focus()
    expect(press(matchCase, 'KeyF', { metaKey: true })).toBe(true)
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 10])
    // Opening the panel again would have replaced the query with the selected match.
    expect(getSearchQuery(cm.state)).toMatchObject({ search: 'alpha|beta', regexp: true })
    const next = h.view.getByRole('button', { name: 'Next' })
    next.focus()
    expect(press(next, 'Escape')).toBe(true)
    expect(h.view.queryByRole('textbox', { name: 'Find' })).toBeNull()
    expect(document.activeElement).toBe(cm.contentDOM)
  })

  it('leaves typing, editing keys, unsupported find keys, and Enter on panel buttons to the browser', async () => {
    const h = await open(['alpha beta alpha'])
    const cm = h.editor(0)
    const input = search(h.view, 'alpha')
    fireEvent.click(h.view.getByRole('button', { name: 'Next' }))
    const selection = cm.state.selection
    for (const [code, init] of [['KeyA', {}], ['ArrowLeft', {}], ['ArrowRight', { shiftKey: true }], ['Home', {}], ['End', {}],
      ['Backspace', {}], ['KeyA', { ctrlKey: true }], ['KeyC', { ctrlKey: true }], ['KeyV', { ctrlKey: true }],
      ['KeyD', { ctrlKey: true }], ['KeyG', { ctrlKey: true }], ['KeyG', { ctrlKey: true, shiftKey: true }],
      ['F3', {}], ['F3', { shiftKey: true }], ['KeyF', { ctrlKey: true, shiftKey: true }]] as const) {
      expect(press(input, code, init), `${code} ${JSON.stringify(init)}`).toBe(false)
    }
    for (const name of ['Match case', 'Previous', 'Next', 'Close search']) {
      const button = h.view.getByRole('button', { name })
      button.focus()
      expect(press(button, 'Enter'), name).toBe(false)
      expect(press(button, 'KeyG', { ctrlKey: true }), name).toBe(false)
    }
    expect(cm.state.selection.eq(selection)).toBe(true)
    expect(h.view.getByRole('textbox', { name: 'Find' })).toBe(input)
  })

  it.each(['macos', 'linux'] as const)('leaves unsupported source keys to the browser on %s, also with a query open', async (platform) => {
    const h = await open(['alpha beta alpha\nsecond line'], platform)
    const cm = h.editor(0)
    search(h.view, 'alpha')
    cm.focus()
    act(() => { cm.dispatch({ selection: { anchor: 3 } }) })
    const primary = mod(platform)
    for (const [code, init] of [
      ['KeyG', primary], ['KeyG', { ...primary, shiftKey: true }], ['F3', {}], ['F3', { shiftKey: true }],
      ['KeyL', { ...primary, shiftKey: true }], ['KeyG', { ...primary, altKey: true }], ['KeyA', { ...primary, shiftKey: true }],
      ['KeyC', { ...primary, altKey: true }], ['KeyF', { ...primary, shiftKey: true }], ['Home', primary], ['End', primary],
      ['ArrowLeft', { altKey: true }], ['ArrowRight', primary], ['ArrowDown', { ...primary, shiftKey: true }],
      ['PageDown', { altKey: true }], ['Escape', {}], ['Enter', {}], ['Backspace', {}], ['Delete', {}], ['KeyX', {}], ['Tab', {}],
    ] as const) {
      expect(press(cm.contentDOM, code, init), `${code} ${JSON.stringify(init)}`).toBe(false)
    }
    // Neither Mod+G nor F3 moves to a match, and Escape in the source leaves the panel open.
    expect(cm.state.selection.main).toMatchObject({ anchor: 3, head: 3 })
    expect(h.view.getByRole('textbox', { name: 'Find' })).toBeTruthy()
    expect(document.activeElement).toBe(cm.contentDOM)
    expect(cm.state.doc.toString()).toBe('alpha beta alpha\nsecond line')
  })

  it.each([['macos', 'Meta+F', ['⌘', 'F']], ['linux', 'Control+F', ['Ctrl', 'F']]] as const)(
    'shows the find keycaps on %s, focuses the source on line-number presses, and leaves keys on the toolbar, scroller, and page to the browser',
    async (platform, aria, keys) => {
      const h = await open(['alpha\nbeta'], platform)
      const cm = h.editor(0)
      const find = h.view.getByRole('button', { name: 'Find in file' })
      expect(find.getAttribute('aria-keyshortcuts')).toBe(aria)
      fireEvent.pointerEnter(find)
      expect([...h.view.getByRole('tooltip').querySelectorAll('kbd')].map(key => key.textContent)).toEqual(keys)
      fireEvent.pointerLeave(find)
      for (const control of [find, h.view.getByRole('button', { name: 'Copy' }), cm.scrollDOM, document.body]) {
        control.focus()
        for (const [code, init] of [['KeyF', mod(platform)], ['KeyA', mod(platform)], ['KeyC', mod(platform)], ['PageDown', {}]] as const) {
          expect(press(control, code, init), `${control.tagName} ${code}`).toBe(false)
        }
      }
      expect(h.view.queryByRole('textbox', { name: 'Find' })).toBeNull()
      expect(cm.state.selection.main).toMatchObject({ anchor: 0, head: 0 })
      const gutterRow = h.view.container.querySelector<HTMLElement>('.cm-lineNumbers .cm-gutterElement:last-child')!
      const gutterDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      act(() => { gutterRow.dispatchEvent(gutterDown) })
      expect(gutterDown.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(cm.contentDOM)
      expect(press(cm.contentDOM, 'KeyA', mod(platform))).toBe(true)
      expect(cm.state.selection.main).toMatchObject({ from: 0, to: 'alpha\nbeta'.length })
    },
  )

  it('consumes Escape in the find panel before a document-level navigator dismiss handler runs', async () => {
    const h = await open(['alpha beta'])
    const cm = h.editor(0)
    let navigatorDismissed = false
    const onDocumentKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        navigatorDismissed = true
      }
    }
    document.addEventListener('keydown', onDocumentKeyDown)
    try {
      const input = search(h.view, 'alpha')
      const modal = document.createElement('div')
      modal.setAttribute('role', 'dialog')
      modal.setAttribute('aria-modal', 'true')
      document.body.append(modal)
      expect(press(input, 'Escape')).toBe(false)
      modal.remove()

      // A late Escape delivered after compositionend before keyup cancels IME composition without closing the find bar.
      document.removeEventListener('keydown', onDocumentKeyDown)
      fireEvent.compositionStart(input)
      fireEvent.compositionEnd(input)
      const lateEscape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
      act(() => { input.dispatchEvent(lateEscape) })
      expect(lateEscape.defaultPrevented).toBe(false)
      expect(h.view.queryByRole('textbox', { name: 'Find' })).toBe(input)
      fireEvent.keyUp(input, { key: 'Escape', code: 'Escape' })
      document.addEventListener('keydown', onDocumentKeyDown)

      const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
      act(() => { input.dispatchEvent(escape) })
      expect(escape.defaultPrevented).toBe(true)
      expect(navigatorDismissed).toBe(false)
      expect(h.view.queryByRole('textbox', { name: 'Find' })).toBeNull()
      expect(document.activeElement).toBe(cm.contentDOM)
    } finally {
      document.removeEventListener('keydown', onDocumentKeyDown)
    }
  })

  it('yields Mod+F to a user-saved shortcut override and restores Find in file once the override clears', async () => {
    const rt = await SlotTestRuntime.create()
    runtime = rt
    const locale = new LocaleRuntime(rt.ctx)
    rt.ctx.provide('locale', locale)
    rt.slots.installLocale(locale)
    locale.setLocale('en')
    document.documentElement.dataset.platform = 'darwin'
    let currentSnapshot: ShortcutConfigSnapshot = {
      ...initialShortcutConfig(),
      revision: 'rev-1' as ShortcutRevision,
      sequence: 1,
      status: 'ready',
      error: null,
      usingDefaults: false,
      document: {
        schemaVersion: 2,
        profiles: {
          'desktop:macos': {
            'custom.chord': { code: 'KeyA', secondCode: 'KeyF', modifiers: ['meta'] },
          },
        },
      },
    }
    let publishConfig: ((next: ShortcutConfigSnapshot) => void) | undefined
    Object.defineProperty(window, 'dshDesktop', {
      configurable: true,
      value: {
        keyboard: { closeWindow: vi.fn(), subscribe: vi.fn(() => () => {}) },
        shortcuts: {
          get: vi.fn(async () => currentSnapshot),
          edit: vi.fn(async (edit: { type: string }) => {
            currentSnapshot = edit.type === 'set'
              ? {
                ...currentSnapshot,
                revision: 'rev-2' as ShortcutRevision,
                sequence: 2,
                document: {
                  schemaVersion: 2,
                  profiles: { 'desktop:macos': { 'custom.find': { code: 'KeyF', modifiers: ['meta'] } } },
                },
              }
              : {
                ...currentSnapshot,
                revision: 'rev-3' as ShortcutRevision,
                sequence: 3,
                document: { schemaVersion: 2, profiles: {} },
              }
            publishConfig?.(currentSnapshot)
            return { status: 'saved' as const, snapshot: currentSnapshot }
          }),
          recording: vi.fn(async () => {}),
          subscribe: vi.fn((listener: (next: ShortcutConfigSnapshot) => void) => {
            publishConfig = listener
            return () => { publishConfig = undefined }
          }),
        },
      },
    })
    await rt.mount(ShortcutsService, syncedConfig({}))
    const shortcuts = rt.ctx.get('shortcuts')!
    for (const id of ['custom.chord', 'custom.find'] as const) {
      shortcuts.register({
        id: id as ShortcutCommandId,
        label: () => id,
        aliases: [],
        defaults: {},
        regions: ['page', 'editable'],
        modals: [],
        resolve: () => ({ status: 'handled', run: () => {} }),
      })
    }
    await rt.mount({ inject: [...inject], apply })
    function Frame({ renderFactorySlot }: PropsRenderFactories) {
      return renderFactorySlot('code.viewer', {
        code: '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const a = 1\n+const a = 2',
        path: 'change.diff',
        onLoadFailure: vi.fn(),
      })
    }
    await rt.root.declare({}, Frame)
    const view = rt.renderRoot()
    await waitFor(() => {
      expect(shortcuts.catalog.getSnapshot().find(row => row.id === ('custom.chord' as ShortcutCommandId))?.modified).toBe(true)
    })
    expect(shortcuts.fixedCatalog.getSnapshot().map(row => row.id)).toEqual([SAVE_ID])
    expect(shortcuts.catalog.getSnapshot().find(row => row.id === ('custom.chord' as ShortcutCommandId))?.conflicts).toEqual([])
    await act(async () => {
      await shortcuts.edit(
        { type: 'set', id: 'custom.find' as ShortcutCommandId, binding: { code: 'KeyF', modifiers: ['meta'] } },
        shortcuts.config.getSnapshot().revision,
      )
    })
    expect(shortcuts.fixedCatalog.getSnapshot().map(row => row.id)).toEqual([SAVE_ID])
    const findButton = view.getByRole('button', { name: 'Find in file' })
    expect(findButton.hasAttribute('aria-keyshortcuts')).toBe(false)
    const cm = EditorView.findFromDOM(view.container.querySelector<HTMLElement>('.cm-editor')!)!
    cm.focus()
    expect(press(cm.contentDOM, 'KeyF', { metaKey: true })).toBe(false)
    expect(view.queryByRole('textbox', { name: 'Find' })).toBeNull()
    // Toolbar search button still opens the panel, and Mod+F inside the open panel still yields to the user command.
    fireEvent.click(findButton)
    const input = view.getByRole('textbox', { name: 'Find' })
    expect(press(input, 'KeyF', { metaKey: true })).toBe(false)

    // Resetting the user's custom Mod+F overrides restores the fixed Find in file shortcut.
    const revision = shortcuts.config.getSnapshot().revision
    await act(async () => {
      await shortcuts.edit({ type: 'reset-all' }, revision)
    })
    expect(shortcuts.fixedCatalog.getSnapshot().map(row => row.id)).toEqual([SAVE_ID, FIND_ID])
    expect(findButton.getAttribute('aria-keyshortcuts')).toBe('Meta+F')
    cm.focus()
    expect(press(cm.contentDOM, 'KeyF', { metaKey: true })).toBe(true)
    expect(document.activeElement).toBe(view.getByRole('textbox', { name: 'Find' }))
  })

  it('skips composing, locally handled, and modal input', async () => {
    const h = await open(['alpha beta'])
    const cm = h.editor(0)
    cm.focus()
    expect(press(cm.contentDOM, 'ArrowRight', { isComposing: true })).toBe(false)
    // A handler on the source that consumes the key first keeps it from the editor.
    cm.contentDOM.addEventListener('keydown', (event) => { event.preventDefault() }, { once: true })
    press(cm.contentDOM, 'KeyA', { ctrlKey: true })
    expect(cm.state.selection.main).toMatchObject({ anchor: 0, head: 0 })
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    document.body.append(dialog)
    expect(press(cm.contentDOM, 'ArrowRight')).toBe(false)
    expect(cm.state.selection.main).toMatchObject({ anchor: 0, head: 0 })
    dialog.remove()
    expect(press(cm.contentDOM, 'ArrowRight')).toBe(true)
    expect(cm.state.selection.main.head).toBe(1)
  })

  it('forwards keys only to the viewer that holds focus', async () => {
    const h = await open(['first alpha', 'second alpha'])
    const [first, second] = [h.editor(0), h.editor(1)]
    const clipboard = stubClipboard()
    second.focus()
    expect(press(second.contentDOM, 'KeyA', { ctrlKey: true })).toBe(true)
    expect(second.state.selection.main).toMatchObject({ from: 0, to: 'second alpha'.length })
    expect(first.state.selection.main).toMatchObject({ from: 0, to: 0 })
    expect(press(second.contentDOM, 'KeyC', { ctrlKey: true })).toBe(true)
    expect(clipboard.writeText).toHaveBeenLastCalledWith('second alpha')
    first.focus()
    expect(press(first.contentDOM, 'KeyF', { ctrlKey: true })).toBe(true)
    expect(first.dom.querySelector('.cm-search')).not.toBeNull()
    expect(second.dom.querySelector('.cm-search')).toBeNull()
    await settleClipboard()
  })

  it('stops forwarding to editors that remount or unmount, and to input without a target', async () => {
    const h = await open(['alpha beta', 'gamma delta'])
    const observer = h.observer()
    const replaced = h.editor(0)
    const clipboard = stubClipboard()
    const pending = Promise.withResolvers<undefined>()
    clipboard.writeText.mockReturnValueOnce(pending.promise)
    replaced.focus()
    act(() => { replaced.dispatch({ selection: { anchor: 0, head: 5 } }) })
    expect(press(replaced.contentDOM, 'KeyC', { ctrlKey: true })).toBe(true)
    h.remount()
    const remounted = h.editor(0)
    expect(remounted).not.toBe(replaced)
    // A copy that completes after its editor was replaced leaves no notice.
    await act(async () => { pending.reject(new Error('late failure')); await pending.promise.catch(() => {}) })
    await settleClipboard()
    expect(h.view.queryByRole('status')).toBeNull()
    expect(deliver(observer, replaced.contentDOM, 'KeyA', { control: true })).toBe(false)
    expect(replaced.state.selection.main).toMatchObject({ anchor: 0, head: 5 })
    remounted.focus()
    expect(press(remounted.contentDOM, 'KeyA', { ctrlKey: true })).toBe(true)
    expect(remounted.state.selection.main).toMatchObject({ from: 0, to: 'alpha beta'.length })
    const unmounted = h.editor(1)
    h.show(1)
    expect(h.view.container.querySelectorAll('.cm-editor')).toHaveLength(1)
    expect(deliver(observer, unmounted.contentDOM, 'KeyA', { control: true })).toBe(false)
    expect(unmounted.state.selection.main).toMatchObject({ anchor: 0, head: 0 })
    expect(deliver(observer, null, 'KeyA', { control: true })).toBe(false)
    expect(deliver(observer, remounted.contentDOM, 'ArrowRight')).toBe(true)
  })

  it('lists Find in file and Save and releases the rows, keycaps, factory, and forwarding with the plugin', async () => {
    const h = await open(['alpha'], 'macos')
    const shortcuts = h.shortcuts as NonNullable<typeof h.shortcuts>
    expect(shortcuts.fixedCatalog.getSnapshot()).toEqual([
      {
        id: FIND_ID, label: 'Find in file', keys: ['⌘', 'F'], bindings: [{ code: 'KeyF', modifiers: ['meta'] }], group: 'application',
      },
      {
        id: SAVE_ID, label: 'Save', keys: ['⌘', 'S'], bindings: [{ code: 'KeyS', modifiers: ['meta'] }], group: 'application',
      },
    ])
    expect(shortcuts.describeBinding({ code: 'KeyF', modifiers: ['primary'] }).conflicts).toEqual([FIND_ID])
    expect(shortcuts.describeBinding({ code: 'KeyS', modifiers: ['primary'] }).conflicts).toEqual([SAVE_ID])
    // The other keys stay assignable to editable commands.
    for (const binding of [{ code: 'KeyC', modifiers: ['primary'] }, { code: 'KeyA', modifiers: ['primary'] },
      { code: 'KeyV', modifiers: ['primary'] }, { code: 'KeyD', modifiers: ['primary'] }, { code: 'ArrowLeft', modifiers: [] },
      { code: 'ArrowDown', modifiers: ['shift'] }, { code: 'Enter', modifiers: [] }, { code: 'Escape', modifiers: [] }] as const) {
      expect(shortcuts.describeBinding(binding).conflicts, binding.code).toEqual([])
    }
    await act(async () => { h.locale.setLocale('zh') })
    expect(shortcuts.fixedCatalog.getSnapshot().map(row => row.label)).toEqual(['在文件中查找', '保存'])
    const observer = h.observer()
    const content = h.editor(0).contentDOM
    await h.feature.dispose()
    expect(h.view.container.querySelector('.cm-editor')).toBeNull()
    expect(shortcuts.fixedCatalog.getSnapshot()).toEqual([])
    expect(shortcuts.describeBinding({ code: 'KeyF', modifiers: ['primary'] }).conflicts).toEqual([])
    expect(shortcuts.describeBinding({ code: 'KeyS', modifiers: ['primary'] }).conflicts).toEqual([])
    expect(deliver(observer, content, 'KeyA', { meta: true })).toBe(false)
    expect(h.locale.bind('codeViewer')('search')).toBe('search')
  })

  it('exports a no-op host plugin entry for Loader registration', () => {
    expect(hostApply).not.toThrow()
  })

  it('keeps the buttons and offers neither keys nor keycaps without a keyboard service, until one arrives', async () => {
    const h = await open(['alpha beta alpha'], null)
    const cm = h.editor(0)
    const clipboard = stubClipboard()
    const find = h.view.getByRole('button', { name: 'Find in file' })
    expect(find.hasAttribute('aria-keyshortcuts')).toBe(false)
    fireEvent.pointerEnter(find)
    expect(h.view.getByRole('tooltip').querySelector('kbd')).toBeNull()
    fireEvent.pointerLeave(find)
    cm.focus()
    expect(press(cm.contentDOM, 'KeyA', { ctrlKey: true })).toBe(false)
    expect(press(cm.contentDOM, 'KeyF', { ctrlKey: true })).toBe(false)
    expect(cm.state.selection.main).toMatchObject({ anchor: 0, head: 0 })
    const input = search(h.view, 'alpha')
    fireEvent.click(h.view.getByRole('button', { name: 'Next' }))
    fireEvent.click(h.view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(11)
    expect(press(input, 'Enter')).toBe(false)
    expect(press(input, 'Escape')).toBe(false)
    expect(cm.state.selection.main.from).toBe(11)
    fireEvent.click(h.view.getByRole('button', { name: 'Close search' }))
    expect(h.view.queryByRole('textbox', { name: 'Find' })).toBeNull()
    fireEvent.click(h.view.getByRole('button', { name: 'Copy' }))
    await settleClipboard()
    expect(clipboard.writeText).toHaveBeenLastCalledWith('alpha beta alpha')
    const service = await keyboard(h.rt, 'linux')
    expect(find.getAttribute('aria-keyshortcuts')).toBe('Control+F')
    cm.focus()
    expect(press(cm.contentDOM, 'KeyA', { ctrlKey: true })).toBe(true)
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 'alpha beta alpha'.length })
    await service.dispose()
    expect(find.hasAttribute('aria-keyshortcuts')).toBe(false)
    act(() => { cm.dispatch({ selection: { anchor: 0 } }) })
    expect(press(cm.contentDOM, 'KeyA', { ctrlKey: true })).toBe(false)
    expect(cm.state.selection.main).toMatchObject({ anchor: 0, head: 0 })
  })

  it('defaults to light highlighting without a theme service and follows theme changes in place while mounted', async () => {
    const h = await open(['const answer = 42'], null)
    const cm = h.editor(0)
    expect(cm.state.facet(EditorView.darkTheme)).toBe(false)

    let current = themeSnapshot({ colorScheme: 'dark' })
    const themeService = await h.rt.mount({
      apply(scope) {
        scope.provide('theme', { getTheme: () => current } as ThemeRuntime)
      },
    })
    expect(h.editor(0)).toBe(cm)
    expect(cm.state.facet(EditorView.darkTheme)).toBe(true)

    act(() => {
      current = themeSnapshot({ colorScheme: 'light' })
      h.rt.ctx.emit('theme/change', current)
    })
    expect(cm.state.facet(EditorView.darkTheme)).toBe(false)

    act(() => {
      current = themeSnapshot({ colorScheme: 'dark' })
      h.rt.ctx.emit('theme/change', current)
    })
    expect(cm.state.facet(EditorView.darkTheme)).toBe(true)

    await themeService.dispose()
    expect(h.editor(0)).toBe(cm)
    expect(cm.state.facet(EditorView.darkTheme)).toBe(false)

    act(() => {
      h.rt.ctx.emit('theme/change', themeSnapshot({ colorScheme: 'dark' }))
    })
    expect(cm.state.facet(EditorView.darkTheme)).toBe(false)
  })
})

/** Mount the plugin with one viewer whose tab lifetime the spec controls. */
async function openRetained() {
  await runtime?.dispose()
  const { rt } = await createRuntime()
  await keyboard(rt, 'linux')
  const feature = await rt.mount({ inject: [...inject], apply })
  const controller = new AbortController()
  const scrollportRef = vi.fn<NonNullable<CodeViewerInput['scrollportRef']>>()
  const page = createSnapshotStore({
    address: 'file:///source.ts',
    code: 'const alpha = 1\nconst beta = 2',
    editing: false,
    visible: true,
    signal: controller.signal,
  }, { flush: 'sync' })
  const onDirtyChange = vi.fn<(dirty: boolean) => void>()
  function Frame({ renderFactorySlot }: PropsRenderFactories) {
    const current = useSyncExternalStore(l => page.subscribe(l), () => page.getSnapshot())
    return (
      <div>
        {current.visible && renderFactorySlot('code.viewer', {
          code: current.code,
          path: 'source.ts',
          wrap: false,
          scrollportRef,
          onLoadFailure: vi.fn(),
          edit: current.editing
            ? { editing: true, onEnterEdit: vi.fn(), onExitEdit: vi.fn(), onSave: vi.fn(), onDirtyChange }
            : undefined,
          retain: { key: 'session-1\0tab1', address: current.address, signal: current.signal },
        })}
      </div>
    )
  }
  await rt.root.declare({}, Frame)
  const view = rt.renderRoot()
  const dom = (): HTMLElement | undefined => view.container.querySelector<HTMLElement>('.cm-editor') ?? undefined
  const editor = (): EditorView => EditorView.findFromDOM(dom() as HTMLElement) as EditorView
  await waitFor(() => { expect(dom()).toBeDefined() })
  return {
    rt, feature, view, controller, scrollportRef, onDirtyChange, dom, editor,
    update: (patch: Partial<ReturnType<typeof page.getSnapshot>>) => {
      act(() => { page.set({ ...page.getSnapshot(), ...patch }) })
    },
  }
}

describe('editor retention across tab remounts', () => {
  it('keeps no read-only editor', async () => {
    const h = await openRetained()
    const first = h.editor()
    const destroy = vi.spyOn(PreviewEditor.prototype, 'destroy')
    h.update({ visible: false })
    await waitFor(() => { expect(h.dom()).toBeUndefined() })
    expect(destroy).toHaveBeenCalledOnce()
    h.update({ visible: true })
    await waitFor(() => { expect(h.dom()).toBeDefined() })
    expect(h.editor()).not.toBe(first)
  })

  it('adopts the same editor with its search panel and selection after remounts, also when edit mode ended meanwhile', async () => {
    const h = await openRetained()
    h.update({ editing: true })
    const first = h.editor()
    const dom = h.dom()
    const destroy = vi.spyOn(PreviewEditor.prototype, 'destroy')
    act(() => { first.dispatch({ selection: { anchor: 6, head: 11 } }) })
    fireEvent.click(h.view.getByRole('button', { name: 'Find in file' }))
    fireEvent.input(h.view.getByRole('textbox', { name: 'Find' }), { target: { value: 'alpha' } })

    h.update({ visible: false })
    await waitFor(() => { expect(h.dom()).toBeUndefined() })
    expect(first.dom.parentNode).toBeNull()
    expect(destroy).not.toHaveBeenCalled()

    h.update({ visible: true })
    await waitFor(() => { expect(h.dom()).toBe(dom) })
    expect(h.editor()).toBe(first)
    expect((h.view.getByRole('textbox', { name: 'Find' }) as HTMLInputElement).value).toBe('alpha')
    expect(first.state.selection.main).toMatchObject({ from: 6, to: 11 })
    expect(h.view.getByRole('button', { name: 'Find in file' }).hasAttribute('data-active')).toBe(true)

    fireEvent.click(h.view.getByRole('button', { name: 'Find in file' }))
    expect(h.view.queryByRole('textbox', { name: 'Find' })).toBeNull()
    first.focus()
    expect(press(first.contentDOM, 'KeyF', { ctrlKey: true })).toBe(true)
    expect(h.view.getByRole('textbox', { name: 'Find' })).not.toBeNull()

    h.update({ visible: false })
    await waitFor(() => { expect(h.dom()).toBeUndefined() })
    h.update({ code: 'const gamma = 3', editing: false, visible: true })
    await waitFor(() => { expect(h.dom()).toBe(dom) })
    expect(first.state.doc.toString()).toBe('const gamma = 3')
    expect(first.state.readOnly).toBe(true)
  })

  it('keeps edit mode, unsaved buffer, selection, search panel, and full undo/redo stack across a tab remount', async () => {
    const h = await openRetained()
    h.update({ editing: true })
    await waitFor(() => { expect(h.editor().state.readOnly).toBe(false) })
    const first = h.editor()
    const dirtyOf = () => h.onDirtyChange.mock.calls.at(-1)?.[0]
    expect(dirtyOf()).toBeUndefined()
    act(() => { first.dispatch({ changes: { from: 14, to: 15, insert: '9' } }) })
    expect(dirtyOf()).toBe(true)
    fireEvent.click(h.view.getByRole('button', { name: 'Find in file' }))
    fireEvent.input(h.view.getByRole('textbox', { name: 'Find' }), { target: { value: 'beta' } })
    act(() => { first.dispatch({ selection: { anchor: 6, head: 11 } }) })

    h.update({ visible: false })
    await waitFor(() => { expect(h.dom()).toBeUndefined() })
    h.update({ visible: true })
    await waitFor(() => { expect(h.dom()).not.toBeUndefined() })
    expect(h.editor()).toBe(first)
    expect(first.state.doc.toString()).toBe('const alpha = 9\nconst beta = 2')
    expect(first.state.selection.main).toMatchObject({ from: 6, to: 11 })
    expect((h.view.getByRole('textbox', { name: 'Find' }) as HTMLInputElement).value).toBe('beta')
    act(() => { expect(undo(first)).toBe(true) })
    expect(dirtyOf()).toBe(false)
    act(() => { expect(redo(first)).toBe(true) })
    expect(dirtyOf()).toBe(true)
  })

  it('destroys retained editors on tab abort, content-address change, or plugin unload', async () => {
    const h1 = await openRetained()
    h1.update({ editing: true })
    const first = h1.editor()
    const destroy = vi.spyOn(PreviewEditor.prototype, 'destroy')
    h1.update({ visible: false })
    await waitFor(() => { expect(h1.dom()).toBeUndefined() })
    act(() => { h1.controller.abort() })
    expect(destroy).toHaveBeenCalledTimes(1)
    h1.update({ visible: true })
    await waitFor(() => { expect(h1.dom()).not.toBeUndefined() })
    expect(h1.editor()).not.toBe(first)
    // Unmounting after the tab signal already aborted destroys immediately without retaining.
    h1.update({ visible: false })
    await waitFor(() => { expect(h1.dom()).toBeUndefined() })
    expect(destroy).toHaveBeenCalledTimes(2)

    const h2 = await openRetained()
    h2.update({ editing: true })
    const second = h2.editor()
    h2.update({ visible: false })
    await waitFor(() => { expect(h2.dom()).toBeUndefined() })
    h2.update({ address: 'file:///other.ts', visible: true })
    await waitFor(() => { expect(h2.dom()).not.toBeUndefined() })
    expect(h2.editor()).not.toBe(second)
    expect(destroy).toHaveBeenCalledTimes(3)

    h2.update({ visible: false })
    await waitFor(() => { expect(h2.dom()).toBeUndefined() })
    await h2.feature.dispose()
    expect(destroy).toHaveBeenCalledTimes(4)

    // Unloading the plugin while a retained viewer is still mounted destroys its editor on unmount while signal stays open.
    const h3 = await openRetained()
    h3.update({ editing: true })
    expect(h3.controller.signal.aborted).toBe(false)
    await h3.feature.dispose()
    await waitFor(() => {
      expect(h3.dom()).toBeUndefined()
      expect(destroy).toHaveBeenCalledTimes(5)
    })
    expect(h3.controller.signal.aborted).toBe(false)
  })
})
