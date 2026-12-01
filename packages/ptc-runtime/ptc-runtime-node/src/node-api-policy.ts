/** Node-specific global and built-in module restrictions for PTC evaluators. */
import { isBuiltin } from 'node:module'

const NODE_SPECIFIC_GLOBALS = new Set([
  'process',
  'Buffer',
  'setImmediate',
  'clearImmediate',
  'require',
  'module',
  'exports',
  '__dirname',
  '__filename',
  'global',
])

const ALLOWED_BUILTIN_NAMED_GLOBALS = new Set(['console', 'crypto'])

/**
 * Report whether a global property name exposes Node-specific APIs rather than standard ECMAScript or Web globals.
 * @param key - Global property key to inspect.
 * @returns True when the key should be omitted when Node APIs are disabled.
 */
export function isNodeGlobalName(key: PropertyKey): boolean {
  if (typeof key !== 'string') return false
  if (NODE_SPECIFIC_GLOBALS.has(key)) return true
  return isBuiltin(key) && !ALLOWED_BUILTIN_NAMED_GLOBALS.has(key)
}

/**
 * Report whether an import specifier targets a Node built-in module or an inline data URL that could bypass module hooks.
 * @param specifier - Raw import specifier or resolved URL.
 * @returns True when the import must be rejected while Node APIs are disabled.
 */
export function isForbiddenNodeImport(specifier: string): boolean {
  const normalized = specifier.trim().toLowerCase()
  if (normalized.startsWith('node:') || normalized.startsWith('data:')) return true
  return isBuiltin(specifier)
}

/**
 * Copy host globals into a VM context sandbox, optionally excluding Node-specific globals.
 * @param target - Sandbox object backing the VM context.
 * @param realm - Context's own `globalThis` object.
 * @param disableNodeApi - When true, omit Node-specific globals and the `global` alias.
 */
export function populateContextGlobals(target: Record<string, unknown>, realm: object, disableNodeApi: boolean): void {
  for (const key of Reflect.ownKeys(globalThis)) {
    if (Object.hasOwn(realm, key)) continue
    if (disableNodeApi ? isNodeGlobalName(key) : key === 'global') continue
    Object.defineProperty(target, key, Object.getOwnPropertyDescriptor(globalThis, key) as PropertyDescriptor)
  }
  if (!disableNodeApi) target.global = realm
}
