// @vitest-environment jsdom
/** Source search, bundled-grammar resolution, copy controls, and incremental updates use the real CodeMirror view. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { LanguageDescription, highlightingFor } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { SearchQuery, getSearchQuery, replaceNext, setSearchQuery } from '@codemirror/search'
import { tags } from '@lezer/highlight'
import { CodeViewer } from '../src/client/CodeViewer.tsx'
import type { CodeViewerProps } from '../src/client/CodeViewer.tsx'
import { en, zh } from '../src/client/locales.ts'
import { installCodeMirrorGeometry } from './codemirror-geometry.ts'

let restoreGeometry: () => void
beforeEach(() => {
  restoreGeometry = installCodeMirrorGeometry()
  // Browsers focus a text field on select(); jsdom only records the selection.
  vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (this: HTMLInputElement) { this.focus() })
})
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

/** Translate as the locale plugin does: dictionary copy with `{name}` parameters filled in. */
function translate(dictionary: typeof en): CodeViewerProps['t'] {
  return (key, params) => dictionary[key as keyof typeof en].replace(/\{(\w+)\}/g, (_match, name: string) => String(params?.[name]))
}

const withoutKeyboard: Pick<CodeViewerProps, 'registerEditor' | 'useFindShortcut' | 'useColorScheme' | 'useMaxDiffHighlightLength'> = {
  registerEditor: () => () => {},
  useFindShortcut: select => select(undefined),
  useColorScheme: select => select('light'),
  useMaxDiffHighlightLength: select => select(30_000),
}

function props(code: string, overrides: Partial<CodeViewerProps> = {}): CodeViewerProps {
  return {
    code,
    path: 'source.ts',
    onLoadFailure: vi.fn(),
    t: translate(en),
    ...withoutKeyboard,
    ...overrides,
  }
}

function editor(root: HTMLElement): EditorView {
  const dom = root.querySelector<HTMLElement>('.cm-editor')
  const view = dom === null ? null : EditorView.findFromDOM(dom)
  if (view === null) throw new Error('missing source editor')
  return view
}

async function renderCode(input: CodeViewerProps) {
  const view = render(<CodeViewer {...input} />)
  await waitFor(() => { expect(view.container.querySelector('.cm-editor')).not.toBeNull() })
  return view
}

function search(view: ReturnType<typeof render>, query: string): HTMLElement {
  fireEvent.click(view.getByRole('button', { name: 'Find in file' }))
  const input = view.getByRole('textbox', { name: 'Find' })
  fireEvent.input(input, { target: { value: query } })
  return input
}

