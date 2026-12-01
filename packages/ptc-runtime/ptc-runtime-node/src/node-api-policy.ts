/** Sealed global and module-loading policy when Node APIs are disabled in PTC evaluators. */
import { createContext, Script } from 'node:vm'
import type { ProgramEvaluatorOptions, ProgramImportHandler } from './evaluators/types.ts'

const SAFE_TIMER_GLOBALS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] as const
const SAFE_TIMER_SET = new Set<PropertyKey>(SAFE_TIMER_GLOBALS)
const DEFAULT_IMPORT_HANDLER: ProgramImportHandler = () => ({ type: 'default' })

/**
 * Return the configured import handler, or a pass-through handler when `disableNodeApi` requires import interception.
 * @param options - Evaluator options.
 * @returns Handler to pass to an import loader, or undefined when native loading is allowed.
 */
export function effectiveImportHandler(options: Pick<ProgramEvaluatorOptions, 'importHandler' | 'disableNodeApi'>): ProgramImportHandler | undefined {
  return options.importHandler ?? (options.disableNodeApi ? DEFAULT_IMPORT_HANDLER : undefined)
}

/**
 * Error thrown when a program attempts to load a module while `disableNodeApi` is enabled.
 * @param specifier - Import specifier requested by the program.
 * @returns Descriptive error directing the model to host-supplied bindings.
 */
export function disabledImportError(specifier: string): Error {
  return new Error(`Module loading (import) is disabled when disableNodeApi is enabled (${specifier}); use the supplied bindings instead.`)
}

/**
 * Copy host globals into a VM context sandbox, or restrict to standard ECMAScript built-ins and timers when `disableNodeApi` is true.
 * @param target - Sandbox object backing the VM context.
 * @param realm - Context's own `globalThis` object.
 * @param disableNodeApi - When true, expose only ECMAScript built-ins and standard timers
 * (`setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`).
 */
export function populateContextGlobals(target: Record<string, unknown>, realm: object, disableNodeApi: boolean): void {
  if (disableNodeApi) {
    for (const key of SAFE_TIMER_GLOBALS) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
      if (descriptor !== undefined) Object.defineProperty(target, key, descriptor)
    }
    return
  }
  for (const key of Reflect.ownKeys(globalThis)) {
    if (key === 'global' || Object.hasOwn(realm, key)) continue
    Object.defineProperty(target, key, Object.getOwnPropertyDescriptor(globalThis, key) as PropertyDescriptor)
  }
  target.global = realm
}

/**
 * Strip Node and host-specific globals from a `node:repl` context, retaining only ECMAScript built-ins, timers, and REPL slots.
 * @param context - `repl.context` object created by `node:repl`.
 */
export function stripReplNodeGlobals(context: Record<string, unknown>): void {
  const baseline = new Script('globalThis').runInContext(createContext(Object.create(null) as Record<string, unknown>)) as object
  for (const key of Reflect.ownKeys(context)) {
    if (Object.hasOwn(baseline, key) || SAFE_TIMER_SET.has(key)) continue
    Reflect.deleteProperty(context, key)
  }
}
