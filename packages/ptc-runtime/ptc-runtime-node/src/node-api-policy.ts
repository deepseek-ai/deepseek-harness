/** Sealed global and module-loading policy when Node APIs are disabled in PTC evaluators. */

const SAFE_TIMER_GLOBALS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] as const

/**
 * Error thrown when a program attempts to load a module while `disableNodeApi` is enabled.
 * @param specifier - Import specifier requested by the program.
 * @returns Descriptive error directing the model to host-supplied bindings.
 */
export function disabledImportError(specifier: string): Error {
  return /* plain-error: guest-visible VM runtime error inside isolated worker process. */ new Error(`Module loading (import) is disabled when disableNodeApi is enabled (${specifier}); use the supplied bindings instead.`)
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
      Object.defineProperty(target, key, Object.getOwnPropertyDescriptor(globalThis, key) as PropertyDescriptor)
    }
    return
  }
  for (const key of Reflect.ownKeys(globalThis)) {
    if (key === 'global' || Object.hasOwn(realm, key)) continue
    Object.defineProperty(target, key, Object.getOwnPropertyDescriptor(globalThis, key) as PropertyDescriptor)
  }
  target.global = realm
}