describe('CodeViewer', () => {
  it.each([
    ['src/space # question?.TS', 'typescript'],
    ['C:/project/module.MJS', 'javascript'],
  ])('renders %s with label %s, line numbers, data-code-viewer, and read-only state', async (path, expected) => {
    const view = await renderCode(props('const answer = 42\n', { path }))
    expect(view.container.querySelector('[data-code-viewer]')).not.toBeNull()
    expect(view.getByText(expected)).toBeTruthy()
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

  it('renders unbundled grammar paths and omitted paths as plain code without reporting a highlight failure', async () => {
    const dockerfile = LanguageDescription.matchFilename(languages, 'Dockerfile')!
    const ocaml = LanguageDescription.matchFilename(languages, 'main.ml')!
    const dockerfileLoad = vi.spyOn(dockerfile, 'load').mockRejectedValue(new Error('ui-code-viewer: this grammar is not bundled'))
    const ocamlLoad = vi.spyOn(ocaml, 'load').mockRejectedValue(new Error('ui-code-viewer: this grammar is not bundled'))
    const view = await renderCode(props('FROM scratch\n', { path: 'Dockerfile', partial: true, wrap: true }))
    expect(view.container.querySelector('[data-code-viewer]')).not.toBeNull()
    expect(view.getByRole('button', { name: 'Find in file' })).toBeTruthy()
    expect(view.getByRole('button', { name: 'Copy' })).toBeTruthy()
    expect(view.getByText('Search includes loaded content only')).toBeTruthy()
    expect(view.queryByRole('status')).toBeNull()
    expect(dockerfileLoad).not.toHaveBeenCalled()
    expect(editor(view.container).state.doc.toString()).toBe('FROM scratch\n')
    expect(editor(view.container).contentDOM.classList.contains('cm-lineWrapping')).toBe(true)
    view.rerender(<CodeViewer {...props('let x = 1\n', { path: 'src/main.ml' })} />)
    expect(ocamlLoad).not.toHaveBeenCalled()
    expect(view.queryByRole('status')).toBeNull()
    view.rerender(<CodeViewer {...props('plain snippet', { path: undefined })} />)
    expect(view.queryByRole('status')).toBeNull()
    expect(view.getByRole('button', { name: 'Copy' })).toBeTruthy()
  })

  it('keeps query, selection, scrollport and wrap state through append and EOF, then searches replacement contents', async () => {
    const scrollportRef = vi.fn()
    const initial = props('alpha\n/* comment', { scrollportRef })
    const view = await renderCode(initial)
    const cm = editor(view.container)
    const input = search(view, 'alpha')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    cm.scrollDOM.scrollTop = 50
    const appended = props('alpha\n/* comment\nstill comment */\nalpha', { scrollportRef, wrap: true })
    view.rerender(<CodeViewer {...appended} />)
    expect(editor(view.container)).toBe(cm)
    expect(cm.contentDOM.classList.contains('cm-lineWrapping')).toBe(true)
    expect(cm.scrollDOM.scrollTop).toBe(50)
    expect(cm.state.selection.main.from).toBe(0)
    expect(view.getByRole('textbox', { name: 'Find' })).toBe(input)
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(cm.state.doc.length - 5)
    view.rerender(<CodeViewer {...props('replacement alpha', { scrollportRef })} />)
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
    const view = await renderCode(props(source))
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
    const initial = props('alpha', { partial: true })
    const view = await renderCode(initial)
    search(view, 'alpha|beta')
    fireEvent.click(view.getByRole('button', { name: 'Regular expression' }))
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.getByText('Search includes loaded content only')).toBeTruthy()
    view.rerender(<CodeViewer {...initial} t={translate(zh)} />)
    expect(view.getByRole('textbox', { name: '查找' }).getAttribute('placeholder')).toBe('查找')
    expect(view.getByRole('button', { name: '下一处' })).toBeTruthy()
    expect(view.getByRole('button', { name: '正则表达式', pressed: true })).toBeTruthy()
    expect(view.getByText('第 1 项，共 1 项')).toBeTruthy()
    expect(getSearchQuery(editor(view.container).state).search).toBe('alpha|beta')
    fireEvent.click(view.getByRole('button', { name: '关闭查找' }))
    expect(view.queryByRole('textbox', { name: '查找' })).toBeNull()
  })

  it.each(['script.zsh', 'SCRIPT.ZSH'])('highlights %s as Shell while keeping the filename language label', async (path) => {
    const view = await renderCode(props('# shell comment\necho "$HOME"', { path }))
    expect(view.getByText('shellscript')).toBeTruthy()
    const commentSel = `.${highlightingFor(editor(view.container).state, [tags.comment])!.trim().split(/\s+/u).join('.')}`
    await waitFor(() => { expect(view.container.querySelector(commentSel)?.textContent).toBe('# shell comment') })
  })

  it.each(['change.diff', 'change.PATCH'])('distinguishes file headers and change markers across pages in %s', async (path) => {
    const prefix = ['diff --git a/a.ts b/a.ts', 'index 123..456', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', ' body'].join('\n')
    const source = [prefix, '--- removed', '\\ No newline at end of file', '+++ added', '--- a/b.ts', '+++ b/b.ts',
      '@@ -1 +1 @@', '-const n = 1', '+const n = 2', '@@ -0,0 +1 @@', '+', '--- /dev/null', '+++ b/c.ts'].join('\n')
    const scrollportRef = vi.fn()
    const initial = props(prefix, { path, scrollportRef, partial: true })
    const view = await renderCode(initial)
    const cm = editor(view.container)
    const rows = () => [...view.container.querySelectorAll<HTMLElement>('.cm-line')]
    const kinds = () => rows().map(row => row.dataset.diffLine)
    expect(kinds()).toEqual(['meta', 'meta', 'meta', 'meta', 'hunk', undefined])
    search(view, 'added')
    view.rerender(<CodeViewer {...initial} code={source} partial={false} />)
    expect(editor(view.container)).toBe(cm)
    expect(kinds().slice(6)).toEqual(['del', 'meta', 'add', 'meta', 'meta', 'hunk', 'del', 'add', 'hunk', 'add', 'meta', 'meta'])
    expect([...view.container.querySelectorAll('[data-diff-marker]')].map(node => node.textContent)).toEqual([' ', '-', '+', '-', '+', '+'])
    expect(rows().map(row => row.textContent).join('\n')).toBe(source)
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(source.indexOf('added'))
    view.rerender(<CodeViewer {...initial} code={'plain\n-old\n+new'} partial={false} />)
    expect(kinds()).toEqual([undefined, 'del', 'add'])
    expect(cm.state.doc.toString()).toBe('plain\n-old\n+new')
  })

  it('reclassifies an incomplete patch line and accepts empty context without changing the source', async () => {
    const scrollportRef = vi.fn()
    const initial = props('---', { path: 'fix.patch', scrollportRef })
    const view = await renderCode(initial)
    expect(view.container.querySelector('[data-diff-line="del"]')?.textContent).toBe('---')
    const source = '--- a/t\n+++ b/t\n@@ -1 +1 @@\n\n--- a/u\n@@ malformed\n+++ b/u'
    view.rerender(<CodeViewer {...initial} code={source} />)
    expect([...view.container.querySelectorAll('[data-diff-line="meta"]')].map(node => node.textContent))
      .toEqual(['--- a/t', '+++ b/t', '--- a/u', '+++ b/u'])
    expect(editor(view.container).state.doc.toString()).toBe(source)
  })

  it('retains multiline grammar state as pages arrive and never executes source markup', async () => {
    const scrollportRef = vi.fn()
    const view = await renderCode(props('/* open comment', { scrollportRef }))
    const commentSel = `.${highlightingFor(editor(view.container).state, [tags.comment])!.trim().split(/\s+/u).join('.')}`
    await waitFor(() => { expect(view.container.querySelector(commentSel)).not.toBeNull() })
    view.rerender(<CodeViewer {...props('/* open comment\ncontinued */\nconst text = "<h1>source</h1>"', { scrollportRef })} />)
    await waitFor(() => { expect([...view.container.querySelectorAll(commentSel)].map(node => node.textContent)).toContain('continued */') })
    expect(view.container.querySelector('h1')).toBeNull()
  })

  it('keeps the selected match, query text, and source intact for missing or invalid queries', async () => {
    const view = await renderCode(props('alpha beta alpha'))
    const cm = editor(view.container)
    fireEvent.keyDown(cm.contentDOM, { key: 'x', keyCode: 88 })
    const input = search(view, 'alpha') as HTMLInputElement
    expect(view.queryByRole('button', { name: 'Select all matches' })).toBeNull()
    const next = view.getByRole('button', { name: 'Next' }) as HTMLButtonElement
    const previous = view.getByRole('button', { name: 'Previous' }) as HTMLButtonElement
    expect(next.disabled).toBe(false)
    expect(previous.disabled).toBe(false)
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 5 })
    fireEvent.input(input, { target: { value: 'absent' } })
    expect(next.disabled).toBe(true)
    expect(previous.disabled).toBe(true)
    fireEvent.click(next)
    fireEvent.click(previous)
    expect(view.container.querySelector('.cm-searchMatch')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Regular expression' }))
    fireEvent.input(input, { target: { value: '[' } })
    expect(next.disabled).toBe(true)
    expect(previous.disabled).toBe(true)
    // Simulate a real browser pointer press leaving the input before triggering navigation.
    input.blur()
    fireEvent.click(next)
    fireEvent.click(previous)
    expect(input.value).toBe('[')
    expect(view.getByText('No results')).toBeTruthy()
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 5 })
    expect(cm.state.doc.toString()).toBe('alpha beta alpha')
  })

  it('toggles the find bar from the toolbar button, counts matches, names the current one, and narrows the count with each pressed option', async () => {
    const view = await renderCode(props('Alpha alpha alphabet'))
    const cm = editor(view.container)
    const toggle = view.getByRole('button', { name: 'Find in file' })
    expect(toggle.hasAttribute('data-active')).toBe(false)
    fireEvent.click(toggle)
    expect(toggle.hasAttribute('data-active')).toBe(true)
    expect(view.getByText('No results')).toBeTruthy()
    fireEvent.click(toggle)
    expect(toggle.hasAttribute('data-active')).toBe(false)
    expect(view.queryByRole('textbox', { name: 'Find' })).toBeNull()
    const input = search(view, 'alpha')
    expect(toggle.hasAttribute('data-active')).toBe(true)
    expect(view.getByText('? of 3')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.getByText('1 of 3')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Previous' }))
    expect(view.getByText('3 of 3')).toBeTruthy()
    const matchCase = view.getByRole('button', { name: 'Match case', pressed: false })
    fireEvent.click(matchCase)
    expect(matchCase.getAttribute('aria-pressed')).toBe('true')
    expect(view.getByText('2 of 2')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Whole word', pressed: false }))
    expect(view.getByText('? of 1')).toBeTruthy()
    expect(getSearchQuery(cm.state)).toMatchObject({ search: 'alpha', caseSensitive: true, wholeWord: true, regexp: false })
    fireEvent.click(matchCase)
    fireEvent.click(view.getByRole('button', { name: 'Whole word', pressed: true }))
    expect(view.getByText('3 of 3')).toBeTruthy()
    fireEvent.input(input, { target: { value: 'absent' } })
    expect(view.getByText('No results')).toBeTruthy()
  })

  it('follows a query set outside the panel and recounts when loaded text or the selection changes', async () => {
    const scrollportRef = vi.fn()
    const view = await renderCode(props('alpha', { scrollportRef }))
    const cm = editor(view.container)
    const input = search(view, 'alpha') as HTMLInputElement
    expect(view.getByText('? of 1')).toBeTruthy()
    view.rerender(<CodeViewer {...props('alpha\nbeta alpha', { scrollportRef })} />)
    expect(view.getByText('? of 2')).toBeTruthy()
    cm.dispatch({ selection: { anchor: 11, head: 16 } })
    expect(view.getByText('2 of 2')).toBeTruthy()
    cm.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'b.ta', regexp: true })) })
    expect(input.value).toBe('b.ta')
    expect(view.getByRole('button', { name: 'Regular expression', pressed: true })).toBeTruthy()
    expect(view.getByText('? of 1')).toBeTruthy()
    // Repeating the same query starts no transaction, and a transaction that changes none of the three counts nothing.
    const counted = vi.spyOn(SearchQuery.prototype, 'getCursor')
    const { state } = cm
    fireEvent.input(input, { target: { value: 'b.ta' } })
    expect(cm.state).toBe(state)
    cm.dispatch({ effects: EditorView.scrollIntoView(0) })
    expect(counted).not.toHaveBeenCalled()
  })

  it('keeps navigating in both directions when the match count exceeds the display limit', async () => {
    const view = await renderCode(props('x '.repeat(1002)))
    const cm = editor(view.container)
    search(view, 'x*')
    fireEvent.click(view.getByRole('button', { name: 'Regular expression' }))
    const next = view.getByRole('button', { name: 'Next' })
    const previous = view.getByRole('button', { name: 'Previous' })
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 1 })
    expect(view.getByText('1 of 1000+')).toBeTruthy()
    expect(view.container.querySelector('[aria-live]')?.textContent).toContain('Current match.')
    expect(view.container.querySelector('[aria-live]')?.textContent).toContain('On line 1.')
    fireEvent.click(previous)
    expect(cm.state.selection.main).toMatchObject({ from: 2002, to: 2003 })
    expect(view.getByText('? of 1000+')).toBeTruthy()
    fireEvent.click(previous)
    expect(cm.state.selection.main).toMatchObject({ from: 2000, to: 2001 })
    expect(view.getByText('? of 1000+')).toBeTruthy()
    fireEvent.click(previous)
    expect(cm.state.selection.main).toMatchObject({ from: 1998, to: 1999 })
    expect(view.getByText('1000 of 1000+')).toBeTruthy()
    fireEvent.click(previous)
    expect(cm.state.selection.main).toMatchObject({ from: 1996, to: 1997 })
    expect(view.getByText('999 of 1000+')).toBeTruthy()
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 1998, to: 1999 })
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 2000, to: 2001 })
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 2002, to: 2003 })
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 1 })
    expect(view.getByText('1 of 1000+')).toBeTruthy()
  })

  it('bounds cursor advances and announces line numbers when stepping back and forth near the end of a large file', async () => {
    const prefix = 'x x\n'.repeat(5000)
    const gap = '// padding\n'.repeat(160)
    const doc = `${prefix}${gap}x\n`
    const view = await renderCode(props(doc))
    const cm = editor(view.container)
    search(view, 'x')
    const next = view.getByRole('button', { name: 'Next' })
    const previous = view.getByRole('button', { name: 'Previous' })
    cm.dispatch({ selection: { anchor: prefix.length - 4 } })

    let advances = 0
    const activeQuery = getSearchQuery(cm.state)
    const realGetCursor = activeQuery.getCursor.bind(activeQuery)
    vi.spyOn(activeQuery, 'getCursor').mockImplementation((...args) => {
      const cursor = realGetCursor(...args)
      const realNext = cursor.next.bind(cursor)
      cursor.next = () => {
        advances++
        return realNext()
      }
      return cursor
    })

    // Step forward into the final match after the 1.7 KB match-free gap, then reverse twice and step forward again.
    fireEvent.click(next)
    fireEvent.click(next)
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: doc.length - 2, to: doc.length - 1 })
    expect(view.container.querySelector('[aria-live]')?.textContent).toBe('Current match. x On line 5161.')
    fireEvent.click(previous)
    expect(cm.state.selection.main).toMatchObject({ from: prefix.length - 2, to: prefix.length - 1 })
    fireEvent.click(previous)
    expect(cm.state.selection.main).toMatchObject({ from: prefix.length - 4, to: prefix.length - 3 })
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: prefix.length - 2, to: prefix.length - 1 })
    // Rescanning 10,001 matches from offset 0 on every step would exceed 50,000 cursor advances.
    expect(advances).toBeLessThan(2000)
  })

  it('preserves canonical match boundaries beyond 1,000 matches for multiline, line-end regex, overlapping runs, and single-line files', async () => {
    // 1. Multiline literal & multiline regex (`x\nx` over 6,502 lines = 3,251 matches, crossing multiple 1,000-match checkpoints).
    const multilineDoc = `${'x\n'.repeat(6501)}x`
    const multiView = await renderCode(props(multilineDoc))
    const multiCm = editor(multiView.container)
    const multiInput = search(multiView, 'x\\nx')
    const multiNext = multiView.getByRole('button', { name: 'Next' })
    const multiPrev = multiView.getByRole('button', { name: 'Previous' })
    // Uncached Next far near EOF advances across multiple 1,000-match windows (3999 -> 7999 -> 11999) via `pos = win.to`.
    multiCm.dispatch({ selection: { anchor: 12500 } })
    fireEvent.click(multiNext)
    expect(multiCm.state.selection.main).toMatchObject({ from: 12500, to: 12503 })
    fireEvent.click(multiView.getByRole('button', { name: 'Match case' }))
    fireEvent.click(multiView.getByRole('button', { name: 'Match case' }))
    // Load the first post-buffer window (3999..7999, eof: false), then wrap Previous from BOF (limit 13003 > cached.to 7999).
    multiCm.dispatch({ selection: { anchor: 4005 } })
    fireEvent.click(multiNext)
    expect(multiCm.state.selection.main).toMatchObject({ from: 4008, to: 4011 })
    multiCm.dispatch({ selection: { anchor: 0 } })
    fireEvent.click(multiPrev)
    expect(multiCm.state.selection.main).toMatchObject({ from: 13000, to: 13003 })
    // Re-visiting 4005 skips higher checkpoints (7999, 11999 >= 4006) and re-encounters already-recorded checkpoint 7999.
    multiCm.dispatch({ selection: { anchor: 4005 } })
    fireEvent.click(multiNext)
    expect(multiCm.state.selection.main).toMatchObject({ from: 4008, to: 4011 })
    multiCm.dispatch({ selection: { anchor: 12500 } })
    fireEvent.click(multiNext)
    expect(multiCm.state.selection.main).toMatchObject({ from: 12500, to: 12503 })
    multiCm.dispatch({ selection: { anchor: 13000 } })
    fireEvent.click(multiPrev)
    expect(multiCm.state.selection.main).toMatchObject({ from: 12996, to: 12999 })
    fireEvent.click(multiNext)
    expect(multiCm.state.selection.main).toMatchObject({ from: 13000, to: 13003 })
    fireEvent.click(multiNext)
    expect(multiCm.state.selection.main).toMatchObject({ from: 0, to: 3 })
    // Multiline regex mode also resumes from canonical checkpoints.
    fireEvent.click(multiView.getByRole('button', { name: 'Regular expression' }))
    fireEvent.input(multiInput, { target: { value: 'x\\nx' } })
    multiCm.dispatch({ selection: { anchor: 0 } })
    fireEvent.click(multiPrev)
    expect(multiCm.state.selection.main).toMatchObject({ from: 13000, to: 13003 })
    multiView.unmount()

    // 2. End-of-line `$` regex beyond 1,000 matches never treats the selection start as an artificial line end.
    const anchorDoc = `${'z'.repeat(999)}\nx\nxx`
    const anchorView = await renderCode(props(anchorDoc))
    const anchorCm = editor(anchorView.container)
    const anchorInput = search(anchorView, 'z|x$')
    fireEvent.click(anchorView.getByRole('button', { name: 'Regular expression' }))
    const anchorPrev = anchorView.getByRole('button', { name: 'Previous' })
    const anchorNext = anchorView.getByRole('button', { name: 'Next' })
    // Uncached Next on a single-line regex beyond 1,000 matches syncs to line start without end truncation.
    anchorCm.dispatch({ selection: { anchor: 1002 } })
    fireEvent.click(anchorNext)
    expect(anchorCm.state.selection.main).toMatchObject({ from: 1003, to: 1004 })
    // Reset window cache via query toggle, then verify uncached backward step from 1003 falls back to tail (1000..1001).
    fireEvent.input(anchorInput, { target: { value: 'z|x$' } })
    fireEvent.click(anchorView.getByRole('button', { name: 'Match case' }))
    fireEvent.click(anchorView.getByRole('button', { name: 'Match case' }))
    anchorCm.dispatch({ selection: { anchor: 1003 } })
    fireEvent.click(anchorPrev)
    expect(anchorCm.state.selection.main).toMatchObject({ from: 1000, to: 1001 })
    anchorCm.dispatch({ selection: { anchor: 1002 } })
    fireEvent.click(anchorNext)
    expect(anchorCm.state.selection.main).toMatchObject({ from: 1003, to: 1004 })
    // Cached backward step from 1003 also falls back to tail (1000..1001).
    fireEvent.click(anchorPrev)
    expect(anchorCm.state.selection.main).toMatchObject({ from: 1000, to: 1001 })
    anchorView.unmount()

    // 3. Non-overlapping `aa` grouping inside `aaaa` beyond 1,000 matches (near and far past checkpoint, plus trailing non-match text).
    for (const lines of [1000, 1500] as const) {
      const prefix = 'aa\n'.repeat(lines)
      const parityDoc = `${prefix}aaaa\n// trailing text without matches`
      const parityView = await renderCode(props(parityDoc))
      const parityCm = editor(parityView.container)
      search(parityView, 'aa')
      // Uncached Next from trailing non-match text wraps to 0..2 after probing past EOF.
      parityCm.dispatch({ selection: { anchor: parityDoc.length - 2 } })
      fireEvent.click(parityView.getByRole('button', { name: 'Next' }))
      expect(parityCm.state.selection.main).toMatchObject({ from: 0, to: 2 })
      parityCm.dispatch({ selection: { anchor: prefix.length + 1 } })
      fireEvent.click(parityView.getByRole('button', { name: 'Next' }))
      expect(parityCm.state.selection.main).toMatchObject({ from: prefix.length + 2, to: prefix.length + 4 })
      fireEvent.click(parityView.getByRole('button', { name: 'Next' }))
      expect(parityCm.state.selection.main).toMatchObject({ from: 0, to: 2 })
      fireEvent.click(parityView.getByRole('button', { name: 'Previous' }))
      expect(parityCm.state.selection.main).toMatchObject({ from: prefix.length + 2, to: prefix.length + 4 })
      parityView.unmount()
    }

    // 4. Uncached backward step across a > 1 KB match-free gap expands doubling chunks, and cached window boundary steps back cleanly.
    const gapPrefix = 'x x\n'.repeat(1200)
    const gapDoc = `${gapPrefix}${'// padding\n'.repeat(160)}x\n`
    const gapView = await renderCode(props(gapDoc))
    const gapCm = editor(gapView.container)
    search(gapView, 'x')
    gapCm.dispatch({ selection: { anchor: gapDoc.length - 2 } })
    const gapPrev = gapView.getByRole('button', { name: 'Previous' })
    fireEvent.click(gapPrev)
    expect(gapCm.state.selection.main).toMatchObject({ from: gapPrefix.length - 2, to: gapPrefix.length - 1 })
    gapView.unmount()

    // 5. Single-line 600,000-char file (`long-line`): backward & forward steps near EOF stay O(1), including stepping past cached.from.
    const singleLine = 'x '.repeat(300_000)
    const singleView = await renderCode(props(singleLine))
    const singleCm = editor(singleView.container)
    search(singleView, 'x')
    singleCm.dispatch({ selection: { anchor: singleLine.length - 20 } })
    let singleAdvances = 0
    const singleQuery = getSearchQuery(singleCm.state)
    const realSingleCursor = singleQuery.getCursor.bind(singleQuery)
    vi.spyOn(singleQuery, 'getCursor').mockImplementation((...args) => {
      const cursor = realSingleCursor(...args)
      const realNext = cursor.next.bind(cursor)
      cursor.next = () => {
        singleAdvances++
        return realNext()
      }
      return cursor
    })
    const singlePrev = singleView.getByRole('button', { name: 'Previous' })
    const singleNext = singleView.getByRole('button', { name: 'Next' })
    fireEvent.click(singlePrev)
    expect(singleCm.state.selection.main).toMatchObject({ from: singleLine.length - 22, to: singleLine.length - 21 })
    fireEvent.click(singlePrev)
    expect(singleCm.state.selection.main).toMatchObject({ from: singleLine.length - 24, to: singleLine.length - 23 })
    fireEvent.click(singleNext)
    expect(singleCm.state.selection.main).toMatchObject({ from: singleLine.length - 22, to: singleLine.length - 21 })
    expect(singleAdvances).toBeLessThan(1000)
    // Jump right to the left edge of the cached window (`singleLine.length - 20 - 1024`) and step backward past `cached.from > tail.to`.
    singleCm.dispatch({ selection: { anchor: singleLine.length - 20 - 1024 } })
    fireEvent.click(singlePrev)
    expect(singleCm.state.selection.main).toMatchObject({ from: singleLine.length - 20 - 1026, to: singleLine.length - 20 - 1025 })
  })

  it('counts and navigates only non-overlapping matches in both directions', async () => {
    const view = await renderCode(props('banana banana'))
    const cm = editor(view.container)
    search(view, 'ana')
    expect(view.getByText('? of 2')).toBeTruthy()
    const next = view.getByRole('button', { name: 'Next' })
    const previous = view.getByRole('button', { name: 'Previous' })
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 1, to: 4 })
    expect(view.getByText('1 of 2')).toBeTruthy()
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 8, to: 11 })
    expect(view.getByText('2 of 2')).toBeTruthy()
    fireEvent.click(next)
    expect(cm.state.selection.main).toMatchObject({ from: 1, to: 4 })
    expect(view.getByText('1 of 2')).toBeTruthy()
    fireEvent.click(previous)
    expect(cm.state.selection.main).toMatchObject({ from: 8, to: 11 })
    expect(view.getByText('2 of 2')).toBeTruthy()
    fireEvent.click(previous)
    expect(cm.state.selection.main).toMatchObject({ from: 1, to: 4 })
    expect(view.getByText('1 of 2')).toBeTruthy()
  })

  it('skips zero-length regex matches in both count and Next/Previous navigation', async () => {
    for (const [text, pattern, anchor] of [['a\nb\nc', '^', 2], ['abc', '(?:)', 1]] as const) {
      const view = await renderCode(props(text))
      const cm = editor(view.container)
      cm.dispatch({ selection: { anchor } })
      search(view, pattern)
      fireEvent.click(view.getByRole('button', { name: 'Regular expression' }))
      expect(view.getByText('No results')).toBeTruthy()
      expect((view.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)
      expect((view.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true)
      expect(cm.state.selection.main).toMatchObject({ from: anchor, to: anchor })
      view.unmount()
    }
    const view = await renderCode(props('baab'))
    const cm = editor(view.container)
    search(view, 'a*')
    fireEvent.click(view.getByRole('button', { name: 'Regular expression' }))
    expect(view.getByText('? of 1')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main).toMatchObject({ from: 1, to: 3 })
    expect(view.getByText('1 of 1')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main).toMatchObject({ from: 1, to: 3 })
    expect(view.getByText('1 of 1')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Previous' }))
    expect(cm.state.selection.main).toMatchObject({ from: 1, to: 3 })
    expect(view.getByText('1 of 1')).toBeTruthy()
  })

  it('scans the document for matches when the query or the loaded text changes, not when only the selection moves', async () => {
    const scrollportRef = vi.fn()
    const view = await renderCode(props('alpha beta alpha', { scrollportRef }))
    const cm = editor(view.container)
    const scans = vi.spyOn(SearchQuery.prototype, 'getCursor')
    const input = search(view, 'alpha')
    expect(view.getByText('? of 2')).toBeTruthy()
    expect(scans).toHaveBeenCalledTimes(1)
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.getByText('1 of 2')).toBeTruthy()
    cm.dispatch({ selection: { anchor: 11, head: 16 } })
    expect(view.getByText('2 of 2')).toBeTruthy()
    expect(scans).toHaveBeenCalledTimes(1)
    view.rerender(<CodeViewer {...props('alpha beta alpha\nalpha', { scrollportRef })} />)
    expect(view.getByText('2 of 3')).toBeTruthy()
    expect(scans).toHaveBeenCalledTimes(2)
    fireEvent.input(input, { target: { value: 'beta' } })
    expect(view.getByText('? of 1')).toBeTruthy()
    expect(scans).toHaveBeenCalledTimes(3)
  })

  it('recounts a whole-word query when the selection enters an embedded language with other word characters', async () => {
    // HTML counts "-" as a word character and JavaScript does not: "foo" in "foo-bar" is a whole word only in the script.
    const text = '<script>const foo = "foo-bar";</script><div>foo-bar</div>'
    await LanguageDescription.matchLanguageName(languages, 'html')!.load()
    const view = await renderCode(props(text, { path: 'page.html' }))
    const cm = editor(view.container)
    await waitFor(() => { expect(cm.state.languageDataAt('wordChars', text.indexOf('foo'))).toEqual(['$']) })
    cm.dispatch({ selection: { anchor: text.lastIndexOf('bar') } })
    search(view, 'foo')
    fireEvent.click(view.getByRole('button', { name: 'Whole word', pressed: false }))
    expect(view.getByText('? of 1')).toBeTruthy()
    const scans = vi.spyOn(SearchQuery.prototype, 'getCursor')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.getByText('1 of 3')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main).toMatchObject({ from: 21, to: 24 })
    expect(view.getByText('2 of 3')).toBeTruthy()
    expect(scans).toHaveBeenCalledTimes(1)
    // The find command chose this match by the script's word characters; by the markup's it is not a match.
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main).toMatchObject({ from: 44, to: 47 })
    expect(view.getByText('? of 1')).toBeTruthy()
    expect(scans).toHaveBeenCalledTimes(2)
  })

  it.each(['source.unknown', 'table.csv', 'CMakeLists.txt'])('keeps %s searchable with filename-only or absent grammar metadata', async (path) => {
    const bound = vi.fn<NonNullable<CodeViewerProps['scrollportRef']>>()
    const view = await renderCode(props('alpha', { path, scrollportRef: bound }))
    const { revealLine } = bound.mock.calls.at(-1)![1]!
    act(() => { revealLine(0); revealLine(2); revealLine(1) })
    const mark = view.container.querySelector('[data-code-viewer-mark]')!
    expect(mark.textContent).toBe('alpha')
    search(view, 'alpha')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(editor(view.container).state.selection.main.to).toBe(5)
  })

  it('clears copy feedback and ignores a clipboard completion after unmount', async () => {
    const pending = Promise.withResolvers<undefined>()
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockReturnValueOnce(pending.promise)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const view = await renderCode(props('alpha'))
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

  it('ignores a grammar that finishes successfully after the viewer unmounts', async () => {
    const language = LanguageDescription.matchLanguageName(languages, 'typescript')!
    const support = await language.load()
    const pending = Promise.withResolvers<typeof support>()
    vi.spyOn(language, 'load').mockReturnValueOnce(pending.promise)
    const view = await renderCode(props('alpha'))
    view.unmount()
    await act(async () => { pending.resolve(support); await pending.promise })
    expect(document.querySelector('.cm-editor')).toBeNull()
  })

  it('keeps source and search usable when a grammar fails, clears the notice on path change and retry success, and ignores late failure after unmount', async () => {
    const language = LanguageDescription.matchLanguageName(languages, 'typescript')!
    const support = await language.load()
    const pending = Promise.withResolvers<typeof support>()
    vi.spyOn(language, 'load')
      .mockReturnValueOnce(Promise.reject(new Error('chunk unavailable')))
      .mockResolvedValueOnce(support)
      .mockReturnValueOnce(pending.promise)
    const view = await renderCode(props('const alpha = 1', { path: 'source.ts' }))
    await waitFor(() => { expect(view.getByRole('status').textContent).toBe(en.highlightFailed) })
    search(view, 'alpha')
    expect(editor(view.container).state.doc.toString()).toBe('const alpha = 1')
    view.rerender(<CodeViewer {...props('const alpha = 1', { path: 'script.py' })} />)
    expect(view.queryByRole('status')).toBeNull()
    // Switching back to the previously failed path clears the stale failure and stays clear once loading succeeds.
    view.rerender(<CodeViewer {...props('const alpha = 1', { path: 'source.ts' })} />)
    expect(view.queryByRole('status')).toBeNull()
    const kwSel = `.${highlightingFor(editor(view.container).state, [tags.keyword])!.trim().split(/\s+/u).join('.')}`
    await waitFor(() => { expect(view.container.querySelector(kwSel)?.textContent).toBe('const') })
    expect(view.queryByRole('status')).toBeNull()
    view.unmount()
    const next = await renderCode(props('beta'))
    next.unmount()
    await act(async () => { pending.reject(new Error('unmounted import')); await pending.promise.catch(() => {}) })
    expect(document.querySelector('.cm-editor')).toBeNull()
  })

  it('preserves the highlight failure notice on initial mount when a cached editor rejects grammar loading in a microtask before passive effects flush', async () => {
    // Warm the module-level loadedEditor cache first so the next viewer mounts PreviewEditor synchronously in its ref callback.
    const warm = await renderCode(props('const warm = 1'))
    warm.unmount()
    const language = LanguageDescription.matchLanguageName(languages, 'typescript')!
    vi.spyOn(language, 'load').mockImplementationOnce(() => Promise.reject(new Error('grammar load failed')))
    const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }
    const previousActEnv = actEnv.IS_REACT_ACT_ENVIRONMENT
    actEnv.IS_REACT_ACT_ENVIRONMENT = false
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      root.render(<CodeViewer {...props('const alpha = 1', { path: 'source.ts' })} />)
      await waitFor(() => {
        expect(host.querySelector('[role="status"]')?.textContent).toBe(en.highlightFailed)
      })
    } finally {
      root.unmount()
      host.remove()
      actEnv.IS_REACT_ACT_ENVIRONMENT = previousActEnv
    }
  })

  it('keeps the editor instance, search query, selection, and scroll position when scrollportRef identity changes', async () => {
    const firstRef = vi.fn<NonNullable<CodeViewerProps['scrollportRef']>>()
    const secondRef = vi.fn<NonNullable<CodeViewerProps['scrollportRef']>>()
    const view = await renderCode(props('alpha beta alpha', { scrollportRef: firstRef }))
    const cm = editor(view.container)
    expect(firstRef).toHaveBeenCalledTimes(1)
    const [firstScrollport, firstNavigation] = firstRef.mock.calls[0]!
    expect(firstScrollport).toBe(cm.scrollDOM)
    expect(typeof firstNavigation?.revealLine).toBe('function')
    expect(typeof firstNavigation?.restoreScroll).toBe('function')
    search(view, 'alpha')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    cm.scrollDOM.scrollTop = 42
    // Passing a new inline callback identity must rebind the ref without recreating PreviewEditor.
    view.rerender(<CodeViewer {...props('alpha beta alpha', { scrollportRef: secondRef })} />)
    expect(editor(view.container)).toBe(cm)
    expect(getSearchQuery(cm.state).search).toBe('alpha')
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 5 })
    expect(cm.scrollDOM.scrollTop).toBe(42)
    expect(firstRef).toHaveBeenLastCalledWith(null, undefined)
    expect(secondRef).toHaveBeenCalledTimes(1)
    expect(secondRef).toHaveBeenLastCalledWith(cm.scrollDOM, firstNavigation)
    // Removing scrollportRef detaches the previous callback while keeping the mounted editor intact.
    view.rerender(<CodeViewer {...props('alpha beta alpha', { scrollportRef: undefined })} />)
    expect(editor(view.container)).toBe(cm)
    expect(secondRef).toHaveBeenLastCalledWith(null, undefined)
  })
})
