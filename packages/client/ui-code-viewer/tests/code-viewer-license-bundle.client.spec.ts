/**
 * Published code viewer chunk retains bundled license notices, keeps CodeMirror out of the startup client bundle, and
 * bundles only the `@codemirror/language-data` grammars that a code-highlight suffix selects.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const packageRoot = resolve(import.meta.dirname, '..')
const bundlePath = join(packageRoot, 'lib/client.js')
const editorChunkPath = join(packageRoot, 'lib/client.editor.js')
const require = createRequire(import.meta.url)

function run(command: string, args: string[], cwd: string, timeout: number): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout })
  expect(result.error).toBeUndefined()
  expect(result.signal, result.stderr).toBeNull()
  expect(result.status, result.stderr).toBe(0)
  return result.stdout
}

function runPnpm(args: string[], cwd: string, timeout: number): string {
  const entrypoint = process.env.npm_execpath
  if (entrypoint === undefined || entrypoint === '') {
    if (process.platform === 'win32') throw new Error('npm_execpath is required to run pnpm on Windows')
    return run('pnpm', args, cwd, timeout)
  }
  return /\.[cm]?js$/iu.test(entrypoint)
    ? run(process.execPath, [entrypoint, ...args], cwd, timeout)
    : run(entrypoint, args, cwd, timeout)
}

describe('published code viewer licenses', () => {
  it.skipIf(!existsSync(bundlePath))('keeps bundled licenses and selected grammars in the packed lazy editor chunk', ({ task }) => {
    expect(existsSync(editorChunkPath)).toBe(true)
    const output = mkdtempSync(join(tmpdir(), 'dsh-code-viewer-pack-'))
    try {
      const packed = JSON.parse(runPnpm([
        'pack', '--json', '--pack-destination', output,
      ], packageRoot, task.timeout)) as { filename: string; files: { path: string }[] }
      expect(packed.files.map(file => file.path)).toContain('lib/client.js')
      expect(packed.files.map(file => file.path)).toContain('lib/client.editor.js')

      const client = run('tar', ['-xOf', resolve(packageRoot, packed.filename), 'package/lib/client.js'], packageRoot, task.timeout)
      const code = run('tar', ['-xOf', resolve(packageRoot, packed.filename), 'package/lib/client.editor.js'], packageRoot, task.timeout)
      expect([...client.matchAll(/require\.async\((["'`])(\.\/client[^"'`/]*\.js)\1\)/gu)].map(match => match[2]))
        .toEqual(['./client.editor.js'])
      expect(client).not.toMatch(/\brequire\((["'`])\.\/client[^"'`/]*\.js\1\)/u)
      expect(code).not.toMatch(/\brequire(?:\.async)?\((["'`])\.\/client[^"'`/]*\.js\1\)/u)
      expect(code).toContain('//! Bundled code editor license notices')
      const grammarRequire = createRequire(require.resolve('@codemirror/language-data'))
      for (const dependency of [
        '@codemirror/commands', '@codemirror/language', '@codemirror/language-data',
        '@codemirror/search', '@codemirror/state', '@codemirror/theme-one-dark', '@codemirror/view',
        '@lezer/highlight', '@codemirror/lang-vue', '@codemirror/legacy-modes/mode/clike',
      ]) {
        const resolver = dependency === '@codemirror/lang-vue' || dependency.startsWith('@codemirror/legacy-modes/') ? grammarRequire : require
        const root = dirname(dirname(resolver.resolve(dependency)))
        const license = readFileSync(join(root, 'LICENSE'), 'utf8').trimEnd()
        expect(code, dependency).toContain(license.split('\n').map(line => `// ${line}`).join('\n'))
      }
      expect(client).not.toContain('class EditorView')
      expect(code).toContain('class EditorView')
      expect([...code.matchAll(/\bclass EditorState\b/gu)]).toHaveLength(1)
      const codeMap = run('tar', ['-xOf', resolve(packageRoot, packed.filename), 'package/lib/client.editor.js.map'], packageRoot, task.timeout)
      const { sources } = JSON.parse(codeMap) as { sources: string[] }
      const bundled = (module: string): boolean => sources.some(source => source.endsWith(`/node_modules/@codemirror/${module}`))
      // The .sql suffix selects SQL, whose loader imports its grammar through a helper that every SQL dialect shares.
      expect(bundled('lang-sql/dist/index.js')).toBe(true)
      expect(bundled('lang-angular/dist/index.js')).toBe(false)
      expect(bundled('legacy-modes/mode/cobol.js')).toBe(false)
      expect(code).toContain('ui-code-viewer: this grammar is not bundled')
      let sourceInitialized = false
      runInNewContext(code, { window: { __ModuleLoader__: { load: (registration: {
        factory: (resolve: (specifier: string) => unknown) => { PreviewEditor: unknown }
      }) => {
        const loaded = registration.factory((specifier) => {
          if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') return {}
          throw new Error(`Unexpected browser dependency: ${specifier}`)
        })
        expect(typeof loaded.PreviewEditor).toBe('function')
        sourceInitialized = true
      } } } })
      expect(sourceInitialized).toBe(true)
    } finally {
      rmSync(output, { recursive: true, force: true })
    }
  })
})
