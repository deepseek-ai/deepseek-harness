// @vitest-environment jsdom
/** Source search and incremental updates use the real CodeMirror state, commands, and view. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { SearchQuery, getSearchQuery, replaceNext, setSearchQuery } from '@codemirror/search'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { absoluteFileAddress, sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { CodeBody } from '../src/client/code/CodeBody.tsx'
import type { CodeBodyProps } from '../src/client/code/CodeBody.tsx'
import { en, zh } from '../src/client/code/locales.ts'
import { installCodeMirrorGeometry } from './codemirror-geometry.ts'
import { codeWithoutKeyboard } from './fixtures.client.ts'

const SESSION = 'code-preview' as SessionId
let restoreGeometry: () => void
beforeEach(() => {
  restoreGeometry = installCodeMirrorGeometry()
  // Browsers focus a text field on select(); jsdom only records the selection.
  vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (this: HTMLInputElement) { this.focus() })
})
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

/** Translate as the locale plugin does: dictionary copy with `{name}` parameters filled in. */
function translate(dictionary: typeof en): CodeBodyProps['t'] {
  return (key, params) => dictionary[key as keyof typeof en].replace(/\{(\w+)\}/g, (_match, name: string) => String(params?.[name]))
}

function props(text: string, overrides: Partial<CodeBodyProps> = {}): CodeBodyProps {
  return {
    resourceAddress: sessionFileAddress(SESSION, 'source.ts'), sessionId: SESSION,
    content: { kind: 'text', text, pages: [{ offset: 1, text, lines: text.split('\n').length }], eof: true },
    wrap: false, scrollportRef: vi.fn(), t: translate(en),
    ...codeWithoutKeyboard,
    ...overrides,
  } as CodeBodyProps
}

function editor(root: HTMLElement): EditorView {
  const dom = root.querySelector<HTMLElement>('.cm-editor')
  const view = dom === null ? null : EditorView.findFromDOM(dom)
  if (view === null) throw new Error('missing source editor')
  return view
}

async function renderCode(input: CodeBodyProps) {
  const view = render(<CodeBody {...input} />)
  await waitFor(() => { expect(view.container.querySelector('.cm-editor')).not.toBeNull() })
  return view
}

function search(view: ReturnType<typeof render>, query: string): HTMLElement {
  fireEvent.click(view.getByRole('button', { name: 'Find in file' }))
  const input = view.getByRole('textbox', { name: 'Find' })
  fireEvent.input(input, { target: { value: query } })
  return input
}

