/** Check runtime-only dependencies and registry discovery without evaluating consumer modules. */
import { resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { gatesForMode } from './run-gates.ts'
import { checkEnvironmentFunctions } from './verify-environment-functions.ts'

const root = resolve(import.meta.dirname, 'fixtures')
const owner = 'packages/experimental/environment/src/index.ts'
const worker = 'packages/experimental/environment/src/worker-loop.ts'
const consumer = 'packages/tools/example/src/index.ts'

function check(body: string, helpers = ''): ReturnType<typeof checkEnvironmentFunctions> {
  const fixturePath = (file: string): string => file.replaceAll('\\', '/')
  const files = new Map([
    [owner, `export class EnvironmentRegistry { define(fn: unknown, options?: unknown): void {} }
      declare global { interface Context { environments: EnvironmentRegistry } }`],
    [worker, 'vm.createContext({ Buffer, TextEncoder, setTimeout: wrappedTimeout })'],
    [consumer, `import { EnvironmentRegistry } from 'registry'
      declare const ctx: Context
      const registry = new EnvironmentRegistry()
      ${body}`],
    ['helpers.ts', helpers],
  ].map(([file, text]) => [fixturePath(resolve(root, file ?? '')), text ?? '']))
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true, strict: true, types: [], paths: { registry: [resolve(root, owner)], helpers: [resolve(root, 'helpers.ts')] },
  }
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    directoryExists: directory => [...files.keys()].some(file => file.startsWith(`${fixturePath(directory)}/`)),
    fileExists: file => files.has(fixturePath(file)),
    readFile: file => files.get(fixturePath(file)),
    getSourceFile: (file, version) => {
      const text = files.get(fixturePath(file))
      return text === undefined ? undefined : ts.createSourceFile(file, text, version, true)
    },
  }
  return checkEnvironmentFunctions(ts.createProgram([...files.keys()], options, host), root)
}

