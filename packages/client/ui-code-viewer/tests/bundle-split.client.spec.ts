/**
 * Built code viewer client artifacts keep CodeMirror and toolbar UI consolidated in one lazy `client.code-viewer.js`
 * chunk outside the startup bundle and split diff and language grammars into on-demand `require.async` chunks sharing
 * one `EditorState` and `EditorView` runtime.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const packageRoot = resolve(import.meta.dirname, '..')
const libDir = join(packageRoot, 'lib')
const entryPath = join(libDir, 'client.js')
const viewerPath = join(libDir, 'client.code-viewer.js')
const clientChunkPattern = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/u

interface AsyncRequest {
  readonly target: string
  readonly deps: readonly string[]
}

function parseAsyncRequests(code: string): AsyncRequest[] {
  const pattern = /\brequire\.async\(\s*(["'`])(\.\/client[^"'`/]*\.js)\1\s*(?:,\s*\{\s*deps\s*:\s*\[([^\]]*)\]\s*\}\s*)?\)/gu
  return [...code.matchAll(pattern)].map(match => ({
    target: match[2]!,
    deps: [...(match[3] ?? '').matchAll(/(["'`])(\.\/client[^"'`/]*\.js)\1/gu)].map(item => item[2]!),
  }))
}

function mapSources(path: string): string[] {
  return (JSON.parse(readFileSync(`${path}.map`, 'utf8')) as { sources: string[] }).sources
}

describe('code viewer client artifacts', () => {
  it.skipIf(!existsSync(entryPath))('consolidates the viewer core into client.code-viewer.js and splits grammars into require.async chunks', () => {
    expect(existsSync(viewerPath)).toBe(true)

    const chunkNames = readdirSync(libDir)
      .filter(name => name !== 'client.js' && name.startsWith('client.') && name.endsWith('.js'))
      .sort()
    for (const name of chunkNames) {
      expect(name).toMatch(clientChunkPattern)
    }
    expect(chunkNames).toContain('client.code-viewer.js')
    expect(chunkNames).toContain('client.diff.js')
    expect(chunkNames).toContain('client.lang-javascript.js')
    expect(chunkNames).toContain('client.lang-sql.js')
    expect(chunkNames).toContain('client.lang-vue.js')
    expect(chunkNames).toContain('client.mode-clike.js')
    expect(chunkNames).toContain('client.mode-shell.js')
    expect(chunkNames).not.toContain('client.codemirror.js')
    expect(chunkNames).not.toContain('client.codemirror-language.js')
    expect(chunkNames).not.toContain('client.lang-angular.js')
    expect(chunkNames).not.toContain('client.mode-cobol.js')

    const entry = readFileSync(entryPath, 'utf8')
    const viewer = readFileSync(viewerPath, 'utf8')
    const chunks = chunkNames.map(name => readFileSync(join(libDir, name), 'utf8'))

    expect(parseAsyncRequests(entry)).toEqual([
      { target: './client.code-viewer.js', deps: ['./client.rolldown-runtime.js'] },
    ])
    expect(entry).not.toMatch(/\brequire\((["'`])\.\/client[^"'`/]*\.js\1\)/u)

    const viewerAsyncTargets = new Set(parseAsyncRequests(viewer).map(request => request.target))
    expect(viewerAsyncTargets).toContain('./client.diff.js')
    expect(viewerAsyncTargets).toContain('./client.lang-javascript.js')
    expect(viewerAsyncTargets).toContain('./client.lang-sql.js')
    expect(viewerAsyncTargets).toContain('./client.lang-vue.js')
    expect(viewerAsyncTargets).toContain('./client.mode-clike.js')
    expect(viewerAsyncTargets).toContain('./client.mode-shell.js')
    expect(viewerAsyncTargets.size).toBe(40)

    const allScripts = [entry, ...chunks]
    expect(allScripts.reduce((sum, code) => sum + [...code.matchAll(/\bclass EditorState\b/gu)].length, 0)).toBe(1)
    expect(allScripts.reduce((sum, code) => sum + [...code.matchAll(/\bclass EditorView\b/gu)].length, 0)).toBe(1)
    expect(viewer).toContain('class EditorState')
    expect(viewer).toContain('class EditorView')

    expect(mapSources(entryPath).some(source => source.includes('/@codemirror+') || source.endsWith('/code-viewer.tsx') || source.endsWith('/editor.ts'))).toBe(false)
    const initialViewerSources = mapSources(viewerPath)
    expect(initialViewerSources.some(source => source.includes('/@codemirror+lang-'))).toBe(false)
    expect(initialViewerSources.some(source => source.includes('/@codemirror+legacy-modes@'))).toBe(false)
    expect(initialViewerSources.some(source => source.includes('/@lezer+lr@'))).toBe(false)
    expect(initialViewerSources.some(source => source.endsWith('/diff.ts'))).toBe(false)
  })
})
