// @vitest-environment jsdom
/** Read-only selection, forwarded key actions, copied text, and renderer-owned scroll restoration use the real CodeMirror view. */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EditorSelection } from '@codemirror/state'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { getSearchQuery } from '@codemirror/search'
import { fireEvent, waitFor } from '@testing-library/react'
import { PreviewEditor } from '../src/client/code/editor.ts'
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
    text, wrap: false, phrases: {}, label: 'Code', path: 'source.unknown', onHighlightFailure: vi.fn(),
  })
  editors.push(editor)
  return editor
}

describe('PreviewEditor review regressions', () => {
  it('binds no keys of its own and runs forwarded actions without changing the source', () => {
    const editor = mount('alpha beta\nsecond line')
    const { view } = editor
    view.focus()
    for (const init of [{ key: 'ArrowRight', shiftKey: true }, { key: 'a', code: 'KeyA', metaKey: true },
      { key: 'a', code: 'KeyA', ctrlKey: true }, { key: 'f', code: 'KeyF', ctrlKey: true }, { key: 'Escape' }, { key: 'Backspace' }]) {
      expect(fireEvent.keyDown(view.contentDOM, init), JSON.stringify(init)).toBe(true)
    }
    expect(view.state.selection.main).toMatchObject({ anchor: 0, head: 0 })
    expect(view.dom.querySelector('.cm-search')).toBeNull()
    editor.run('selectCharRight')
    editor.run('selectCharRight')
    editor.run('selectCharLeft')
    expect(view.state.selection.main).toMatchObject({ anchor: 0, head: 1 })
    editor.run('paste')
    expect(view.state.doc.toString()).toBe('alpha beta\nsecond line')
  })

  it('selects the full virtual document', () => {
    const editor = mount()
    const { view } = editor
    expect(view.contentDOM.textContent.length).toBeLessThan(view.state.doc.length)
    editor.run('selectAll')
    expect(view.state.selection.main).toMatchObject({ from: 0, to: view.state.doc.length })
  })

  it('copies the selected ranges, otherwise each line holding a cursor once, as CodeMirror does', () => {
    const editor = mount('first line\nsecond line\n\nfourth line')
    editor.view.dispatch({ selection: EditorSelection.create([
      EditorSelection.range(0, 5), EditorSelection.cursor(8), EditorSelection.range(11, 17),
    ]) })
    expect(editor.copiedText()).toBe('first\nsecond')
    editor.view.dispatch({ selection: EditorSelection.create([
      EditorSelection.cursor(1), EditorSelection.cursor(3), EditorSelection.cursor(15), EditorSelection.cursor(23),
    ]) })
    expect(editor.copiedText()).toBe('first line\nsecond line\n')
  })

  it('selects the query of an open find panel without replacing it, and leaves focus alone while the panel is closed', () => {
    const editor = mount('alpha beta')
    editor.view.focus()
    editor.run('focusSearchField')
    expect(document.activeElement).toBe(editor.view.contentDOM)
    editor.run('openSearchPanel')
    const field = editor.view.dom.querySelector<HTMLInputElement>('.cm-search [main-field]')!
    fireEvent.input(field, { target: { value: 'beta' } })
    editor.view.dispatch({ selection: { anchor: 0, head: 5 } })
    editor.view.focus()
    editor.run('focusSearchField')
    expect(document.activeElement).toBe(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4])
    expect(getSearchQuery(editor.view.state).search).toBe('beta')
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

  it('loads a filename grammar for an upper-case extension', () => {
    const shell = LanguageDescription.matchFilename(languages, 'script.sh')!
    const load = vi.spyOn(shell, 'load')
    mount('echo alpha').destroy()
    expect(load).not.toHaveBeenCalled()
    const parent = document.createElement('div')
    document.body.append(parent)
    editors.push(new PreviewEditor(parent, { text: 'echo alpha', wrap: false, phrases: {}, label: 'Code', path: 'script.SH', onHighlightFailure: vi.fn() }))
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
