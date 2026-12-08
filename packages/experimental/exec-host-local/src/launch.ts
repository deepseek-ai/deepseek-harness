/**
 * How one execution daemon starts. Its artifact runs under plain Node; its TypeScript source runs under the same Node
 * through the tsx ESM hook, which strips types and maps the repository's `paths` to `src/`, because Node's own type
 * stripping does not read that map and a workspace import would otherwise resolve through package `exports` into an
 * unbuilt `lib/`.
 *
 * @module
 */

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** File that holds the repository's `paths` map, searched upwards from a source daemon's entry. */
const PATHS_CONFIG = 'tsconfig.base.json'

/**
 * Find the `paths` map a source entry belongs to.
 * @param entry - absolute path of the TypeScript entry.
 * @returns the nearest enclosing `tsconfig.base.json`, or undefined outside a workspace that has one.
 */
function pathsConfig(entry: string): string | undefined {
  for (let directory = dirname(entry);;) {
    const candidate = join(directory, PATHS_CONFIG)
    if (existsSync(candidate)) return candidate
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

/**
 * The module a source daemon imports before its entry: it installs the tsx ESM hook with the `paths` map of the
 * workspace the entry belongs to, so every workspace import in that daemon's source graph resolves to `src/`.
 * @param entry - absolute path of the daemon's TypeScript entry.
 * @returns a `data:` module URL, or undefined when the entry is already an artifact or lies outside a workspace.
 */
export function daemonSourceHook(entry: string): string | undefined {
  if (!entry.endsWith('.ts')) return undefined
  const tsconfig = pathsConfig(entry)
  if (tsconfig === undefined) return undefined
  const registration = `import { register } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))}; `
    + `register({ tsconfig: ${JSON.stringify(tsconfig)} });`
  return `data:text/javascript,${encodeURIComponent(registration)}`
}

/**
 * Build the argv that starts one daemon entry, without its own arguments.
 * @param executable - the Node executable to start.
 * @param entry - absolute path of `daemon-entry.ts` or of the built `daemon.js`.
 * @returns the executable, the source hook when the entry is TypeScript source, and the entry.
 */
export function daemonLaunchArgv(executable: string, entry: string): string[] {
  const hook = daemonSourceHook(entry)
  return [executable, ...hook === undefined ? [] : ['--import', hook], entry]
}
