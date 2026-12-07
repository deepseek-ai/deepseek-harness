// @vitest-environment jsdom
/** Read-only selection and renderer-owned scroll restoration use the real CodeMirror view. */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { fireEvent, waitFor } from '@testing-library/react'
import { SearchQuery, openSearchPanel, selectMatches, setSearchQuery } from '@codemirror/search'
import { PreviewEditor } from '../src/client/source/editor.ts'
import { installCodeMirrorGeometry } from './codemirror-geometry.ts'

let restoreGeometry: () => void
const editors: PreviewEditor[] = []
beforeEach(() => { restoreGeometry = installCodeMirrorGeometry() })
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
  document.body.replaceChildren()
  restoreGeometry()
  vi.restoreAllMocks()
})

function mount(text = Array.from({ length: 2000 }, (_, index) => `line ${index} alpha`).join('\n')): PreviewEditor {
  const parent = document.createElement('div')
  document.body.append(parent)
  const editor = new PreviewEditor(parent, {
    text, wrap: false, phrases: {}, label: 'Code', path: 'source.unknown', onHighlightFailure: vi.fn(), onSelectAll: vi.fn(),
  })
  editors.push(editor)
  return editor
}

describe('PreviewEditor review regressions', () => {
  it('extends and contracts keyboard selection while editing commands leave source intact', () => {
    const { view } = mount('alpha beta\nsecond line')
    view.focus()
    fireEvent.keyDown(view.contentDOM, { key: 'ArrowRight', shiftKey: true })
    expect(view.state.selection.main.to).toBe(1)
    fireEvent.keyDown(view.contentDOM, { key: 'ArrowRight', shiftKey: true })
    expect(view.state.selection.main.to).toBe(2)
    fireEvent.keyDown(view.contentDOM, { key: 'ArrowLeft', shiftKey: true })
    expect(view.state.selection.main.to).toBe(1)
    for (const key of ['Backspace', 'Delete', 'Enter']) fireEvent.keyDown(view.contentDOM, { key })
    expect(view.state.doc.toString()).toBe('alpha beta\nsecond line')
  })

  it('selects the full virtual document with the platform select-all binding', () => {
    const { view } = mount()
    view.focus()
    expect(view.contentDOM.textContent.length).toBeLessThan(view.state.doc.length)
    const mac = /Mac/.test(navigator.platform)
    fireEvent.keyDown(view.contentDOM, { key: 'a', metaKey: mac, ctrlKey: !mac })
    expect(view.state.selection.main.from).toBe(0)
    expect(view.state.selection.main.to).toBe(view.state.doc.length)
  })

  it('retains every search match as a separate selection', () => {
    const { view } = mount('alpha beta alpha\nalpha')
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'alpha' })) })
    expect(selectMatches(view)).toBe(true)
    expect(view.state.selection.ranges.map(range => view.state.sliceDoc(range.from, range.to))).toEqual(['alpha', 'alpha', 'alpha'])
  })

  it('restores the latest requested offset after measurement and clamps a shorter document', async () => {
    const editor = mount()
    const height = vi.spyOn(editor.view.scrollDOM, 'scrollHeight', 'get').mockReturnValue(25_000)
    vi.spyOn(editor.view.scrollDOM, 'clientHeight', 'get').mockReturnValue(400)
    editor.restoreScroll(6000)
    editor.restoreScroll(9000)
    await waitFor(() => { expect(editor.view.scrollDOM.scrollTop).toBe(9000) })
    height.mockReturnValue(1000)
    editor.restoreScroll(9000)
    await waitFor(() => { expect(editor.view.scrollDOM.scrollTop).toBe(600) })
  })

  it.each(['wheel', 'touchStart', 'pointerDown', 'keyDown'] as const)('lets %s cancel a pending scroll restoration', async (gesture) => {
    const editor = mount()
    vi.spyOn(editor.view.scrollDOM, 'scrollHeight', 'get').mockReturnValue(25_000)
    fireEvent[gesture](editor.view.scrollDOM)
    editor.restoreScroll(9000)
    fireEvent[gesture](editor.view.scrollDOM)
    editor.view.scrollDOM.scrollTop = 100
    await new Promise<void>((resolve) => {
      editor.view.requestMeasure({ read: () => undefined, write: () => { resolve() } })
    })
    expect(editor.view.scrollDOM.scrollTop).toBe(100)
  })

  it('stops restoring when the scrollport cannot move toward the target', async () => {
    const editor = mount()
    vi.spyOn(editor.view.scrollDOM, 'scrollHeight', 'get').mockReturnValue(25_000)
    vi.spyOn(editor.view.scrollDOM, 'scrollTop', 'get').mockReturnValue(0)
    const measure = vi.spyOn(editor.view, 'requestMeasure')
    editor.restoreScroll(9000)
    await new Promise<void>(resolve => requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) }))
    expect(measure.mock.calls.filter(([request]) => request?.key === editor)).toHaveLength(1)
  })

  it('clears a line mark after its fade, on a newer reveal, and when the document is replaced', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => { vi.useRealTimers() })
    const editor = mount('first\nsecond\nthird')
    const marked = () => [...editor.view.dom.querySelectorAll<HTMLElement>('[data-textpreview-mark]')].map(line => line.dataset.textpreviewMark)
    editor.revealLine(2)
    vi.advanceTimersByTime(1500)
    editor.revealLine(3)
    vi.advanceTimersByTime(1500)
    expect(marked()).toEqual(['3'])
    vi.advanceTimersByTime(500)
    expect(marked()).toEqual([])
    editor.revealLine(1)
    editor.update({ text: 'replacement', wrap: false, phrases: {}, label: 'Code' })
    expect(marked()).toEqual([])
    editor.revealLine(1)
    editor.destroy()
    vi.advanceTimersByTime(2000)
  })

  it('leaves other search panel buttons and non-element click targets to CodeMirror', () => {
    const editor = mount('alpha beta alpha')
    openSearchPanel(editor.view)
    editor.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'alpha' })) })
    editor.view.dom.querySelector<HTMLButtonElement>('.cm-search button[name="next"]')!.click()
    expect(editor.view.state.selection.main.from).toBe(0)
    editor.view.contentDOM.querySelector('.cm-line')!.firstChild!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(editor.view.state.selection.ranges).toHaveLength(1)
  })

  it('loads a filename grammar for an upper-case extension', () => {
    const shell = LanguageDescription.matchFilename(languages, 'script.sh')!
    const load = vi.spyOn(shell, 'load')
    mount('echo alpha').destroy()
    expect(load).not.toHaveBeenCalled()
    const parent = document.createElement('div')
    document.body.append(parent)
    editors.push(new PreviewEditor(parent, { text: 'echo alpha', wrap: false, phrases: {}, label: 'Code', path: 'script.SH', onHighlightFailure: vi.fn(), onSelectAll: vi.fn() }))
    expect(load).toHaveBeenCalled()
  })

  it('lets a line navigation supersede a pending restore and disposes queued measurements', async () => {
    const editor = mount()
    vi.spyOn(editor.view.scrollDOM, 'scrollHeight', 'get').mockReturnValue(25_000)
    editor.restoreScroll(9000)
    editor.revealLine(1)
    await new Promise<void>((resolve) => {
      editor.view.requestMeasure({ read: () => undefined, write: () => { resolve() } })
    })
    expect(editor.view.scrollDOM.scrollTop).toBe(0)
    editor.restoreScroll(9000)
    editor.destroy()
    await new Promise<void>(resolve => requestAnimationFrame(() => { resolve() }))
    expect(editor.view.scrollDOM.scrollTop).toBe(0)
  })
})
