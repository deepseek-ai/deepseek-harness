/** Strict async-function-body evaluation with host bindings as parameters. */
import { isBuiltin } from 'node:module'
import { resolve } from 'node:path'
import { compileFunction, constants } from 'node:vm'
import { ModuleHooksImportLoader } from '../imports/module-hooks.ts'
import { effectiveImportHandler } from '../node-api-policy.ts'
import type { ProgramEvaluator, ProgramEvaluatorOptions } from './types.ts'

type AsyncProgram = (...args: unknown[]) => Promise<unknown>

const SHADOWED_NODE_GLOBALS = [
  'process', 'Buffer', 'setImmediate', 'clearImmediate',
  'require', 'module', 'exports', '__dirname', '__filename', 'global',
]

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function shadowParameters(globals: Record<string, unknown>, disableNodeApi: boolean): string[] {
  if (!disableNodeApi) return []
  const names = new Set(SHADOWED_NODE_GLOBALS)
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (IDENTIFIER.test(key) && key !== 'console' && key !== 'crypto' && isBuiltin(key)) names.add(key)
  }
  return [...names].filter(name => !Object.hasOwn(globals, name))
}

/**
 * Create an evaluator whose function-local declarations end with each call.
 * @param options - Runner diagnostics and optional synchronous import handling.
 * @returns Binding globals, asynchronous evaluation and resource cleanup.
 */
export function createAsyncFunctionEvaluator(options: ProgramEvaluatorOptions): ProgramEvaluator {
  const globals = Object.create(null) as Record<string, unknown>
  const handler = effectiveImportHandler(options)
  const imports = handler === undefined ? undefined : new ModuleHooksImportLoader(handler, options.disableNodeApi === true)
  let closed = false
  return {
    globals,
    evaluate(code, finish) {
      if (closed) throw new Error('PTC evaluator is closed')
      /* v8 ignore next -- The arrow supplies the intrinsic constructor and is never invoked. */
      const AsyncFunction = (async () => {}).constructor as new (...args: string[]) => AsyncProgram
      const body = `'use strict';\n${code}`
      const shadows = shadowParameters(globals, options.disableNodeApi === true)
      const parameterNames = [...Object.keys(globals), ...shadows]
      const parameterValues = [...Object.values(globals), ...shadows.map(() => undefined)]
      let fn: AsyncProgram
      if (imports === undefined) fn = new AsyncFunction(...parameterNames, body)
      else {
        const sourceUrl = imports.forFile(resolve(process.cwd(), 'ptc-program.js'))
        const factory = compileFunction('return new (async () => {}).constructor(...args)', ['args'], {
          filename: sourceUrl, importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
        }) as (args: string[]) => AsyncProgram
        // V8 caches constructor bodies across callers; each evaluator and filename needs a distinct source URL.
        fn = factory([...parameterNames, `${body}\n//# sourceURL=${sourceUrl}`])
      }
      const invoke = () => fn(...parameterValues)
      void (imports === undefined ? invoke() : imports.runScope(invoke)).then(
        (value) => { finish({ ok: true, value }) },
        (error: unknown) => { finish({ ok: false, error }) },
      )
    },
    close() { closed = true; imports?.close() },
  }
}
