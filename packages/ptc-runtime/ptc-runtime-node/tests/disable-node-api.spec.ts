import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createProgramEvaluator } from '../src/evaluators/index.ts'
import { mountConfiguredRuntime, mountRuntime } from './setup.ts'

const MODES = [
  { label: 'per-call', config: { executionMode: 'per-call' as const }, returns: true },
  { label: 'repl', config: { executionMode: 'persistent-in-memory' as const, replScoped: false }, returns: false },
  { label: 'scoped-repl', config: { executionMode: 'persistent-in-memory' as const, replScoped: true }, returns: false },
  { label: 'vm-script (fresh)', config: { executionMode: 'vm-script' as const, scriptPersistence: false }, returns: false },
  { label: 'vm-script (persistent)', config: { executionMode: 'vm-script' as const, scriptPersistence: true }, returns: false },
] as const

describe('disableNodeApi', () => {
  it('defaults to false and allows Node APIs when omitted', async () => {
    const { runtime } = await mountConfiguredRuntime(new Context(), {})
    expect(runtime.executionInstructions).toContain('process.cwd()')
    const result = await runtime.run(runtime.resolve({
      program: 'const path = await import("node:path"); [typeof process, typeof Buffer, path.basename("/a/b")]',
      bindings: [],
    }))
    expect(result.error).toBeUndefined()
    expect(result.value).toEqual(['object', 'function', 'b'])
  })

  it.each(MODES)('updates executionInstructions in $label when disableNodeApi is true', async ({ config }) => {
    const { runtime } = await mountRuntime(new Context(), { ...config, disableNodeApi: true })
    expect(runtime.executionInstructions).not.toContain('Direct filesystem access')
    expect(runtime.executionInstructions).not.toContain('process.env')
    expect(runtime.executionInstructions).not.toContain('Node APIs are available')
    expect(runtime.executionInstructions).toMatch(/Node (APIs|built-in modules).*unavailable/)
  })

  it.each(MODES)('hides Node globals and preserves JS/Web globals and bindings in $label', async ({ config, returns }) => {
    const { runtime } = await mountRuntime(new Context(), { ...config, disableNodeApi: true })
    const prefix = returns ? 'return ' : ''
    const result = await runtime.run(runtime.resolve({
      program: `${prefix}(await (async () => {
        const echoed = await tools.echo({ text: 'ok' });
        inspect('seen', echoed);
        return {
          process: typeof process,
          globalProcess: typeof globalThis.process,
          buffer: typeof Buffer,
          require: typeof require,
          module: typeof module,
          setImmediate: typeof setImmediate,
          global: typeof global,
          fs: typeof fs,
          childProcess: typeof child_process,
          promise: typeof Promise,
          url: new URL('https://example.com/a').pathname,
          encoded: new TextEncoder().encode('ab').length,
          echoed,
        };
      })())`,
      bindings: [{
        global: 'tools',
        functions: { echo: async args => args as { text: string } },
      }],
    }))
    expect(result.error).toBeUndefined()
    expect(result.value).toEqual({
      process: 'undefined',
      globalProcess: 'undefined',
      buffer: 'undefined',
      require: 'undefined',
      module: 'undefined',
      setImmediate: 'undefined',
      global: 'undefined',
      fs: 'undefined',
      childProcess: 'undefined',
      promise: 'function',
      url: '/a',
      encoded: 2,
      echoed: { text: 'ok' },
    })
    expect(result.output).toEqual([{ type: 'text', text: "seen { text: 'ok' }\n" }])
  })

  it.each(MODES)('blocks direct Node built-in and data URL imports in $label', async ({ config }) => {
    const { runtime } = await mountRuntime(new Context(), { ...config, disableNodeApi: true })
    for (const specifier of ['node:fs', 'fs', 'node:process', 'data:text/javascript,export default 1']) {
      const result = await runtime.run(runtime.resolve({
        program: `await import(${JSON.stringify(specifier)})`,
        bindings: [],
      }))
      expect(result.error?.kind).toBe('exception')
      expect(result.error?.message).toContain(`Node API imports are disabled: ${specifier}`)
    }
  })

  it.each(MODES)('blocks transitive Node built-in imports from local ESM files in $label', async ({ config }) => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-ptc-no-node-'))
    onTestFinished(async () => { await rm(directory, { recursive: true, force: true }) })
    const helperPath = join(directory, 'helper.mjs')
    await writeFile(helperPath, 'export const load = () => import("node:fs");\n')
    const { runtime } = await mountRuntime(new Context(), { ...config, disableNodeApi: true }, { workspaceRoot: directory })
    const result = await runtime.run(runtime.resolve({
      program: `const helper = await import(${JSON.stringify(pathToFileURL(helperPath).href)}); await helper.load()`,
      bindings: [],
    }))
    expect(result.error?.kind).toBe('exception')
    expect(result.error?.message).toContain('Node API imports are disabled: node:fs')
  })

  it.each(['function-body', 'repl'] as const)('blocks redirected Node imports in %s evaluator', async (format) => {
    const result = await new Promise<{ ok: boolean; error?: unknown }>((resolve) => {
      const evaluator = createProgramEvaluator(
        format,
        (message) => { resolve({ ok: false, error: message }) },
        () => ({ type: 'redirect', specifier: 'node:fs' }),
        true,
      )
      onTestFinished(() => { evaluator.close() })
      evaluator.evaluate(`${format === 'function-body' ? 'return ' : ''}await import('virtual:fs')`, resolve)
    })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toContain('Node API imports are disabled: node:fs')
  })

  it('retains non-Node state across calls in scoped-repl when disableNodeApi is true', async () => {
    const { runtime } = await mountRuntime(new Context(), { executionMode: 'persistent-in-memory', replScoped: true, disableNodeApi: true })
    const owner = {}
    const first = await runtime.run(runtime.resolve({ program: 'const count = 41', bindings: [], stateOwner: owner }))
    expect(first.error).toBeUndefined()
    const second = await runtime.run(runtime.resolve({ program: 'count + 1', bindings: [], stateOwner: owner }))
    expect(second.error).toBeUndefined()
    expect(second.value).toBe(42)
  })
})
