/** VM Script evaluation with Node globals and retained Script-scope declarations. */
import { resolve } from 'node:path'
import { constants, createContext, Script, type Context, type ScriptOptions } from 'node:vm'
import { VmModuleImportLoader } from '../imports/vm-modules.ts'
import { populateContextGlobals } from '../node-api-policy.ts'
import { processTopLevelAwait } from './vm-script-await.ts'
import type { ProgramEvaluator, ProgramEvaluatorOptions } from './types.ts'

/**
 * Create a VM context supporting Script completion values and top-level await.
 * @param options - Runner diagnostics and optional import handling.
 * @returns Retained globals, asynchronous evaluation and resource cleanup.
 */
export function createVmScriptEvaluator(options: ProgramEvaluatorOptions): ProgramEvaluator {
  const disableNodeApi = options.disableNodeApi === true
  const context = createScriptContext(disableNodeApi)
  const imports = options.importHandler === undefined && !disableNodeApi
    ? undefined
    : new VmModuleImportLoader(options.importHandler ?? (() => ({ type: 'default' })), context, disableNodeApi)
  return {
    globals: context,
    evaluate(code, finish) {
      void evaluateScript(code, context, imports).then(
        (value) => { finish({ ok: true, value }) },
        (error: unknown) => { finish({ ok: false, error }) },
      )
    },
    close() { imports?.close() },
  }
}

/**
 * Create an independent program context with Node or filtered globals.
 * @param disableNodeApi - When true, omit Node-specific globals and the `global` alias.
 * @returns A context reusable for sequential evaluations.
 */
function createScriptContext(disableNodeApi: boolean): Context {
  const globals = Object.create(null) as Record<string, unknown>
  const context = createContext(globals, disableNodeApi ? { codeGeneration: { strings: false, wasm: false } } : {})
  const realm = new Script('globalThis').runInContext(context) as Record<string, unknown>
  populateContextGlobals(globals, realm, disableNodeApi)
  return context
}

/**
 * Evaluate a script, lowering top-level await while retaining Script-scope declarations.
 * @param code - Type-stripped JavaScript; top-level return is not supported.
 * @param context - Program globals and declarations retained between evaluations.
 * @param imports - Runner-local import handling, or undefined for Node's default loader.
 * @returns The script completion value after Promise settlement.
 */
async function evaluateScript(code: string, context: Context, imports: VmModuleImportLoader | undefined): Promise<unknown> {
  const filename = resolve(process.cwd(), 'ptc-program.js')
  const options: ScriptOptions = {
    filename,
    importModuleDynamically: imports === undefined ? constants.USE_MAIN_CONTEXT_DEFAULT_LOADER : imports.forFile(filename),
  }
  const compiled = compileScript(code, options)
  const value: unknown = await compiled.script.runInContext(context)
  // Node's transform boxes the last expression; the PTC caller also awaits that expression.
  return compiled.transformed ? await (value as { value: unknown } | undefined)?.value : value
}

/** Detect top-level await before native compilation can interpret await as an identifier. */
function compileScript(code: string, options: ScriptOptions): { script: Script; transformed: boolean } {
  try {
    let transformed: string | null = null
    if (code.includes('await')) {
      // Complete submissions need no REPL continuation; the newline terminates trailing comments.
      const source = code.startsWith('#!') ? `//${code.slice(2)}` : code
      transformed = processTopLevelAwait(`${source}\n`)
    }
    return { script: new Script(transformed ?? code, options), transformed: transformed !== null }
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      // V8 places the source location and caret before the error heading and its compiler frames.
      const heading = `${error.name}: ${error.message}`
      const stack = error.stack ?? ''
      const headingStart = stack.indexOf(`\n${heading}`)
      error.stack = headingStart < 0 ? heading : stack.slice(0, headingStart + heading.length + 1)
    }
    throw error
  }
}
