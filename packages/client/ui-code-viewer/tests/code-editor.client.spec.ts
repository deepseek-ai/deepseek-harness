// @vitest-environment jsdom
/** Read-only selection, forwarded key actions, copied text, language resolution, and scroll restoration use CodeMirror. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EditorSelection } from '@codemirror/state'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { getSearchQuery } from '@codemirror/search'
import { fireEvent, waitFor } from '@testing-library/react'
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

function mount(
  text = Array.from({ length: 2000 }, (_, index) => `line ${index} alpha`).join('\n'),
  overrides: { path?: string | undefined; language?: string | undefined; onHighlightFailure?: (() => void) | undefined } = {},
): PreviewEditor {
  const parent = document.createElement('div')
  document.body.append(parent)
  const editor = new PreviewEditor(parent, {
    text, wrap: false, phrases: {}, label: 'Code',
    path: 'path' in overrides ? overrides.path : 'source.unknown',
    language: overrides.language,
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
    mount('echo alpha', { path: 'script.SH' })
    expect(load).toHaveBeenCalled()
  })

  it('supports explicit language without a path, overrides path hints, and updates language dynamically', async () => {
    const onFailure = vi.fn()
    const editor = mount('def greet():\n  return 1', { path: undefined, language: 'python', onHighlightFailure: onFailure })
    await waitFor(() => { expect(editor.view.dom.querySelector('.tok-keyword')?.textContent).toBe('def') })
    // Switch to diff decorations via language update, then to plain text without a path or language.
    editor.update({ text: '-old\n+new', wrap: false, phrases: {}, label: 'Code', path: 'App.tsx', language: 'diff' })
    expect([...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')].map(row => row.dataset.diffLine)).toEqual(['del', 'add'])
    // Explicit language overrides the .tsx extension when both are provided.
    const python = LanguageDescription.matchLanguageName(languages, 'python', false)!
    const pythonSupport = await python.load()
    const pendingPython = Promise.withResolvers<typeof pythonSupport>()
    vi.spyOn(python, 'load').mockReturnValueOnce(pendingPython.promise)
    editor.update({ text: 'def greet():\n  pass', wrap: false, phrases: {}, label: 'Code', path: 'App.tsx', language: 'python' })
    // A newer language update supersedes an in-flight grammar load from the previous generation.
    const ts = LanguageDescription.matchLanguageName(languages, 'typescript', false)!
    vi.spyOn(ts, 'load').mockRejectedValueOnce(new Error('ts grammar failed'))
    editor.update({ text: 'const x = 1', wrap: false, phrases: {}, label: 'Code', path: 'mod.ts', language: undefined })
    await waitFor(() => { expect(onFailure).toHaveBeenCalledTimes(1) })
    pendingPython.resolve(pythonSupport)
    await pendingPython.promise
    // Clear both path and language to render plain unhighlighted text.
    editor.update({ text: 'plain', wrap: false, phrases: {}, label: 'Code', path: undefined, language: undefined })
    expect(editor.view.state.doc.toString()).toBe('plain')
  })

  it('suppresses path grammar fallback and TSX rewriting whenever an explicit language is given', async () => {
    const onFailure = vi.fn()
    const ts = LanguageDescription.matchLanguageName(languages, 'typescript', false)!
    const tsx = LanguageDescription.matchLanguageName(languages, 'tsx', false)!
    const tsLoad = vi.spyOn(ts, 'load')
    const tsxLoad = vi.spyOn(tsx, 'load')
    const editor = mount('const x = 1', { path: 'example.ts', language: 'plaintext', onHighlightFailure: onFailure })
    expect(tsLoad).not.toHaveBeenCalled()
    // An unbundled filename extension must not run or trigger failure when explicit language overrides it.
    editor.update({ text: 'IDENTIFICATION DIVISION.', wrap: false, phrases: {}, label: 'Code', path: 'prog.cob', language: 'plaintext' })
    const cob = mount('IDENTIFICATION DIVISION.', { path: 'prog.cob', language: 'plaintext', onHighlightFailure: onFailure })
    expect(cob.view.state.doc.toString()).toBe('IDENTIFICATION DIVISION.')
    // Explicit `typescript` stays TypeScript instead of being rewritten to TSX for a `.tsx` path.
    editor.update({ text: 'const n: number = 1', wrap: false, phrases: {}, label: 'Code', path: 'App.tsx', language: 'typescript' })
    expect(tsLoad).toHaveBeenCalledTimes(1)
    expect(tsxLoad).not.toHaveBeenCalled()
    // Clearing explicit language restores path-based TSX resolution.
    editor.update({ text: 'const el = <div />', wrap: false, phrases: {}, label: 'Code', path: 'App.tsx', language: undefined })
    expect(tsxLoad).toHaveBeenCalledTimes(1)
    await waitFor(() => { expect(editor.view.dom.querySelector('.tok-keyword')?.textContent).toBe('const') })
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('ignores a rejected grammar load from a superseded language generation', async () => {
    const onFailure = vi.fn()
    const python = LanguageDescription.matchLanguageName(languages, 'python', false)!
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof python.load>>>()
    vi.spyOn(python, 'load').mockReturnValueOnce(pending.promise)
    const editor = mount('def greet(): pass', { path: undefined, language: 'python', onHighlightFailure: onFailure })
    editor.update({ text: 'plain', wrap: false, phrases: {}, label: 'Code', path: undefined, language: undefined })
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
    expect(editor.view.dom.querySelector('[data-textpreview-mark="3"]')?.textContent).toBe('line3')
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
    await waitFor(() => { expect(editor.view.dom.querySelector('.tok-propertyName')?.textContent).toBe('className') })
    const strings = [...editor.view.dom.querySelectorAll('.tok-string, .tok-string2')].map(node => node.textContent)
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

  it('uses translucent diff row tokens so `.cm-selectionLayer` behind `.cm-content` stays visible', () => {
    const sheet = readFileSync(join(import.meta.dirname, '../src/client/CodeViewer.module.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
    const rule = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+')
      return new RegExp(`(?:^|[{}])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'u').exec(sheet)?.[1] ?? ''
    }
    expect(rule(".editor [data-diff-line='add']")).toContain('background: var(--dsw-alias-code-diff-added);')
    expect(rule(".editor [data-diff-line='del']")).toContain('background: var(--dsw-alias-code-diff-deleted);')
    const parent = document.createElement('div')
    document.body.append(parent)
    const editor = new PreviewEditor(parent, {
      text: '@@ -1 +1 @@\n-old\n+new', wrap: false, phrases: {}, label: 'Code', path: 'fix.patch', onHighlightFailure: vi.fn(),
    })
    editors.push(editor)
    expect(Number(editor.view.dom.querySelector<HTMLElement>('.cm-selectionLayer')?.style.zIndex)).toBeLessThan(0)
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
      text: page1, wrap: false, phrases: {}, label: 'Code', path: 'bundle.patch', onHighlightFailure,
    })
    editors.push(editor)
    await waitFor(() => {
      expect(editor.view.dom.querySelector('[data-diff-line="del"] .tok-keyword')?.textContent).toBe('const')
    })
    // Unrelated selection transactions keep cached section decorations intact.
    editor.view.dispatch({ selection: { anchor: 0 } })
    editor.update({ text: `${page1}\n${page2}`, wrap: false, phrases: {}, label: 'Code' })
    await waitFor(() => {
      expect([...editor.view.dom.querySelectorAll('.tok-comment')].map(node => node.textContent))
        .toEqual(expect.arrayContaining(['/* header', 'still comment */', '# deploy shell']))
    })
    const addedTsx = [...editor.view.dom.querySelectorAll<HTMLElement>('[data-diff-line="add"]')]
      .find(row => row.textContent?.includes('className'))!
    expect(addedTsx.querySelector('[data-diff-marker]')?.textContent).toBe('+')
    expect(addedTsx.querySelector('[data-diff-marker]')?.className).toBe('')
    expect(addedTsx.querySelector('.tok-function')?.textContent).toBe('App')
    expect(addedTsx.querySelector('.tok-propertyName')?.textContent).toBe('className')
    expect(addedTsx.querySelector('.tok-string, .tok-string2')?.textContent).toBe('"ok"')
    expect(addedTsx.querySelector('.tok-number')?.textContent).toBe('250')
    expect([...editor.view.dom.querySelectorAll('[data-diff-line="del"] .tok-keyword')].map(node => node.textContent))
      .toContain('def')
    expect([...editor.view.dom.querySelectorAll('.tok-number')].map(node => node.textContent))
      .toEqual(expect.arrayContaining(['250', '1', '7', '9']))
    const plainRows = [...editor.view.dom.querySelectorAll<HTMLElement>('[data-diff-line="add"]')]
      .filter(row => row.textContent === '+PLAIN=1' || row.textContent === '+FROM scratch')
    expect(plainRows).toHaveLength(2)
    expect(plainRows.every(row => row.querySelector('[class*="tok-"]') === null)).toBe(true)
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
      text: patch, wrap: false, phrases: {}, label: 'Code', path: 'rename.diff', onHighlightFailure,
    })
    editors.push(editor)
    await waitFor(() => {
      expect(editor.view.dom.querySelector('[data-diff-line="add"] .tok-number')?.textContent).toBe('8080')
    })
    expect(rustLoad).not.toHaveBeenCalled()
    pendingJson.resolve(jsonSupport)
    await waitFor(() => {
      expect(editor.view.dom.querySelector('[data-diff-line="del"] .tok-number')?.textContent).toBe('8080')
    })

    const failing = vi.fn()
    const lateOk = Promise.withResolvers<typeof pythonSupport>()
    const lateFail = Promise.withResolvers<typeof jsonSupport>()
    vi.spyOn(python, 'load').mockReturnValueOnce(Promise.reject(new Error('offline'))).mockReturnValueOnce(lateOk.promise)
    vi.spyOn(json, 'load').mockReturnValueOnce(lateFail.promise)
    const failedEditor = new PreviewEditor(document.body.appendChild(document.createElement('div')), {
      text: '--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a = 1\n+a = 2',
      wrap: true, phrases: {}, label: 'Code', path: 'fail.patch', onHighlightFailure: failing,
    })
    editors.push(failedEditor)
    await waitFor(() => { expect(failing).toHaveBeenCalledTimes(1) })
    expect(failedEditor.view.dom.querySelectorAll('[data-diff-line="add"]')).toHaveLength(1)

    const unmounted = new PreviewEditor(document.body.appendChild(document.createElement('div')), {
      text: '--- a/a.json\n+++ b/a.py\n@@ -1 +1 @@\n-{"a":1}\n+a = 2',
      wrap: false, phrases: {}, label: 'Code', path: 'late.patch', onHighlightFailure: failing,
    })
    unmounted.destroy()
    lateOk.resolve(pythonSupport)
    lateFail.reject(new Error('unmounted'))
    await Promise.allSettled([lateOk.promise, lateFail.promise])
    expect(failing).toHaveBeenCalledTimes(1)
  })

  it('isolates hunks within a file and skips tokenizing hunk sides over 3,000 characters while keeping row colors', async () => {
    const patch = [
      'diff --git a/src/large.ts b/src/large.ts',
      '--- a/src/large.ts',
      '+++ b/src/large.ts',
      '@@ -1,2 +1,2 @@',
      `-const hugeOld = "${'x'.repeat(3050)}"`,
      ' const sharedContext = 41',
      '+const compactNew = 42',
      '@@ -20,2 +20,2 @@',
      '-const smallOld = 77',
      '-const unclosedInPrevHunk = "unterminated',
      `+const hugeNew = "${'y'.repeat(3050)}"`,
      '@@ -40,1 +40,1 @@',
      '-const afterCapOld = 88',
      '+export function afterCap() { return 99 }',
    ].join('\n')
    const parent = document.createElement('div')
    document.body.append(parent)
    const editor = new PreviewEditor(parent, {
      text: patch, wrap: false, phrases: {}, label: 'Code', path: 'large.patch', onHighlightFailure: vi.fn(),
    })
    editors.push(editor)
    await waitFor(() => {
      expect(editor.view.dom.querySelector('.tok-function')?.textContent).toBe('afterCap')
    })
    const rows = [...editor.view.dom.querySelectorAll<HTMLElement>('.cm-line')]
    const rowContaining = (needle: string): HTMLElement => rows.find(row => row.textContent?.includes(needle))!

    const hugeOldRow = rowContaining('hugeOld')
    expect(hugeOldRow.dataset.diffLine).toBe('del')
    expect(hugeOldRow.querySelector('[data-diff-marker]')?.textContent).toBe('-')
    expect(hugeOldRow.querySelector('[class*="tok-"]')).toBeNull()

    expect(rowContaining('sharedContext').querySelector('.tok-number')?.textContent).toBe('41')
    expect(rowContaining('compactNew').querySelector('.tok-number')?.textContent).toBe('42')
    expect(rowContaining('smallOld').querySelector('.tok-number')?.textContent).toBe('77')

    const hugeNewRow = rowContaining('hugeNew')
    expect(hugeNewRow.dataset.diffLine).toBe('add')
    expect(hugeNewRow.querySelector('[data-diff-marker]')?.textContent).toBe('+')
    expect(hugeNewRow.querySelector('[class*="tok-"]')).toBeNull()

    expect(rowContaining('afterCapOld').querySelector('.tok-number')?.textContent).toBe('88')
    expect(rowContaining('afterCap()').querySelector('.tok-number')?.textContent).toBe('99')
  })
})
