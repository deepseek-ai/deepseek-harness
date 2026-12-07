// @vitest-environment jsdom
/** Source search and incremental updates use the real CodeMirror state, commands, and view. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { SearchQuery, getSearchQuery, openSearchPanel, replaceNext, setSearchQuery } from '@codemirror/search'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { absoluteFileAddress, sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { SourceBody } from '../src/client/source/SourceBody.tsx'
import { PreviewEditor } from '../src/client/source/editor.ts'
import type { SourceBodyProps } from '../src/client/source/SourceBody.tsx'
import { en, zh } from '../src/client/source/locales.ts'
import { installCodeMirrorGeometry } from './codemirror-geometry.ts'

const SESSION = 'code-preview' as SessionId
let restoreGeometry: () => void
beforeEach(() => {
  restoreGeometry = installCodeMirrorGeometry()
  // Browsers focus a text field on select(); jsdom only records the selection.
  vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (this: HTMLInputElement) { this.focus() })
})
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

function props(text: string, overrides: Partial<SourceBodyProps> = {}): SourceBodyProps {
  return {
    resourceAddress: sessionFileAddress(SESSION, 'source.ts'), sessionId: SESSION,
    content: { kind: 'text', text, pages: [{ offset: 1, text, lines: text.split('\n').length }], eof: true },
    wrap: false, scrollportRef: vi.fn(), t: (key: keyof typeof en) => en[key],
    useFindShortcut: selector => selector(undefined), ...overrides,
  } as SourceBodyProps
}

function editor(root: HTMLElement): EditorView {
  const dom = root.querySelector<HTMLElement>('.cm-editor')
  const view = dom === null ? null : EditorView.findFromDOM(dom)
  if (view === null) throw new Error('missing source editor')
  return view
}

async function renderSource(input: SourceBodyProps) {
  const view = render(<SourceBody {...input} />)
  await waitFor(() => { expect(view.container.querySelector('.cm-editor')).not.toBeNull() })
  return view
}

function search(view: ReturnType<typeof render>, query: string): HTMLElement {
  fireEvent.click(view.getByRole('button', { name: 'Find in file' }))
  const input = view.getByRole('textbox', { name: 'Find' })
  fireEvent.change(input, { target: { value: query } })
  return input
}

describe('SourceBody', () => {
  it('rejects malformed file addresses and ignores non-text content', async () => {
    expect(() => SourceBody(props('plain', { resourceAddress: 'not-a-file-address' }))).toThrow('not a file address')
    const view = await renderSource(props('plain'))
    view.rerender(<SourceBody {...props('', { content: { kind: 'bytes', data: new Uint8Array() } })} />)
    expect(view.container.textContent).toBe('')
  })

  it.each([
    [sessionFileAddress(SESSION, 'src/space # question?.TS'), 'typescript'],
    [absoluteFileAddress('C:/project/module.MJS'), 'javascript'],
  ])('decodes %s, displays line numbers, and remains read-only', async (resourceAddress, language) => {
    const view = await renderSource(props('const answer = 42\n', { resourceAddress }))
    expect(view.getByText(language)).toBeTruthy()
    const cm = editor(view.container)
    expect(cm.state.doc.toString()).toBe('const answer = 42\n')
    expect(cm.state.readOnly).toBe(true)
    expect(cm.contentDOM.getAttribute('contenteditable')).toBe('false')
    expect(view.getByRole('textbox', { name: 'Code' }).getAttribute('aria-readonly')).toBe('true')
    expect(view.container.querySelector('.cm-lineNumbers')?.textContent).toContain('2')
    const copy = view.getByRole('button', { name: 'Copy' })
    expect(copy.textContent).toBe('')
    expect(view.getAllByRole('button')).toHaveLength(2)
    fireEvent.pointerEnter(copy)
    expect(view.getByRole('tooltip').textContent).toBe('Copy')
    fireEvent.pointerLeave(copy)
    search(view, 'answer')
    expect(replaceNext(cm)).toBe(false)
    expect(cm.state.doc.toString()).toBe('const answer = 42\n')
    expect(view.queryByRole('textbox', { name: 'Replace' })).toBeNull()
  })

  it('finds next and previous matches, wraps, and closes with Escape without changing source', async () => {
    const view = await renderSource(props('alpha beta alpha'))
    const cm = editor(view.container)
    const input = search(view, 'alpha')
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 })
    expect(cm.state.selection.main.from).toBe(0)
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(11)
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 })
    expect(cm.state.selection.main.from).toBe(0)
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13, shiftKey: true })
    expect(cm.state.selection.main.from).toBe(11)
    fireEvent.click(view.getByRole('button', { name: 'Previous' }))
    expect(cm.state.selection.main.from).toBe(0)
    fireEvent.keyDown(input, { key: 'Escape', keyCode: 27 })
    expect(view.queryByRole('textbox', { name: 'Find' })).toBeNull()
    expect(document.activeElement).toBe(cm.contentDOM)
    expect(cm.state.doc.toString()).toBe('alpha beta alpha')
  })

  it.each([
    ['control', 'ctrlKey', 'metaKey', ['Ctrl', 'F'], 'Control+F'],
    ['meta', 'metaKey', 'ctrlKey', ['⌘', 'F'], 'Meta+F'],
  ] as const)('with a %s shortcut opens search with %s+F, leaves %s+F to the platform, and shows registered keycaps', async (shortcutModifier, modifier, other, keys, aria) => {
    const shortcut = { keys, modifier: shortcutModifier }
    const view = await renderSource(props('alpha', { useFindShortcut: selector => selector(shortcut) }))
    const find = view.getByRole('button', { name: 'Find in file' })
    expect(find.getAttribute('aria-keyshortcuts')).toBe(aria)
    fireEvent.pointerEnter(find)
    expect([...view.getByRole('tooltip').querySelectorAll('kbd')].map(key => key.textContent)).toEqual(keys)
    fireEvent.pointerLeave(find)
    const ignored = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'f', code: 'KeyF', [other]: true })
    fireEvent(view.getByRole('button', { name: 'Copy' }), ignored)
    expect(ignored.defaultPrevented).toBe(false)
    for (const init of [{ key: 'f', code: 'KeyF', altKey: true }, { key: 'f', code: 'KeyF', shiftKey: true }, { key: 'g', code: 'KeyG' }]) {
      const unrelated = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init, [modifier]: true })
      fireEvent(view.getByRole('button', { name: 'Copy' }), unrelated)
      expect(unrelated.defaultPrevented).toBe(false)
    }
    // The physical key decides on any layout.
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'а', code: 'KeyF', [modifier]: true })
    fireEvent(view.getByRole('button', { name: 'Copy' }), event)
    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(view.getByRole('textbox', { name: 'Find' }))
  })

  it('keeps query, selection, scrollport and wrap state through append and EOF, then searches replacement contents', async () => {
    const initial = props('alpha\n/* comment', { scrollportRef: vi.fn() })
    const view = await renderSource(initial)
    const cm = editor(view.container)
    const input = search(view, 'alpha')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    cm.scrollDOM.scrollTop = 50
    const appended = props('alpha\n/* comment\nstill comment */\nalpha', { scrollportRef: initial.scrollportRef, wrap: true })
    view.rerender(<SourceBody {...appended} />)
    expect(editor(view.container)).toBe(cm)
    expect(cm.contentDOM.classList.contains('cm-lineWrapping')).toBe(true)
    expect(cm.scrollDOM.scrollTop).toBe(50)
    expect(cm.state.selection.main.from).toBe(0)
    expect(view.getByRole('textbox', { name: 'Find' })).toBe(input)
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(cm.state.doc.length - 5)
    view.rerender(<SourceBody {...props('replacement alpha', { scrollportRef: initial.scrollportRef })} />)
    expect(editor(view.container)).toBe(cm)
    expect(cm.contentDOM.classList.contains('cm-lineWrapping')).toBe(false)
    expect(getSearchQuery(cm.state).search).toBe('alpha')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(12)
  })

  it('copies the entire loaded source without line numbers, including content outside the viewport', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const source = Array.from({ length: 500 }, (_, i) => `const n${i} = ${i};`).join('\n') + '\n'
    const view = await renderSource(props(source))
    fireEvent.click(view.getByRole('button', { name: 'Copy' }))
    await waitFor(() => { expect(view.getByRole('button', { name: 'Copied' })).toBeTruthy() })
    expect(writeText).toHaveBeenCalledWith(source)
    writeText.mockRejectedValue(new Error('permission denied'))
    fireEvent.click(view.getByRole('button', { name: 'Copied' }))
    await waitFor(() => { expect(view.getByRole('button', { name: 'Copy failed. Try again.' })).toBeTruthy() })
    expect(view.getByRole('status').textContent).toBe(en.copyFailed)
    writeText.mockResolvedValue(undefined)
    fireEvent.click(view.getByRole('button', { name: 'Copy failed. Try again.' }))
    await waitFor(() => { expect(view.getByRole('button', { name: 'Copied' })).toBeTruthy() })
    expect(view.queryByRole('status')).toBeNull()
  })

  it('localizes an open search without dropping its query and reports partial loading', async () => {
    const initial = props('alpha', { content: { kind: 'text', text: 'alpha', pages: [], eof: false } })
    const view = await renderSource(initial)
    search(view, 'alpha|beta')
    fireEvent.click(view.getByRole('checkbox', { name: 'Regular expression' }))
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.getByText('Search includes loaded content only')).toBeTruthy()
    view.rerender(<SourceBody {...initial} t={key => zh[key as keyof typeof zh]} />)
    expect(view.getByRole('textbox', { name: '查找' }).getAttribute('placeholder')).toBe('查找')
    expect(view.getByRole('button', { name: '下一处' })).toBeTruthy()
    expect(view.getByRole('checkbox', { name: '正则表达式' })).toBeTruthy()
    expect(getSearchQuery(editor(view.container).state).search).toBe('alpha|beta')
    fireEvent.click(view.getByRole('button', { name: '关闭查找' }))
    expect(view.queryByRole('textbox', { name: '查找' })).toBeNull()
  })

  it('retains multiline grammar state as pages arrive and never executes source markup', async () => {
    const initial = props('/* open comment', { scrollportRef: vi.fn() })
    const view = await renderSource(initial)
    await waitFor(() => { expect(view.container.querySelector('.tok-comment')).not.toBeNull() })
    view.rerender(<SourceBody {...props('/* open comment\ncontinued */\nconst text = "<h1>source</h1>"', { scrollportRef: initial.scrollportRef })} />)
    await waitFor(() => { expect([...view.container.querySelectorAll('.tok-comment')].map(node => node.textContent)).toContain('continued */') })
    expect(view.container.querySelector('h1')).toBeNull()
  })

  it('selects every match beyond the panel command limit and leaves unhandled typing and invalid searches read-only', async () => {
    const view = await renderSource(props('alpha beta alpha'))
    const cm = editor(view.container)
    fireEvent.keyDown(cm.contentDOM, { key: 'x', keyCode: 88 })
    const input = search(view, 'alpha')
    fireEvent.click(view.getByRole('button', { name: 'Select all matches' }))
    expect(cm.state.selection.ranges.map(range => [range.from, range.to])).toEqual([[0, 5], [11, 16]])
    fireEvent.click(view.getByRole('checkbox', { name: 'Regular expression' }))
    fireEvent.change(input, { target: { value: 'x*' } })
    fireEvent.click(view.getByRole('button', { name: 'Select all matches' }))
    expect(cm.state.selection.ranges.map(range => [range.from, range.to])).toEqual([[0, 5], [11, 16]])
    fireEvent.click(view.getByRole('checkbox', { name: 'Regular expression' }))
    fireEvent.change(input, { target: { value: 'alpha' } })
    fireEvent.change(input, { target: { value: 'absent' } })
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.container.querySelector('.cm-searchMatch')).toBeNull()
    fireEvent.click(view.getByRole('checkbox', { name: 'Regular expression' }))
    fireEvent.change(input, { target: { value: '[' } })
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    fireEvent.click(view.getByRole('button', { name: 'Select all matches' }))
    expect(cm.state.selection.ranges.map(range => [range.from, range.to])).toEqual([[0, 5], [11, 16]])
    expect(cm.state.doc.toString()).toBe('alpha beta alpha')
  })

  it('selects more than 1,000 loaded matches', async () => {
    const view = await renderSource(props(Array.from({ length: 1500 }, (_, index) => `const n${index} = ${index}`).join('\n')))
    search(view, 'const')
    fireEvent.click(view.getByRole('button', { name: 'Select all matches' }))
    expect(editor(view.container).state.selection.ranges).toHaveLength(1500)
    expect(view.queryByText(en.selectionLimited)).toBeNull()
  })

  it('selects the first 100,000 matches and reports the remainder only while that selection stands', async () => {
    const t = (key: keyof typeof en, params?: Record<string, unknown>) => key === 'selectionLimited' ? `limited ${String(params?.['count'])}` : en[key]
    const view = await renderSource(props('x'.repeat(100_001), { t } as Partial<SourceBodyProps>))
    const input = search(view, 'x')
    const selectAll = () => { fireEvent.click(view.getByRole('button', { name: 'Select all matches' })) }
    const notice = () => view.queryByText('limited 100000')
    selectAll()
    const cm = editor(view.container)
    expect(cm.state.selection.ranges).toHaveLength(100_000)
    expect(cm.state.selection.ranges.at(-1)?.to).toBe(100_000)
    expect(notice()?.getAttribute('role')).toBe('status')
    act(() => { cm.dispatch({ selection: { anchor: 0 } }) })
    expect(notice()).toBeNull()
    selectAll()
    expect(notice()).not.toBeNull()
    act(() => { cm.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'x' })) }) })
    expect(notice()).toBeNull()
    selectAll()
    expect(notice()).not.toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Close search' }))
    expect(notice()).toBeNull()
    expect(input.isConnected).toBe(false)
  }, 60_000)

  it('clears a previous select-all notice when an invalid query selects nothing', async () => {
    const onSelectAll = vi.fn()
    const parent = document.createElement('div')
    document.body.append(parent)
    const preview = new PreviewEditor(parent, {
      text: 'alpha', wrap: false, phrases: {}, label: 'Code', path: 'source.ts', onHighlightFailure: vi.fn(), onSelectAll,
    })
    openSearchPanel(preview.view)
    preview.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: '[', regexp: true })) })
    onSelectAll.mockClear()
    parent.querySelector<HTMLButtonElement>('.cm-search button[name="select"]')!.click()
    expect(onSelectAll).toHaveBeenCalledWith(false)
    preview.destroy()
  })

  it('leaves Mod+F inside the preview to the editor while the keyboard registry is absent', async () => {
    const view = await renderSource(props('alpha'))
    const find = view.getByRole('button', { name: 'Find in file' })
    expect(find.hasAttribute('aria-keyshortcuts')).toBe(false)
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'f', code: 'KeyF', ctrlKey: true })
    fireEvent(view.getByRole('button', { name: 'Copy' }), event)
    expect(event.defaultPrevented).toBe(false)
  })

  it.each(['source.unknown', 'table.csv', 'CMakeLists.txt'])('keeps %s searchable with filename-only or absent grammar metadata', async (name) => {
    const bound = vi.fn<SourceBodyProps['scrollportRef']>()
    const view = await renderSource(props('alpha', { resourceAddress: sessionFileAddress(SESSION, name), scrollportRef: bound }))
    const { revealLine } = bound.mock.calls.at(-1)![1]!
    act(() => { revealLine(0); revealLine(2); revealLine(1) })
    const mark = view.container.querySelector('[data-textpreview-mark]')!
    expect(mark.textContent).toBe('alpha')
    search(view, 'alpha')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(editor(view.container).state.selection.main.to).toBe(5)
  })

  it('clears copy feedback and ignores a clipboard completion after unmount', async () => {
    const pending = Promise.withResolvers<undefined>()
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockReturnValueOnce(pending.promise)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const view = await renderSource(props('alpha'))
    vi.useFakeTimers()
    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Copy' })) })
    expect(view.getByRole('button', { name: 'Copied' })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(view.getByRole('button', { name: 'Copy' })).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Copy' }))
    view.unmount()
    await act(async () => { pending.resolve(undefined); await pending.promise })
    expect(view.container.textContent).toBe('')
  })

  it('ignores a grammar that finishes successfully after the source unmounts', async () => {
    const language = LanguageDescription.matchLanguageName(languages, 'typescript')!
    const support = await language.load()
    const pending = Promise.withResolvers<typeof support>()
    vi.spyOn(language, 'load').mockReturnValueOnce(pending.promise)
    const view = await renderSource(props('alpha'))
    view.unmount()
    await act(async () => { pending.resolve(support); await pending.promise })
    expect(document.querySelector('.cm-editor')).toBeNull()
  })

  it('keeps source and search usable when a grammar fails, and ignores late completion after unmount', async () => {
    const language = LanguageDescription.matchLanguageName(languages, 'typescript')!
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof language.load>>>()
    vi.spyOn(language, 'load').mockReturnValueOnce(Promise.reject(new Error('chunk unavailable'))).mockReturnValueOnce(pending.promise)
    const view = await renderSource(props('alpha'))
    await waitFor(() => { expect(view.getByRole('status').textContent).toBe(en.highlightFailed) })
    search(view, 'alpha')
    expect(editor(view.container).state.doc.toString()).toBe('alpha')
    view.unmount()
    const next = await renderSource(props('beta'))
    next.unmount()
    await act(async () => { pending.reject(new Error('unmounted import')); await pending.promise.catch(() => {}) })
    expect(document.querySelector('.cm-editor')).toBeNull()
  })
})