describe('CodeBody', () => {
  it('rejects malformed file addresses and ignores non-text content', async () => {
    expect(() => CodeBody(props('plain', { resourceAddress: 'not-a-file-address' }))).toThrow('not a file address')
    const view = await renderCode(props('plain'))
    view.rerender(<CodeBody {...props('', { content: { kind: 'bytes', data: new Uint8Array() } })} />)
    expect(view.container.textContent).toBe('')
  })

  it.each([
    [sessionFileAddress(SESSION, 'src/space # question?.TS'), 'typescript'],
    [absoluteFileAddress('C:/project/module.MJS'), 'javascript'],
  ])('decodes %s, displays line numbers, and remains read-only', async (resourceAddress, language) => {
    const view = await renderCode(props('const answer = 42\n', { resourceAddress }))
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

  it('keeps query, selection, scrollport and wrap state through append and EOF, then searches replacement contents', async () => {
    const initial = props('alpha\n/* comment', { scrollportRef: vi.fn() })
    const view = await renderCode(initial)
    const cm = editor(view.container)
    const input = search(view, 'alpha')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    cm.scrollDOM.scrollTop = 50
    const appended = props('alpha\n/* comment\nstill comment */\nalpha', { scrollportRef: initial.scrollportRef, wrap: true })
    view.rerender(<CodeBody {...appended} />)
    expect(editor(view.container)).toBe(cm)
    expect(cm.contentDOM.classList.contains('cm-lineWrapping')).toBe(true)
    expect(cm.scrollDOM.scrollTop).toBe(50)
    expect(cm.state.selection.main.from).toBe(0)
    expect(view.getByRole('textbox', { name: 'Find' })).toBe(input)
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(cm.state.doc.length - 5)
    view.rerender(<CodeBody {...props('replacement alpha', { scrollportRef: initial.scrollportRef })} />)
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
    const initial = props('alpha', { content: { kind: 'text', text: 'alpha', pages: [], eof: false } })
    const view = await renderCode(initial)
    search(view, 'alpha|beta')
    fireEvent.click(view.getByRole('button', { name: 'Regular expression' }))
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.getByText('Search includes loaded content only')).toBeTruthy()
    view.rerender(<CodeBody {...initial} t={translate(zh)} />)
    expect(view.getByRole('textbox', { name: '查找' }).getAttribute('placeholder')).toBe('查找')
    expect(view.getByRole('button', { name: '下一处' })).toBeTruthy()
    expect(view.getByRole('button', { name: '正则表达式', pressed: true })).toBeTruthy()
    expect(view.getByText('第 1 项，共 1 项')).toBeTruthy()
    expect(getSearchQuery(editor(view.container).state).search).toBe('alpha|beta')
    fireEvent.click(view.getByRole('button', { name: '关闭查找' }))
    expect(view.queryByRole('textbox', { name: '查找' })).toBeNull()
  })

  it.each(['script.zsh', 'SCRIPT.ZSH'])('highlights %s as Shell while keeping the filename language label', async (name) => {
    const view = await renderCode(props('# shell comment\necho "$HOME"', { resourceAddress: sessionFileAddress(SESSION, name) }))
    expect(view.getByText('shellscript')).toBeTruthy()
    await waitFor(() => { expect(view.container.querySelector('.tok-comment')?.textContent).toBe('# shell comment') })
  })

  it.each(['change.diff', 'change.PATCH'])('distinguishes file headers and change markers across pages in %s', async (name) => {
    const prefix = ['diff --git a/a.ts b/a.ts', 'index 123..456', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', ' body'].join('\n')
    const source = [prefix, '--- removed', '\\ No newline at end of file', '+++ added', '--- a/b.ts', '+++ b/b.ts',
      '@@ -1 +1 @@', '-const n = 1', '+const n = 2', '@@ -0,0 +1 @@', '+', '--- /dev/null', '+++ b/c.ts'].join('\n')
    const initial = props(prefix, {
      resourceAddress: sessionFileAddress(SESSION, name), scrollportRef: vi.fn(),
      content: { kind: 'text', text: prefix, pages: [], eof: false },
    })
    const view = await renderCode(initial)
    const cm = editor(view.container)
    const rows = () => [...view.container.querySelectorAll<HTMLElement>('.cm-line')]
    const kinds = () => rows().map(row => row.dataset.diffLine)
    expect(kinds()).toEqual(['meta', 'meta', 'meta', 'meta', 'hunk', undefined])
    search(view, 'added')
    view.rerender(<CodeBody {...initial} content={props(source).content} />)
    expect(editor(view.container)).toBe(cm)
    expect(kinds().slice(6)).toEqual(['del', 'meta', 'add', 'meta', 'meta', 'hunk', 'del', 'add', 'hunk', 'add', 'meta', 'meta'])
    expect([...view.container.querySelectorAll('[data-diff-marker]')].map(node => node.textContent)).toEqual([' ', '-', '+', '-', '+', '+'])
    expect(rows().map(row => row.textContent).join('\n')).toBe(source)
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.from).toBe(source.indexOf('added'))
    view.rerender(<CodeBody {...initial} content={props('plain\n-old\n+new').content} />)
    expect(kinds()).toEqual([undefined, 'del', 'add'])
    expect(cm.state.doc.toString()).toBe('plain\n-old\n+new')
  })

  it('reclassifies an incomplete patch line and accepts empty context without changing the source', async () => {
    const initial = props('---', { resourceAddress: sessionFileAddress(SESSION, 'fix.patch'), scrollportRef: vi.fn() })
    const view = await renderCode(initial)
    expect(view.container.querySelector('[data-diff-line="del"]')?.textContent).toBe('---')
    const source = '--- a/t\n+++ b/t\n@@ -1 +1 @@\n\n--- a/u\n@@ malformed\n+++ b/u'
    view.rerender(<CodeBody {...initial} content={props(source).content} />)
    expect([...view.container.querySelectorAll('[data-diff-line="meta"]')].map(node => node.textContent))
      .toEqual(['--- a/t', '+++ b/t', '--- a/u', '+++ b/u'])
    expect(editor(view.container).state.doc.toString()).toBe(source)
  })

  it('retains multiline grammar state as pages arrive and never executes source markup', async () => {
    const initial = props('/* open comment', { scrollportRef: vi.fn() })
    const view = await renderCode(initial)
    await waitFor(() => { expect(view.container.querySelector('.tok-comment')).not.toBeNull() })
    view.rerender(<CodeBody {...props('/* open comment\ncontinued */\nconst text = "<h1>source</h1>"', { scrollportRef: initial.scrollportRef })} />)
    await waitFor(() => { expect([...view.container.querySelectorAll('.tok-comment')].map(node => node.textContent)).toContain('continued */') })
    expect(view.container.querySelector('h1')).toBeNull()
  })

  it('keeps the selected match and source intact for missing or invalid queries', async () => {
    const view = await renderCode(props('alpha beta alpha'))
    const cm = editor(view.container)
    fireEvent.keyDown(cm.contentDOM, { key: 'x', keyCode: 88 })
    const input = search(view, 'alpha')
    expect(view.queryByRole('button', { name: 'Select all matches' })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 5 })
    fireEvent.input(input, { target: { value: 'absent' } })
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.container.querySelector('.cm-searchMatch')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Regular expression' }))
    fireEvent.input(input, { target: { value: '[' } })
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(view.getByText('No results')).toBeTruthy()
    expect(cm.state.selection.main).toMatchObject({ from: 0, to: 5 })
    expect(cm.state.doc.toString()).toBe('alpha beta alpha')
  })

  it('counts matches, names the current one, and narrows the count with each pressed option', async () => {
    const view = await renderCode(props('Alpha alpha alphabet'))
    const cm = editor(view.container)
    fireEvent.click(view.getByRole('button', { name: 'Find in file' }))
    expect(view.getByText('No results')).toBeTruthy()
    const input = search(view, 'alpha')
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
    const initial = props('alpha', { scrollportRef: vi.fn() })
    const view = await renderCode(initial)
    const cm = editor(view.container)
    const input = search(view, 'alpha') as HTMLInputElement
    expect(view.getByText('? of 1')).toBeTruthy()
    view.rerender(<CodeBody {...props('alpha\nbeta alpha', { scrollportRef: initial.scrollportRef })} />)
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

  it('keeps navigating when the match count exceeds the display limit', async () => {
    const view = await renderCode(props('x '.repeat(1001)))
    const cm = editor(view.container)
    search(view, 'x')
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main.to).toBe(1)
    expect(view.getByText('1 of 1000+')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Previous' }))
    expect(cm.state.selection.main).toMatchObject({ from: 2000, to: 2001 })
    expect(view.getByText('? of 1000+')).toBeTruthy()
  })

  it('numbers each overlapping match of a string query that Previous and Next select', async () => {
    const view = await renderCode(props('banana'))
    const cm = editor(view.container)
    search(view, 'ana')
    expect(view.getByText('? of 2')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main).toMatchObject({ from: 1, to: 4 })
    expect(view.getByText('1 of 2')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Previous' }))
    expect(cm.state.selection.main).toMatchObject({ from: 3, to: 6 })
    expect(view.getByText('2 of 2')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Next' }))
    expect(cm.state.selection.main).toMatchObject({ from: 1, to: 4 })
    expect(view.getByText('1 of 2')).toBeTruthy()
  })

  it.each([
    ['a\nb\nc', '^', { anchor: 2 }, 'No results'],
    ['abc', '(?:)', { anchor: 1 }, 'No results'],
    ['baab', 'a*', { anchor: 1, head: 3 }, '1 of 1'],
  ])('leaves empty matches out of the count for %j and /%s/', async (text, pattern, selection, label) => {
    const view = await renderCode(props(text))
    search(view, pattern)
    fireEvent.click(view.getByRole('button', { name: 'Regular expression' }))
    editor(view.container).dispatch({ selection })
    expect(view.getByText(label)).toBeTruthy()
  })

  it('scans the document for matches when the query or the loaded text changes, not when only the selection moves', async () => {
    const initial = props('alpha beta alpha', { scrollportRef: vi.fn() })
    const view = await renderCode(initial)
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
    view.rerender(<CodeBody {...props('alpha beta alpha\nalpha', { scrollportRef: initial.scrollportRef })} />)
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
    const view = await renderCode(props(text, { resourceAddress: sessionFileAddress(SESSION, 'page.html') }))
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

  it.each(['source.unknown', 'table.csv', 'CMakeLists.txt'])('keeps %s searchable with filename-only or absent grammar metadata', async (name) => {
    const bound = vi.fn<CodeBodyProps['scrollportRef']>()
    const view = await renderCode(props('alpha', { resourceAddress: sessionFileAddress(SESSION, name), scrollportRef: bound }))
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

  it('ignores a grammar that finishes successfully after the source unmounts', async () => {
    const language = LanguageDescription.matchLanguageName(languages, 'typescript')!
    const support = await language.load()
    const pending = Promise.withResolvers<typeof support>()
    vi.spyOn(language, 'load').mockReturnValueOnce(pending.promise)
    const view = await renderCode(props('alpha'))
    view.unmount()
    await act(async () => { pending.resolve(support); await pending.promise })
    expect(document.querySelector('.cm-editor')).toBeNull()
  })

  it('keeps source and search usable when a grammar fails, and ignores late completion after unmount', async () => {
    const language = LanguageDescription.matchLanguageName(languages, 'typescript')!
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof language.load>>>()
    vi.spyOn(language, 'load').mockReturnValueOnce(Promise.reject(new Error('chunk unavailable'))).mockReturnValueOnce(pending.promise)
    const view = await renderCode(props('alpha'))
    await waitFor(() => { expect(view.getByRole('status').textContent).toBe(en.highlightFailed) })
    search(view, 'alpha')
    expect(editor(view.container).state.doc.toString()).toBe('alpha')
    view.unmount()
    const next = await renderCode(props('beta'))
    next.unmount()
    await act(async () => { pending.reject(new Error('unmounted import')); await pending.promise.catch(() => {}) })
    expect(document.querySelector('.cm-editor')).toBeNull()
  })
})
