// @vitest-environment jsdom
/** Read-only selection, forwarded key actions, copied text, language resolution, and scroll restoration use CodeMirror. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { LanguageDescription, highlightingFor } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { getSearchQuery } from '@codemirror/search'
import { type Tag, tags } from '@lezer/highlight'
import { fireEvent, waitFor } from '@testing-library/react'
import { maxDiffHighlightLengthFacet } from '../src/client/diff.ts'
import { PreviewEditor } from '../src/client/editor.ts'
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

  it('loads a filename grammar for an upper-case extension', () => {
    const shell = LanguageDescription.matchFilename(languages, 'script.sh')!
    const load = vi.spyOn(shell, 'load')
    mount('echo alpha').destroy()
    expect(load).not.toHaveBeenCalled()
    mount('echo alpha', { path: 'script.SH' })
    expect(load).toHaveBeenCalled()
  })

  it('updates grammars across dynamic path changes and skips unbundled filename grammars without failing', async () => {
    const onFailure = vi.fn()
    const dockerfile = LanguageDescription.matchFilename(languages, 'Dockerfile')!
    const cobol = LanguageDescription.matchFilename(languages, 'prog.cob')!
    const dockerfileLoad = vi.spyOn(dockerfile, 'load').mockRejectedValue(new Error('ui-code-viewer: this grammar is not bundled'))
    const cobolLoad = vi.spyOn(cobol, 'load').mockRejectedValue(new Error('ui-code-viewer: this grammar is not bundled'))
    const editor = mount('def greet():\n  return 1', { path: 'script.py', onHighlightFailure: onFailure })
    await waitFor(() => { expect(editor.view.dom.querySelector(tokenSelector(editor, tags.keyword))?.textContent).toBe('def') })
    // Switch to diff decorations via path update, then to unbundled paths, then to plain text without a path.
    editor.update({ text: '-old\n+new', wrap: false, phrases: {}, label: 'Code', path: 'change.diff' })
    expect([...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')].map(row => row.dataset.diffLine)).toEqual(['del', 'add'])
    editor.update({ text: 'FROM scratch', wrap: false, phrases: {}, label: 'Code', path: 'Dockerfile' })
    const cob = mount('IDENTIFICATION DIVISION.', { path: 'prog.cob', onHighlightFailure: onFailure })
    expect(cob.view.state.doc.toString()).toBe('IDENTIFICATION DIVISION.')
    const plain = mount('plain', { path: undefined, onHighlightFailure: onFailure })
    expect(plain.view.state.doc.toString()).toBe('plain')
    expect(dockerfileLoad).not.toHaveBeenCalled()
    expect(cobolLoad).not.toHaveBeenCalled()
    expect(onFailure).not.toHaveBeenCalled()
    const python = LanguageDescription.matchLanguageName(languages, 'python', false)!
    const pythonSupport = await python.load()
    const pendingPython = Promise.withResolvers<typeof pythonSupport>()
    vi.spyOn(python, 'load').mockReturnValueOnce(pendingPython.promise)
    editor.update({ text: 'def greet():\n  pass', wrap: false, phrases: {}, label: 'Code', path: 'next.py' })
    // A newer path update supersedes an in-flight grammar load from the previous generation.
    const ts = LanguageDescription.matchLanguageName(languages, 'typescript', false)!
    vi.spyOn(ts, 'load').mockRejectedValueOnce(new Error('ts grammar failed'))
    editor.update({ text: 'const x = 1', wrap: false, phrases: {}, label: 'Code', path: 'mod.ts' })
    await waitFor(() => { expect(onFailure).toHaveBeenCalledTimes(1) })
    pendingPython.resolve(pythonSupport)
    await pendingPython.promise
    // Clear path to render plain unhighlighted text.
    editor.update({ text: 'plain', wrap: false, phrases: {}, label: 'Code', path: undefined })
    expect(editor.view.state.doc.toString()).toBe('plain')
  })

  it('ignores a rejected grammar load from a superseded language generation', async () => {
    const onFailure = vi.fn()
    const python = LanguageDescription.matchLanguageName(languages, 'python', false)!
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof python.load>>>()
    vi.spyOn(python, 'load').mockReturnValueOnce(pending.promise)
    const editor = mount('def greet(): pass', { path: 'script.py', onHighlightFailure: onFailure })
    editor.update({ text: 'plain', wrap: false, phrases: {}, label: 'Code', path: '' })
    pending.reject(new Error('stale failure'))
    await pending.promise.catch(() => {})
    expect(onFailure).not.toHaveBeenCalled()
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

  it('keeps CRLF unified diff hunk decorations aligned across appended pages', () => {
    const page1 = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', ' keep'].join('\r\n') + '\r'
    const page2 = ['-old', '+new', '--- a/b.ts', '+++ b/b.ts'].join('\r\n') + '\r'
    const editor = mount(page1, { path: 'change.patch' })
    editor.update({ text: `${page1}\n${page2}`, wrap: false, phrases: {}, label: 'Code' })
    expect(editor.view.state.doc.lines).toBe(9)
    const kinds = [...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')].map(row => row.dataset.diffLine)
    expect(kinds).toEqual(['meta', 'meta', 'meta', 'hunk', undefined, 'del', 'add', 'meta', 'meta'])
  })

  it('mounts only language parsing without editing keymaps or paste handlers, and blocks external document changes', async () => {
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
    view.dispatch({ changes: { from: 0, insert: 'mutated ' } })
    expect(view.state.doc.toString()).toBe(source)
  })

  it.each(['App.tsx', 'App.jsx'])('highlights JSX syntax in %s without misparsing closing tags or apostrophes', async (path) => {
    const source = 'export const App = () => <p className="note">Don\'t panic</p>'
    const editor = mount(source, { path })
    await waitFor(() => { expect(editor.view.dom.querySelector(tokenSelector(editor, tags.typeName))?.textContent).toBe('p') })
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

  it('keeps CodeViewer.module.css free of global CodeMirror overrides and switches native light/dark highlight themes', async () => {
    const sheet = readFileSync(join(import.meta.dirname, '../src/client/CodeViewer.module.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
    expect(sheet).not.toContain(':global(')
    expect(sheet).not.toContain('.tok-')
    expect(sheet).not.toContain('data-textpreview-mark')

    const darkTs = mount('const count = 1', { dark: true, path: 'dark.ts' })
    expect(darkTs.view.state.facet(EditorView.darkTheme)).toBe(true)
    const darkKeyword = tokenSelector(darkTs, tags.keyword)
    await waitFor(() => { expect(darkTs.view.dom.querySelector(darkKeyword)?.textContent).toBe('const') })

    const patchText = '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const oldVal = 1\n+const newVal = 2'
    const parent = document.createElement('div')
    document.body.append(parent)
    const editor = new PreviewEditor(parent, {
      text: patchText,
      wrap: false, dark: true, phrases: {}, label: 'Code', path: 'fix.patch', onHighlightFailure: vi.fn(),
    })
    editors.push(editor)
    await waitFor(() => {
      expect(editor.view.dom.querySelector(`[data-diff-line="add"] ${darkKeyword}`)?.textContent).toBe('const')
    })
    const mountedCss = [...document.head.querySelectorAll('style')].map(node => node.textContent ?? '').join('\n')
    expect(mountedCss).toContain('var(--dsw-alias-code-diff-added)')
    expect(mountedCss).toContain('var(--dsw-alias-code-diff-deleted)')
    expect(Number(editor.view.dom.querySelector<HTMLElement>('.cm-selectionLayer')?.style.zIndex)).toBeLessThan(0)

    // Redundant updates that keep the same dark state dispatch no reconfiguration.
    editor.update({ text: patchText, wrap: false, dark: true, phrases: {}, label: 'Code' })
    expect(editor.view.state.facet(EditorView.darkTheme)).toBe(true)

    // Switching back to light theme reconfigures the editor and re-highlights diff hunks with defaultHighlightStyle.
    editor.update({ text: patchText, wrap: false, dark: false, phrases: {}, label: 'Code' })
    expect(editor.view.state.facet(EditorView.darkTheme)).toBe(false)
    const lightKeyword = tokenSelector(editor, tags.keyword)
    expect(lightKeyword).not.toBe(darkKeyword)
    await waitFor(() => {
      expect(editor.view.dom.querySelector(`[data-diff-line="add"] ${lightKeyword}`)?.textContent).toBe('const')
    })
  })

  it('highlights each patch file section with separate old/new streams across paged appends without corrupting markers', async () => {
    const onHighlightFailure = vi.fn()
    const page1 = [
      'diff --git a/mode.sh b/mode.sh',
      'old mode 100644',
      'new mode 100755',
      'diff --git a/src/App.tsx b/src/App.tsx',
      '--- a/src/App.tsx\t2026-12-21',
      '+++ "b/src/App \\"v2\\".tsx"',
      '@@ -1,4 +1,4 @@',
      '-const broken = "unterminated',
      '+export function App() { return <p className="ok">{250}</p> }',
      ' /* header',
    ].join('\n')
    const page2 = [
      ' still comment */',
      '',
      '--- /dev/null',
      '+++ b/deploy.zsh',
      '@@ -0,0 +1,2 @@',
      '+# deploy shell',
      '+echo "ready"',
      '--- a/removed.py',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-def gone(): return 1',
      '--- a/only-old.ts',
      '@@ -1 +1 @@',
      ' const keep = 7',
      '+++ b/only-new.sql',
      '+++ b/override.ts',
      '@@ -0,0 +1 @@',
      '+const tail = 9',
      '--- ',
      '+++ b/Dockerfile.env',
      '@@ -0,0 +1 @@',
      '+PLAIN=1',
      '--- a/Dockerfile',
      '+++ b/Dockerfile',
      '@@ -0,0 +1 @@',
      '+FROM scratch',
    ].join('\n')
    const parent = document.createElement('div')
    document.body.append(parent)
    const editor = new PreviewEditor(parent, {
      text: page1, wrap: false, dark: false, phrases: {}, label: 'Code', path: 'bundle.patch', onHighlightFailure,
    })
    editors.push(editor)
    const kw = tokenSelector(editor, tags.keyword)
    const comment = tokenSelector(editor, tags.comment)
    const str = tokenSelector(editor, tags.string)
    const num = tokenSelector(editor, tags.number)
    const defVar = tokenSelector(editor, tags.definition(tags.variableName))
    const typeSel = tokenSelector(editor, tags.typeName)
    await waitFor(() => {
      expect(editor.view.dom.querySelector(`[data-diff-line="del"] ${kw}`)?.textContent).toBe('const')
    })
    // Unrelated selection transactions keep cached section decorations intact.
    editor.view.dispatch({ selection: { anchor: 0 } })
    editor.update({ text: `${page1}\n${page2}`, wrap: false, phrases: {}, label: 'Code' })
    await waitFor(() => {
      expect([...editor.view.dom.querySelectorAll(comment)].map(node => node.textContent))
        .toEqual(expect.arrayContaining(['/* header', 'still comment */', '# deploy shell']))
    })
    const addedTsx = [...editor.view.dom.querySelectorAll<HTMLElement>('[data-diff-line="add"]')]
      .find(row => row.textContent?.includes('className'))!
    expect(addedTsx.querySelector('[data-diff-marker]')?.textContent).toBe('+')
    expect(addedTsx.querySelector('[data-diff-marker]')?.className).toBe('')
    expect(addedTsx.querySelector(defVar)?.textContent).toBe('App')
    expect(addedTsx.querySelector(typeSel)?.textContent).toBe('p')
    expect(addedTsx.querySelector(str)?.textContent).toBe('"ok"')
    expect(addedTsx.querySelector(num)?.textContent).toBe('250')
    expect([...editor.view.dom.querySelectorAll(`[data-diff-line="del"] ${kw}`)].map(node => node.textContent))
      .toContain('def')
    expect([...editor.view.dom.querySelectorAll(num)].map(node => node.textContent))
      .toEqual(expect.arrayContaining(['250', '1', '7', '9']))
    const plainRows = [...editor.view.dom.querySelectorAll<HTMLElement>('[data-diff-line="add"]')]
      .filter(row => row.textContent === '+PLAIN=1' || row.textContent === '+FROM scratch')
    expect(plainRows).toHaveLength(2)
    expect(plainRows.every(row => row.querySelector('span:not([data-diff-marker])') === null)).toBe(true)
    expect(onHighlightFailure).not.toHaveBeenCalled()
    editor.run('selectAll')
    expect(editor.copiedText()).toBe(`${page1}\n${page2}`)
    editor.update({ text: `${page1}\n${page2}\n+RUN true`, wrap: false, phrases: {}, label: 'Code' })
    expect(editor.view.state.doc.toString()).toBe(`${page1}\n${page2}\n+RUN true`)
  })

  it('defers off-screen patch grammars, handles cross-language renames and load errors, and ignores late loads after destroy', async () => {
    const json = LanguageDescription.matchLanguageName(languages, 'json')!
    const python = LanguageDescription.matchLanguageName(languages, 'python')!
    const rust = LanguageDescription.matchLanguageName(languages, 'rust')!
    const jsonSupport = await json.load()
    const pythonSupport = await python.load()
    const pendingJson = Promise.withResolvers<typeof jsonSupport>()
    vi.spyOn(json, 'load').mockReturnValueOnce(pendingJson.promise)
    const rustLoad = vi.spyOn(rust, 'load')
    const patch = [
      '--- a/config.json',
      '+++ b/config.py',
      '@@ -1,2 +1,2 @@',
      ' #',
      '-{"port": 8080}',
      '+port = 8080',
      ...Array.from({ length: 1500 }, (_, index) => ` filler ${index}`),
      '--- a/far.rs',
      '+++ b/far.rs',
      '@@ -0,0 +1 @@',
      '+fn distant() {}',
    ].join('\n')
    const parent = document.createElement('div')
    document.body.append(parent)
    const onHighlightFailure = vi.fn()
    const editor = new PreviewEditor(parent, {
      text: patch, wrap: false, dark: false, phrases: {}, label: 'Code', path: 'rename.diff', onHighlightFailure,
    })
    editors.push(editor)
    const num = tokenSelector(editor, tags.number)
    await waitFor(() => {
      expect(editor.view.dom.querySelector(`[data-diff-line="add"] ${num}`)?.textContent).toBe('8080')
    })
    expect(rustLoad).not.toHaveBeenCalled()
    pendingJson.resolve(jsonSupport)
    await waitFor(() => {
      expect(editor.view.dom.querySelector(`[data-diff-line="del"] ${num}`)?.textContent).toBe('8080')
    })

    const failing = vi.fn()
    const lateOk = Promise.withResolvers<typeof pythonSupport>()
    const lateFail = Promise.withResolvers<typeof jsonSupport>()
    vi.spyOn(python, 'load').mockReturnValueOnce(Promise.reject(new Error('offline'))).mockReturnValueOnce(lateOk.promise)
    vi.spyOn(json, 'load').mockReturnValueOnce(lateFail.promise)
    const failedEditor = new PreviewEditor(document.body.appendChild(document.createElement('div')), {
      text: '--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a = 1\n+a = 2',
      wrap: true, dark: false, phrases: {}, label: 'Code', path: 'fail.patch', onHighlightFailure: failing,
    })
    editors.push(failedEditor)
    await waitFor(() => { expect(failing).toHaveBeenCalledTimes(1) })
    expect(failedEditor.view.dom.querySelectorAll('[data-diff-line="add"]')).toHaveLength(1)

    const unmounted = new PreviewEditor(document.body.appendChild(document.createElement('div')), {
      text: '--- a/a.json\n+++ b/a.py\n@@ -1 +1 @@\n-{"a":1}\n+a = 2',
      wrap: false, dark: false, phrases: {}, label: 'Code', path: 'late.patch', onHighlightFailure: failing,
    })
    unmounted.destroy()
    lateOk.resolve(pythonSupport)
    lateFail.reject(new Error('unmounted'))
    await Promise.allSettled([lateOk.promise, lateFail.promise])
    expect(failing).toHaveBeenCalledTimes(1)
  })

  it('isolates hunks within a file, handles multiline tokens crossing empty rows, and resolves quoted tab-timestamped headers', async () => {
    expect(EditorState.create().facet(maxDiffHighlightLengthFacet)).toBe(30_000)
    const patch = [
      '--- a/src/comment.ts',
      '+++ b/src/comment.ts',
      '@@ -1,6 +1,10 @@',
      ' /* multiline block comment',
      '',
      ' ',
      '-',
      '-still old comment',
      '+',
      '+still new comment',
      ' */',
      '+const multilineTemplate = `head',
      '+',
      '+tail`',
      '@@ -20,2 +20,1 @@',
      '-const smallOld = 77',
      '-const unclosedInPrevHunk = "unterminated',
      '+const unclosedNew = 88',
      '@@ -40,1 +40,1 @@',
      '-const afterHunkOld = 91',
      '+export function afterCap() { return 99 }',
      '--- /dev/null',
      '+++ "b/src/dir\\\\quoted\\"name\\".ts"\t2026-12-21 10:00:00 +0000',
      '@@ -0,0 +1,1 @@',
      '+const fromQuotedHeader = 73',
    ].join('\n')
    const parent = document.createElement('div')
    document.body.append(parent)
    const editor = new PreviewEditor(parent, {
      text: patch, wrap: false, dark: false,
      phrases: {}, label: 'Code', path: 'hunks.patch', onHighlightFailure: vi.fn(),
    })
    editors.push(editor)

    // Closed-panel find commands safely no-op, and generated EditorView.theme styles contain valid @media and @keyframes blocks.
    editor.run('findNext')
    editor.run('findPrevious')
    const styleRules = [...document.head.querySelectorAll('style')].map(node => node.textContent ?? '').join('\n')
    expect(styleRules).toContain('@keyframes cm-code-viewer-reveal')
    expect(styleRules).toContain('@media (pointer: coarse)')
    expect(styleRules).toContain('@media (hover: hover)')
    expect(styleRules).not.toMatch(/@media\s*\([^)]+\)\./u)
    expect(styleRules).not.toMatch(/\.cm-panels-top\s*\{[^}]*position:\s*absolute/u)

    const defVar = tokenSelector(editor, tags.definition(tags.variableName))
    const comment = tokenSelector(editor, tags.comment)
    const str = tokenSelector(editor, tags.special(tags.string))
    const num = tokenSelector(editor, tags.number)
    await waitFor(() => {
      expect([...editor.view.dom.querySelectorAll(num)].map(node => node.textContent)).toContain('73')
    })
    const rows = () => [...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')]
    const rowContaining = (needle: string): HTMLElement => rows().find(row => row.textContent?.includes(needle))!

    expect(rowContaining('multiline block comment').querySelector(comment)?.textContent).toBe('/* multiline block comment')
    expect(rowContaining('still old comment').querySelector(comment)?.textContent).toBe('still old comment')
    expect(rowContaining('still new comment').querySelector(comment)?.textContent).toBe('still new comment')
    expect(rowContaining('tail`').querySelector(str)?.textContent).toBe('tail`')
    expect(rowContaining('smallOld').querySelector(num)?.textContent).toBe('77')
    expect(rowContaining('afterHunkOld').querySelector(num)?.textContent).toBe('91')
    expect(rowContaining('afterCap()').querySelector(defVar)?.textContent).toBe('afterCap')
    expect(rowContaining('afterCap()').querySelector(num)?.textContent).toBe('99')
    expect(rowContaining('fromQuotedHeader').querySelector(num)?.textContent).toBe('73')
  })

  it('enforces exact configurable diff highlight limits, single-pass context coloring, and dynamic reconfiguration', async () => {
    const limit = 80
    const contextLine = 'const sharedContext = 41'
    const exactOldLine = `const exactOld = "${'a'.repeat(limit - 19)}"`
    const overOldBodyLen = limit + 1 - (contextLine.length + 1) - 18
    const overOldLine = `const overOld = "${'b'.repeat(overOldBodyLen)}"`
    const exactNewBodyLen = limit - (contextLine.length + 1) - 19
    const exactNewLine = `const exactNew = "${'c'.repeat(exactNewBodyLen)}"`
    const overNewLine = `const overNew = "${'d'.repeat(exactNewBodyLen + 2)}"`
    expect(exactOldLine.length).toBe(limit)
    expect(overOldLine.length + 1 + contextLine.length).toBe(limit + 1)
    expect(contextLine.length + 1 + exactNewLine.length).toBe(limit)
    expect(contextLine.length + 1 + overNewLine.length).toBe(limit + 1)

    const patch = [
      '--- a/src/limits.ts',
      '+++ b/src/limits.ts',
      '@@ -1,1 +1,1 @@',
      `-${exactOldLine}`,
      '+const pairedWithExactOld = 11',
      '@@ -5,2 +5,2 @@',
      `-${overOldLine}`,
      ` ${contextLine}`,
      '+const compactNew = 42',
      '@@ -10,1 +10,2 @@',
      ` ${contextLine}`,
      `+${exactNewLine}`,
      '@@ -15,1 +15,2 @@',
      ` ${contextLine}`,
      `+${overNewLine}`,
    ].join('\n')
    const parent = document.createElement('div')
    document.body.append(parent)
    const editor = new PreviewEditor(parent, {
      text: patch, wrap: false, dark: false, maxDiffHighlightLength: limit,
      phrases: {}, label: 'Code', path: 'limits.patch', onHighlightFailure: vi.fn(),
    })
    editors.push(editor)

    const kw = tokenSelector(editor, tags.keyword)
    const plainStr = tokenSelector(editor, tags.string)
    const num = tokenSelector(editor, tags.number)
    await waitFor(() => {
      expect(editor.view.dom.querySelector(plainStr)).not.toBeNull()
    })
    const rows = () => [...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')]
    const rowContaining = (needle: string): HTMLElement => rows().find(row => row.textContent?.includes(needle))!

    // Exact limit highlights; limit + 1 skips token highlighting while keeping diff row markers.
    expect(rowContaining('exactOld =').querySelector(plainStr)).not.toBeNull()
    const overOldRow = rowContaining('overOld =')
    expect(overOldRow.dataset.diffLine).toBe('del')
    expect(overOldRow.querySelector('[data-diff-marker]')?.textContent).toBe('-')
    expect(overOldRow.querySelector('span:not([data-diff-marker])')).toBeNull()

    expect(rowContaining('compactNew').querySelector(num)?.textContent).toBe('42')
    expect(rowContaining('exactNew =').querySelector(plainStr)).not.toBeNull()
    const overNewRow = rowContaining('overNew =')
    expect(overNewRow.dataset.diffLine).toBe('add')
    expect(overNewRow.querySelector('[data-diff-marker]')?.textContent).toBe('+')
    expect(overNewRow.querySelector('span:not([data-diff-marker])')).toBeNull()

    const contextRows = rows().filter(row => row.textContent?.includes('sharedContext'))
    expect(contextRows).toHaveLength(3)
    // Shared context is highlighted once per row, including when an insertion-only hunk's new side exceeds the limit.
    for (const ctxRow of contextRows) {
      expect(ctxRow.querySelectorAll(kw)).toHaveLength(1)
      expect(ctxRow.querySelectorAll(num)).toHaveLength(1)
    }

    // Raising the limit by 1 character highlights both previously skipped limit+1 sides; setting 0 disables inner token marks.
    editor.update({ text: patch, wrap: false, maxDiffHighlightLength: limit + 1, phrases: {}, label: 'Code' })
    expect(rowContaining('overOld =').querySelector(plainStr)).not.toBeNull()
    expect(rowContaining('overNew =').querySelector(plainStr)).not.toBeNull()

    editor.update({ text: patch, wrap: false, maxDiffHighlightLength: 0, phrases: {}, label: 'Code' })
    expect(rowContaining('compactNew').querySelector('span:not([data-diff-marker])')).toBeNull()
    expect(rowContaining('compactNew').dataset.diffLine).toBe('add')
  })

  it('skips inner grammar requests while maxDiffHighlightLength is 0 and loads grammars in place once raised above 0', async () => {
    const tsGrammar = languages.find(desc => desc.name === 'TypeScript')!
    const realLoad = tsGrammar.load.bind(tsGrammar)
    const loadSpy = vi.spyOn(tsGrammar, 'load').mockRejectedValueOnce(new Error('should not load when limit is 0'))
    const onHighlightFailure = vi.fn()
    const patch = [
      '--- a/src/deferred.ts',
      '+++ b/src/deferred.ts',
      '@@ -1 +1 @@',
      '-const before = 1',
      '+const after = 2',
    ].join('\n')
    const parent = document.createElement('div')
    document.body.append(parent)
    const editor = new PreviewEditor(parent, {
      text: patch, wrap: false, dark: false, maxDiffHighlightLength: 0,
      phrases: {}, label: 'Code', path: 'deferred.patch', onHighlightFailure,
    })
    editors.push(editor)

    expect(loadSpy).not.toHaveBeenCalled()
    expect(onHighlightFailure).not.toHaveBeenCalled()
    const addedRow = [...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')].find(row => row.textContent?.includes('after = 2'))!
    expect(addedRow.dataset.diffLine).toBe('add')
    expect(addedRow.querySelector('span:not([data-diff-marker])')).toBeNull()

    loadSpy.mockReset().mockImplementation(realLoad)
    editor.update({ text: patch, wrap: false, maxDiffHighlightLength: 30_000, phrases: {}, label: 'Code', path: 'deferred.patch' })
    const kw = tokenSelector(editor, tags.keyword)
    await waitFor(() => {
      expect(editor.view.dom.querySelector(kw)?.textContent).toBe('const')
    })
    expect(loadSpy).toHaveBeenCalledTimes(1)
    expect(onHighlightFailure).not.toHaveBeenCalled()
  })
})
