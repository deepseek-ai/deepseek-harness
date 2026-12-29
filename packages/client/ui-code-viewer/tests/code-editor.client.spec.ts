// @vitest-environment jsdom
/** Read-only selection, forwarded key actions, copied text, language resolution, and scroll restoration use CodeMirror. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { highlightingFor } from '@codemirror/language'
import { getSearchQuery } from '@codemirror/search'
import { type Tag, tags } from '@lezer/highlight'
import { fireEvent, waitFor } from '@testing-library/react'
import { CODE_HIGHLIGHT_EXTENSIONS, languageForPath } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { PreviewEditor } from '../src/client/editor.ts'
import { LAZY_GRAMMARS, grammarForPath, lazyGrammar } from '../src/client/grammar.ts'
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

function tokenSelector(editor: PreviewEditor, tag: Tag): string {
  const cls = highlightingFor(editor.view.state, [tag])
  if (cls === null || cls === '') throw new Error(`missing highlight class for ${tag.toString()}`)
  return `.${cls.trim().split(/\s+/u).join('.')}`
}

function mount(
  text = Array.from({ length: 2000 }, (_, index) => `line ${index} alpha`).join('\n'),
  overrides: { dark?: boolean | undefined; path?: string | undefined; onHighlightFailure?: (() => void) | undefined } = {},
): PreviewEditor {
  const parent = document.createElement('div')
  document.body.append(parent)
  const editor = new PreviewEditor(parent, {
    text, wrap: false, dark: overrides.dark ?? false, phrases: {}, label: 'Code',
    path: 'path' in overrides ? overrides.path : 'source.unknown',
    onHighlightFailure: overrides.onHighlightFailure ?? vi.fn(),
  })
  editors.push(editor)
  return editor
}

describe('PreviewEditor', () => {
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
    const marked = () => [...editor.view.dom.querySelectorAll<HTMLElement>('[data-code-viewer-mark]')].map(line => line.dataset.codeViewerMark)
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

  it('loads a grammar for an upper-case extension and skips absent paths', async () => {
    const get = vi.spyOn(LAZY_GRAMMARS, 'get')
    mount('echo alpha', { path: '' }).destroy()
    expect(get).not.toHaveBeenCalled()
    const editor = mount('# shell comment\necho alpha', { path: 'script.SH' })
    expect(get).toHaveBeenCalledWith('shellscript')
    await waitFor(() => { expect(editor.view.dom.querySelector(tokenSelector(editor, tags.comment))?.textContent).toBe('# shell comment') })
  })

  it('resolves every registered lazy grammar, reuses loaded extension instances, and retries after failure', async () => {
    expect(LAZY_GRAMMARS.size).toBe(48)
    for (const extension of CODE_HIGHLIGHT_EXTENSIONS) {
      const path = `file.${extension}`
      const hint = languageForPath(path)!
      let expectedId = hint
      if (extension === 'tsx') expectedId = 'tsx'
      else if (extension === 'jsx') expectedId = 'jsx'
      expect(grammarForPath(path), extension).toBe(LAZY_GRAMMARS.get(expectedId))
    }
    expect(grammarForPath(undefined)).toBeUndefined()
    expect(grammarForPath('')).toBeUndefined()
    expect(grammarForPath('Dockerfile')).toBeUndefined()
    const loaded = await Promise.all([...LAZY_GRAMMARS.entries()].map(async ([id, load]) => [id, await load()] as const))
    expect(loaded).toHaveLength(LAZY_GRAMMARS.size)
    for (const [id, extension] of loaded) {
      expect(extension, id).toBeDefined()
    }
    // Repeated opens reuse the cached StreamLanguage / Language instance instead of allocating new parser node types.
    expect(await grammarForPath('script.sh')!()).toBe(await grammarForPath('script.zsh')!())
    expect(await grammarForPath('header.h')!()).toBe(await grammarForPath('main.cpp')!())

    // A rejected import clears the cached promise so a subsequent call retries cleanly.
    const sample = loaded[0]![1]
    const factory = vi.fn<() => Promise<typeof sample>>()
      .mockRejectedValueOnce(new Error('transient chunk error'))
      .mockResolvedValueOnce(sample)
    const loader = lazyGrammar(factory)
    await expect(loader()).rejects.toThrow('transient chunk error')
    expect(await loader()).toBe(sample)
    expect(await loader()).toBe(sample)
    expect(factory).toHaveBeenCalledTimes(2)
  })

  it('updates grammars across dynamic path changes and skips unbundled filename grammars without failing', async () => {
    const onFailure = vi.fn()
    const editor = mount('def greet():\n  return 1', { path: 'script.py', onHighlightFailure: onFailure })
    await waitFor(() => { expect(editor.view.dom.querySelector(tokenSelector(editor, tags.keyword))?.textContent).toBe('def') })
    // Switch to diff decorations via path update, then to unbundled paths, then to plain text without a path.
    editor.update({ text: '-old\n+new', wrap: false, phrases: {}, label: 'Code', path: 'change.diff' })
    await waitFor(() => {
      expect([...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')].map(row => row.dataset.diffLine)).toEqual(['del', 'add'])
    })
    editor.update({ text: 'FROM scratch', wrap: false, phrases: {}, label: 'Code', path: 'Dockerfile' })
    const cob = mount('IDENTIFICATION DIVISION.', { path: 'prog.cob', onHighlightFailure: onFailure })
    expect(cob.view.state.doc.toString()).toBe('IDENTIFICATION DIVISION.')
    const plain = mount('plain', { path: undefined, onHighlightFailure: onFailure })
    expect(plain.view.state.doc.toString()).toBe('plain')
    expect(onFailure).not.toHaveBeenCalled()
    const originalGet = LAZY_GRAMMARS.get.bind(LAZY_GRAMMARS)
    const pythonExtension = await originalGet('python')!()
    const pendingPython = Promise.withResolvers<typeof pythonExtension>()
    vi.spyOn(LAZY_GRAMMARS, 'get').mockImplementation((id) => {
      if (id === 'python') return () => pendingPython.promise
      if (id === 'typescript') return () => Promise.reject(new Error('ts grammar failed'))
      return originalGet(id)
    })
    editor.update({ text: 'def greet():\n  pass', wrap: false, phrases: {}, label: 'Code', path: 'next.py' })
    // A newer path update supersedes an in-flight grammar load from the previous generation.
    editor.update({ text: 'const x = 1', wrap: false, phrases: {}, label: 'Code', path: 'mod.ts' })
    await waitFor(() => { expect(onFailure).toHaveBeenCalledTimes(1) })
    pendingPython.resolve(pythonExtension)
    await pendingPython.promise
    // Clear path to render plain unhighlighted text.
    editor.update({ text: 'plain', wrap: false, phrases: {}, label: 'Code', path: undefined })
    expect(editor.view.state.doc.toString()).toBe('plain')
  })

  it('ignores a rejected grammar load from a superseded language generation', async () => {
    const onFailure = vi.fn()
    const originalGet = LAZY_GRAMMARS.get.bind(LAZY_GRAMMARS)
    const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<ReturnType<typeof originalGet>>>>>()
    vi.spyOn(LAZY_GRAMMARS, 'get').mockImplementation(id => (id === 'python' ? () => pending.promise : originalGet(id)))
    const editor = mount('def greet(): pass', { path: 'script.py', onHighlightFailure: onFailure })
    editor.update({ text: 'plain', wrap: false, phrases: {}, label: 'Code', path: '' })
    pending.reject(new Error('stale failure'))
    await pending.promise.catch(() => {})
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('neither dispatches nor reports failure when a pending grammar settles after destroy', async () => {
    const originalGet = LAZY_GRAMMARS.get.bind(LAZY_GRAMMARS)
    const pythonExtension = await originalGet('python')!()
    const pendingResolve = Promise.withResolvers<typeof pythonExtension>()
    const pendingReject = Promise.withResolvers<typeof pythonExtension>()
    const loadPython = vi.fn<() => Promise<typeof pythonExtension>>()
      .mockReturnValueOnce(pendingResolve.promise)
      .mockReturnValueOnce(pendingReject.promise)
    vi.spyOn(LAZY_GRAMMARS, 'get').mockImplementation(id => (id === 'python' ? loadPython : originalGet(id)))

    const firstFailure = vi.fn()
    const first = mount('def greet(): pass', { path: 'script.py', onHighlightFailure: firstFailure })
    const dispatchSpy = vi.spyOn(first.view, 'dispatch')
    first.destroy()
    pendingResolve.resolve(pythonExtension)
    await pendingResolve.promise
    expect(dispatchSpy).not.toHaveBeenCalled()
    expect(firstFailure).not.toHaveBeenCalled()

    const secondFailure = vi.fn()
    const second = mount('def greet(): pass', { path: 'script.py', onHighlightFailure: secondFailure })
    second.destroy()
    pendingReject.reject(new Error('destroyed failure'))
    await pendingReject.promise.catch(() => {})
    expect(secondFailure).not.toHaveBeenCalled()
  })

  it('normalizes CRLF page boundaries without injecting blank lines and preserves mid-line CR line counts', () => {
    const page1 = 'line1\r\nline2\r'
    const editor = mount(page1)
    expect(editor.view.state.doc.lines).toBe(2)
    expect(editor.view.state.doc.toString()).toBe('line1\nline2')
    editor.run('selectAll')
    expect(editor.copiedText()).toBe('line1\nline2')
    editor.view.dispatch({ selection: { anchor: 0, head: 5 } })
    const joined = `${page1}\nline3\r\nline4\r`
    editor.update({ text: joined, wrap: false, phrases: {}, label: 'Code' })
    expect(editor.view.state.doc.lines).toBe(4)
    expect(editor.view.state.doc.toString()).toBe('line1\nline2\nline3\nline4')
    expect(editor.view.state.selection.main).toMatchObject({ anchor: 0, head: 5 })
    editor.revealLine(3)
    expect(editor.view.dom.querySelector('[data-code-viewer-mark="3"]')?.textContent).toBe('line3')
    // A bare mid-line CR does not split a line, matching workspaceFiles.read line numbers.
    editor.update({ text: 'foo\rbar\nbaz', wrap: false, phrases: {}, label: 'Code' })
    expect(editor.view.state.doc.lines).toBe(2)
    expect(editor.view.state.doc.line(1).text).toBe('foo\rbar')
    expect(editor.view.state.doc.line(2).text).toBe('baz')
  })

  it('keeps CRLF unified diff hunk decorations aligned across appended pages', async () => {
    const page1 = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', ' keep'].join('\r\n') + '\r'
    const page2 = ['-old', '+new', '--- a/b.ts', '+++ b/b.ts'].join('\r\n') + '\r'
    const editor = mount(page1, { path: 'change.patch' })
    await waitFor(() => { expect(editor.view.dom.querySelector('[data-diff-line="hunk"]')).not.toBeNull() })
    editor.update({ text: `${page1}\n${page2}`, wrap: false, phrases: {}, label: 'Code' })
    expect(editor.view.state.doc.lines).toBe(9)
    const kinds = [...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')].map(row => row.dataset.diffLine)
    expect(kinds).toEqual(['meta', 'meta', 'meta', 'hunk', undefined, 'del', 'add', 'meta', 'meta'])
  })

  it('mounts only language parsing without editing keymaps or paste handlers', async () => {
    const source = '- hello world\n- second item'
    const editor = mount(source, { path: 'README.md' })
    await waitFor(() => { expect(editor.view.state.languageDataAt('commentTokens', 0)).not.toEqual([]) })
    const { view } = editor
    view.focus()
    view.dispatch({ selection: { anchor: '- hello world'.length } })
    expect(fireEvent.keyDown(view.contentDOM, { key: 'Enter', code: 'Enter' })).toBe(true)
    view.dispatch({ selection: { anchor: 2 } })
    expect(fireEvent.keyDown(view.contentDOM, { key: 'Backspace', code: 'Backspace' })).toBe(true)
    view.dispatch({ selection: { anchor: 2, head: 7 } })
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? 'https://example.com' : '') },
    })
    view.contentDOM.dispatchEvent(paste)
    expect(view.state.doc.toString()).toBe(source)
  })

  it.each(['App.tsx', 'App.jsx'])('highlights JSX syntax in %s without misparsing closing tags or apostrophes', async (path) => {
    const source = 'export const App = () => <p className="note">Don\'t panic</p>'
    const editor = mount(source, { path })
    await waitFor(() => { expect(editor.view.dom.querySelector(tokenSelector(editor, tags.tagName))?.textContent).toBe('p') })
    const strings = [...editor.view.dom.querySelectorAll(tokenSelector(editor, tags.string))].map(node => node.textContent)
    expect(strings).toEqual(['"note"'])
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

  it('keeps LazyCodeViewer.module.css and code-viewer.module.css free of global CodeMirror overrides and switches native light/dark highlight themes', async () => {
    for (const file of ['../src/client/LazyCodeViewer.module.css', '../src/client/code-viewer.module.css']) {
      const sheet = readFileSync(join(import.meta.dirname, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//gu, '')
      expect(sheet, file).not.toContain(':global(')
      expect(sheet, file).not.toContain('.tok-')
      expect(sheet, file).not.toContain('data-textpreview-mark')
    }

    const darkTs = mount('const count = 1', { dark: true, path: 'dark.ts' })
    expect(darkTs.view.state.facet(EditorView.darkTheme)).toBe(true)
    const darkKeyword = tokenSelector(darkTs, tags.keyword)
    await waitFor(() => { expect(darkTs.view.dom.querySelector(darkKeyword)?.textContent).toBe('const') })

    // Redundant updates that keep the same dark state dispatch no reconfiguration.
    darkTs.update({ text: 'const count = 1', wrap: false, dark: true, phrases: {}, label: 'Code' })
    expect(darkTs.view.state.facet(EditorView.darkTheme)).toBe(true)

    // Switching back to light theme reconfigures the editor with the paired GitHub Light Default HighlightStyle.
    darkTs.update({ text: 'const count = 1', wrap: false, dark: false, phrases: {}, label: 'Code' })
    expect(darkTs.view.state.facet(EditorView.darkTheme)).toBe(false)
    const lightKeyword = tokenSelector(darkTs, tags.keyword)
    expect(lightKeyword).not.toBe(darkKeyword)
    await waitFor(() => {
      expect(darkTs.view.dom.querySelector(lightKeyword)?.textContent).toBe('const')
    })
  })

  it('decorates unified diff headers, markers, hunk budgets, and paged or in-line updates without inner tokenization', async () => {
    const page1 = [
      'preamble outside hunk',
      'diff --git a/mode.sh b/mode.sh',
      'old mode 100644',
      'new mode 100755',
      '--- a/src/App.tsx',
      '+++ b/src/App.tsx',
      '@@ -1,4 +1,3 @@',
      ' keep context',
      '',
      '--- not a file header inside hunk',
      '-removed tail',
      '+added tail',
      '\\ No newline at end of file',
    ].join('\n')
    const page2 = [
      '--- a/next.ts',
      '+++ b/next.ts',
      '@@ -1 +1 @@',
      '-singleOld',
      '+singleNew',
      '@@ malformed @@',
      '-orphanDel',
      '+orphanAdd',
    ].join('\n')
    const editor = mount(page1, { dark: true, path: 'bundle.patch' })
    await waitFor(() => { expect(editor.view.dom.querySelector('[data-diff-line="hunk"]')).not.toBeNull() })

    // Closed-panel find commands safely no-op, and EditorView.theme emits valid @media, @keyframes, and diff fills.
    editor.run('findNext')
    editor.run('findPrevious')
    const styleRules = [...document.head.querySelectorAll('style')].map(node => node.textContent ?? '').join('\n')
    expect(styleRules).toContain('var(--dsw-alias-code-diff-added)')
    expect(styleRules).toContain('var(--dsw-alias-code-diff-deleted)')
    expect(styleRules).toContain('@keyframes cm-code-viewer-reveal')
    expect(styleRules).toContain('@media (pointer: coarse)')
    expect(styleRules).toContain('@media (hover: hover)')
    expect(styleRules).not.toMatch(/@media\s*\([^)]+\)\./u)
    expect(styleRules).not.toMatch(/\.cm-panels-top\s*\{[^}]*position:\s*absolute/u)
    expect(Number(editor.view.dom.querySelector<HTMLElement>('.cm-selectionLayer')?.style.zIndex)).toBeLessThan(0)

    // Selection-only transactions keep existing diff decorations unchanged.
    editor.view.dispatch({ selection: { anchor: 0 } })
    editor.update({ text: `${page1}\n${page2}`, wrap: false, phrases: {}, label: 'Code' })
    const rows = [...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')]
    expect(rows.map(row => row.dataset.diffLine)).toEqual([
      undefined, 'meta', 'meta', 'meta', 'meta', 'meta', 'hunk',
      undefined, undefined, 'del', 'del', 'add', 'meta',
      'meta', 'meta', 'hunk', 'del', 'add', 'hunk', 'del', 'add',
    ])
    expect([...editor.view.dom.querySelectorAll('[data-diff-marker]')].map(node => node.textContent))
      .toEqual([' ', '-', '-', '+', '-', '+', '-', '+'])
    expect(editor.view.dom.querySelector('span:not([data-diff-marker])')).toBeNull()

    // Extending the last line without a newline boundary recomputes decorations cleanly, as does full replacement.
    editor.update({ text: `${page1}\n${page2}Extended`, wrap: false, phrases: {}, label: 'Code' })
    expect(editor.view.state.doc.line(editor.view.state.doc.lines).text).toBe('+orphanAddExtended')
    editor.update({ text: '--- a/only.ts\n+++ b/only.ts', wrap: false, phrases: {}, label: 'Code' })
    expect([...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')].map(row => row.dataset.diffLine)).toEqual(['meta', 'meta'])
  })

  it('moves between containers with its search panel, reports to the latest callbacks, and drops its line mark', () => {
    const onSearchA = vi.fn()
    const onSearchB = vi.fn()
    const parent = document.createElement('div')
    const nextParent = document.createElement('div')
    document.body.append(parent, nextParent)
    const options = { text: 'alpha\nbeta', wrap: false, dark: false, phrases: {}, label: 'Code', onHighlightFailure: vi.fn() }
    const editor = new PreviewEditor(parent, { ...options, onSearchOpenChange: onSearchA })
    editors.push(editor)
    expect(editor.isSearchOpen()).toBe(false)
    editor.toggleSearch()
    expect(onSearchA).toHaveBeenCalledExactlyOnceWith(true)
    editor.revealLine(1)
    expect(parent.querySelector('[data-code-viewer-mark="1"]')).not.toBeNull()

    editor.detach()
    expect(parent.childElementCount).toBe(0)
    editor.attach(nextParent, { ...options, text: 'alpha\nbeta\ngamma', onSearchOpenChange: onSearchB })
    expect(nextParent.contains(editor.view.dom)).toBe(true)
    expect(nextParent.querySelector('[data-code-viewer-mark]')).toBeNull()
    expect(editor.view.state.doc.toString()).toBe('alpha\nbeta\ngamma')
    expect(editor.isSearchOpen()).toBe(true)
    editor.toggleSearch()
    expect(onSearchA).toHaveBeenCalledOnce()
    expect(onSearchB).toHaveBeenCalledExactlyOnceWith(false)
  })
})
