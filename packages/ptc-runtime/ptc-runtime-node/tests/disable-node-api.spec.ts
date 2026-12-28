import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import { mountConfiguredRuntime, mountRuntime } from './setup.ts'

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

  it('updates executionInstructions in scoped-repl when disableNodeApi is true', async () => {
    const { runtime } = await mountRuntime(new Context(), { disableNodeApi: true })
    expect(runtime.executionInstructions).not.toContain('Direct filesystem access')
    expect(runtime.executionInstructions).not.toContain('process.env')
    expect(runtime.executionInstructions).not.toContain('Node APIs are available')
    expect(runtime.executionInstructions).toContain('Module loading (import, require, and module)')
    expect(runtime.executionInstructions).toContain('Web/network APIs (including fetch)')
  })

  it('exposes only ECMAScript built-ins, timers, and bindings in scoped-repl', async () => {
    const { runtime } = await mountRuntime(new Context(), { disableNodeApi: true })
    const result = await runtime.run(runtime.resolve({
      program: `(await (async () => {
        const echoed = await tools.echo({ text: 'ok' });
        await new Promise(resolve => setTimeout(resolve, 1));
        console.log('console-ok');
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
          fetch: typeof fetch,
          url: typeof URL,
          textEncoder: typeof TextEncoder,
          promise: typeof Promise,
          setTimeout: typeof setTimeout,
          json: JSON.stringify([1, 2]),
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
      fetch: 'undefined',
      url: 'undefined',
      textEncoder: 'undefined',
      promise: 'function',
      setTimeout: 'function',
      json: '[1,2]',
      echoed: { text: 'ok' },
    })
    expect(result.output).toEqual([
      { type: 'text', text: 'console-ok\n' },
      { type: 'text', text: "seen { text: 'ok' }\n" },
    ])
  })

  it('blocks module imports (Node built-ins, data URLs, and local files) in scoped-repl', async () => {
    const config = {}
    const directory = await mkdtemp(join(tmpdir(), 'dsh-ptc-no-node-'))
    onTestFinished(async () => { await rm(directory, { recursive: true, force: true }) })
    const helperPath = join(directory, 'helper.mjs')
    await writeFile(helperPath, 'export const env = process.env;\n')
    const { runtime } = await mountRuntime(new Context(), { ...config, disableNodeApi: true }, { workspaceRoot: directory })
    for (const specifier of ['node:fs', 'fs', 'node:process', 'data:text/javascript,export default 1', pathToFileURL(helperPath).href]) {
      const result = await runtime.run(runtime.resolve({
        program: `await import(${JSON.stringify(specifier)})`,
        bindings: [],
      }))
      expect(result.error?.kind).toBe('exception')
      expect(result.error?.message).toContain(`Module loading (import) is disabled when disableNodeApi is enabled (${specifier})`)
    }
  })

  it('disallows string code generation in scoped-repl when disableNodeApi is true', async () => {
    const { runtime } = await mountRuntime(new Context(), { disableNodeApi: true })
    const result = await runtime.run(runtime.resolve({
      program: 'new Function("return 1")()',
      bindings: [],
    }))
    expect(result.error?.kind).toBe('exception')
    expect(result.error?.message).toContain('Code generation from strings disallowed for this context')
  })

  it('retains non-Node state across calls in scoped-repl when disableNodeApi is true', async () => {
    const { runtime } = await mountRuntime(new Context(), { disableNodeApi: true })
    const owner = {}
    const first = await runtime.run(runtime.resolve({ program: 'const count = 41', bindings: [], stateOwner: owner }))
    expect(first.error).toBeUndefined()
    const second = await runtime.run(runtime.resolve({ program: 'count + 1', bindings: [], stateOwner: owner }))
    expect(second.error).toBeUndefined()
    expect(second.value).toBe(42)
  })
})
