import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex, PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createProgramEvaluator } from '../src/evaluators/index.ts'
import { decodePtcJsonWire, encodePtcJsonWire } from '../src/json-wire.ts'
import { runNodeMain, type ProgramProcess } from '../src/process.ts'
import type { HostMethods, ProgramMethods } from '../src/protocol.ts'
import { createProcessRpc } from '../src/rpc.ts'
import { mountConfiguredRuntime, mountRuntime } from './setup.ts'

const MODES = [
  { label: 'repl', config: { executionMode: 'persistent-in-memory' as const, replScoped: false }, blocksCodeGen: false },
  { label: 'scoped-repl', config: { executionMode: 'persistent-in-memory' as const, replScoped: true }, blocksCodeGen: true },
  { label: 'vm-script (fresh)', config: { executionMode: 'vm-script' as const, scriptPersistence: false }, blocksCodeGen: true },
  { label: 'vm-script (persistent)', config: { executionMode: 'vm-script' as const, scriptPersistence: true }, blocksCodeGen: true },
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

  it('rejects disableNodeApi with executionMode: per-call at load', async () => {
    await expect(mountRuntime(new Context(), { executionMode: 'per-call', disableNodeApi: true }))
      .rejects.toThrow('ptc-runtime-node: disableNodeApi is not supported with executionMode: per-call')
  })

  it.each(MODES)('updates executionInstructions in $label when disableNodeApi is true', async ({ config }) => {
    const { runtime } = await mountRuntime(new Context(), { ...config, disableNodeApi: true })
    expect(runtime.executionInstructions).not.toContain('Direct filesystem access')
    expect(runtime.executionInstructions).not.toContain('process.env')
    expect(runtime.executionInstructions).not.toContain('Node APIs are available')
    expect(runtime.executionInstructions).toContain('Module loading (import, require, and module)')
    expect(runtime.executionInstructions).toContain('Web/network APIs (including fetch)')
  })

  it.each(MODES)('exposes only ECMAScript built-ins, timers, and bindings in $label', async ({ config }) => {
    const { runtime } = await mountRuntime(new Context(), { ...config, disableNodeApi: true })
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

  it.each(MODES)('blocks module imports (Node built-ins, data URLs, and local files) in $label', async ({ config }) => {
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

  it.each(MODES.filter(mode => mode.blocksCodeGen))('disallows string code generation in $label when disableNodeApi is true', async ({ config }) => {
    const { runtime } = await mountRuntime(new Context(), { ...config, disableNodeApi: true })
    const result = await runtime.run(runtime.resolve({
      program: 'new Function("return 1")()',
      bindings: [],
    }))
    expect(result.error?.kind).toBe('exception')
    expect(result.error?.message).toContain('Code generation from strings disallowed for this context')
  })

  it('blocks redirected imports in repl evaluator while allowing runner modules', async () => {
    const redirected = await new Promise<{ ok: boolean; error?: unknown }>((resolve) => {
      const evaluator = createProgramEvaluator(
        'repl',
        (message) => { resolve({ ok: false, error: message }) },
        () => ({ type: 'redirect', specifier: 'node:fs' }),
        true,
      )
      onTestFinished(() => { evaluator.close() })
      evaluator.evaluate("await import('virtual:fs')", resolve)
    })
    expect(redirected.ok).toBe(false)
    expect(String(redirected.error)).toContain('Module loading (import) is disabled when disableNodeApi is enabled (node:fs)')

    const provided = await new Promise<{ ok: boolean; value?: unknown }>((resolve) => {
      const evaluator = createProgramEvaluator(
        'repl',
        () => {},
        () => ({ type: 'module', exports: { answer: 42 } }),
        true,
      )
      onTestFinished(() => { evaluator.close() })
      evaluator.evaluate("(await import('runner:answer')).answer", resolve)
    })
    expect(provided).toEqual({ ok: true, value: 42 })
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

  it('enforces disableNodeApi in-process for repl and runNodeMain', async () => {
    const replDefault = await new Promise<{ ok: boolean; error?: unknown }>((resolve) => {
      const evaluator = createProgramEvaluator(
        'repl',
        (message) => { resolve({ ok: false, error: message }) },
        undefined,
        true,
      )
      onTestFinished(() => { evaluator.close() })
      evaluator.evaluate("await import('node:fs')", resolve)
    })
    expect(replDefault.ok).toBe(false)
    expect(String(replDefault.error)).toContain('Module loading (import) is disabled when disableNodeApi is enabled (node:fs)')

    const first = new PassThrough()
    const second = new PassThrough()
    const child = Duplex.from({ readable: first, writable: second })
    const host = Duplex.from({ readable: second, writable: first })
    child.on('error', () => {})
    host.on('error', () => {})
    const state: ProgramProcess = {
      env: {}, stdout: { write: () => true }, stderr: { write: () => true }, exitCode: undefined, chdir: () => {},
    }
    const ready = Promise.withResolvers<undefined>()
    const methods: HostMethods = {
      ready: () => { ready.resolve(undefined) },
      initialized: async () => {},
      invoke: async () => ({ value: encodePtcJsonWire(null) }),
      log: () => {},
      image: () => {},
      outputLimit: () => {},
    }
    const peer = createProcessRpc<ProgramMethods, HostMethods>(host, 4096, methods, [], () => {})
    const main = runNodeMain(child, 4096, state)
    onTestFinished(async () => { peer.$close(); child.destroy(); host.destroy(); await main })
    await ready.promise
    const runResult = await peer.run('/', {
      code: 'typeof process',
      programFormat: 'repl',
      namespaces: [],
      maxOutputBytes: 1024,
      retainsState: false,
      disableNodeApi: true,
    })
    expect(runResult.error).toBeUndefined()
    expect(decodePtcJsonWire(runResult.value)).toBe('undefined')
  })
})