describe('verify-environment-functions', () => {
  it('checks inline and imported implementations, not host result validators or handlers', () => {
    const result = check(`
      import { encode as send, type Input } from 'helpers'
      const host = 'handler state'
      registry.define(send, { handlers: { speak: () => host } })
      ctx.environments['define'](({ input }: Input, env) => {
        const host = input.length
        const send = () => ({ host, value: Buffer.from(input), extras: new Set() })
        return env.origin.speak(send())
      })
      const unrelated = { define: (fn: unknown) => fn }
      unrelated.define(() => host)
    `, `
      export interface Input { input: string }
      export function encode(input: Input): Uint8Array
      export function encode(input: Input) { return new TextEncoder().encode(input.input) }
    `)
    expect(result).toEqual({ definitions: 2, problems: [] })
  })

  it('reports captures in defaults, nested functions, shorthand properties and computed keys', () => {
    const result = check(`
      import { imported } from 'helpers'
      const outer = 'origin', key = 'key'
      const remote = (value = outer) => {
        function nested() { return { imported, [key]: value } }
        return nested()
      }
      registry.define(remote)
    `, 'export const imported = "import"')
    expect(result.problems).toEqual([
      expect.stringContaining("'outer'"), expect.stringContaining("'imported'"), expect.stringContaining("'key'"),
    ])
    expect(result.problems[0]).toMatch(/packages\/tools\/example\/src\/index\.ts:\d+:\d+:.*defined at /u)
  })

  it('rejects names and imports not provided by the worker', () => {
    const result = check(`
      registry.define(() => [typeof process, require('path'), fetch('none'), globalThis.process, globalThis['fetch']])
      registry.define(() => { const { navigator } = globalThis; return navigator.language })
      registry.define(() => import('path'))
      registry.define(() => import.meta.url)
    `)
    expect(result.problems).toEqual(expect.arrayContaining([
      expect.stringContaining("'process'"), expect.stringContaining("'require'"), expect.stringContaining("'fetch'"),
      expect.stringContaining('process does not name a declared worker global'),
      expect.stringContaining("globalThis['fetch'] does not name a declared worker global"),
      expect.stringContaining('navigator does not name a declared worker global'),
      expect.stringContaining('dynamic import is not available'),
      expect.stringContaining('cannot be compiled by the worker'),
    ]))
  })

  it('accepts statically resolved methods and valid computed worker global reads', () => {
    const result = check(`
      import { runnerMethod } from 'helpers'
      const read = registry[runnerMethod](() => {
        const keys: ('Math' | 'Date')[] = ['Math', 'Date']
        return keys.map(key => typeof globalThis[key]).join(',')
      })
    `, 'export const runnerMethod = "define"')
    expect(result).toEqual({ definitions: 1, problems: [] })
  })

  it('checks callbacks when the registry or the call is optional', () => {
    const result = check(`
      declare const maybeRegistry: EnvironmentRegistry | undefined
      const host = 'origin'
      maybeRegistry?.define(() => host)
      maybeRegistry?.['define']?.(() => host + '!')
      const facade: { define(fn: () => string): void } | undefined = maybeRegistry
      facade?.define(() => host)
    `)
    expect(result.definitions).toBe(3)
    expect(result.problems).toEqual([
      expect.stringContaining("'host' is not in the function or its worker globals"),
      expect.stringContaining("'host' is not in the function or its worker globals"),
      expect.stringContaining("'host' is not in the function or its worker globals"),
    ])
  })

  it('follows a constant receiver whose annotation hides the original signature', () => {
    const result = check(`
      const host = 'origin'
      const facade: { define(fn: () => string): void } = registry
      facade.define(() => host)
    `)
    expect(result.definitions).toBe(1)
    expect(result.problems).toEqual([expect.stringContaining("'host' is not in the function or its worker globals")])
  })

  it('rejects runtime-selected and method-syntax functions rather than skipping them', () => {
    const result = check(`
      declare function makeCallback(): () => number
      const methods = { callback() { return 1 } }
      registry.define(makeCallback())
      ctx.environments.define(methods.callback)
      registry.define((() => 1).bind(null))
    `)
    expect(result.definitions).toBe(3)
    expect(result.problems).toHaveLength(3)
    expect(result.problems.every(problem => problem.includes('statically resolvable named function'))).toBe(true)
  })

  it('distinguishes worker globals from same-named host bindings and lexical this', () => {
    const result = check(`
      import { Buffer } from 'helpers'
      const Math = { value: 1 }
      registry.define(() => ({ Math, buf: Buffer.from('host') }))
      class Host {
        install() { registry.define(() => () => this) }
        computed() { registry.define(() => class C { [this.name]() {} }) }
      }
      registry.define(({ Buffer: local }: { Buffer: string }) => {
        const Math = { value: local }
        return Math.value
      })
    `, 'export const Buffer = { from: (value: string) => value }')
    expect(result.problems).toEqual([
      expect.stringContaining("'Math' captures a host binding"),
      expect.stringContaining("'Buffer' captures a host binding"),
      expect.stringContaining("'this' captures a host binding"),
      expect.stringContaining("'this' captures a host binding"),
    ])
  })

  it('rejects indirect calls through the definition method', () => {
    const result = check(`
      registry.define.call(registry, () => 1)
      const { define: alias } = registry
      const bound = registry.define.bind(registry)
      const direct = (ctx.environments['define'])(() => 1)
    `)
    expect(result.definitions).toBe(1)
    expect(result.problems).toHaveLength(3)
    expect(result.problems.every(problem => problem.includes('call EnvironmentRegistry.define directly'))).toBe(true)
  })

  it('runs in the CI static aggregate and local hygiene', () => {
    for (const mode of ['ci-static', 'hygiene'] as const) {
      expect(gatesForMode(mode)).toContainEqual(expect.objectContaining({ id: 'environment-functions' }))
    }
  })
})
