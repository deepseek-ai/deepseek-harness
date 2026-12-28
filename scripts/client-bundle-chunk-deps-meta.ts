/**
 * Shared fixture metadata and emitted-artifact inspection helpers for the split
 * Host build and Client runtime chunk-dependency test suites.
 * Imports only Node built-ins so both `tsconfig.host.json` and `tsconfig.client.json`
 * can load it without crossing compiler faces.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { runInNewContext } from 'node:vm'

/** Package name of the chunk-dependency fixture. */
export const PACKAGE = '@deepseek-ai/dsh-client-chunk-fixture'

/** Chunk group behind each lazy import, without the chunks the entry file carries. */
export const LAZY = {
  a: { file: 'client.a.js', hint: ['./client.deep.js', './client.common.js'], exports: { a: ['a', 'shared', ['common', 'deep']] } },
  b: { file: 'client.b.js', hint: ['./client.deep.js', './client.common.js'], exports: { b: ['b', ['common', 'deep'], 'cjs-b'] } },
  c: { file: 'client.c.js', hint: ['./client.deep.js'], exports: { c: ['c', 'deep'] } },
} as const

/** Package name of the `provides` supplier fixture. */
export const PROVIDER = '@deepseek-ai/dsh-client-provider-fixture'
/** Package name of the `provides` consumer fixture. */
export const CONSUMER = '@deepseek-ai/dsh-client-consumer-fixture'

/** Provided module ids of the provider fixture with the source file that re-exports each, as the option maps them. */
export const PROVIDED = {
  'cjs-lib': 'src/client/cjs-lib.ts',
  'cjs-lib/extra': 'src/client/cjs-lib-extra.ts',
  'cjs-dom': 'src/client/cjs-dom.ts',
  '@fixture/esm-lib': 'src/client/fixture-esm-lib.ts',
} as const

/** Chunk file of each provided id: the source file's base name under the package's chunk prefix. */
export const PROVIDED_CHUNKS = Object.fromEntries(
  Object.entries(PROVIDED).map(([id, file]) => [id, `client.${basename(file, '.ts')}.js`]),
) as Readonly<Record<keyof typeof PROVIDED, string>>

/**
 * Read every emitted artifact under `<packageDir>/lib`, skipping the `types` compiler output directory.
 * @param packageDir - Root directory of one built fixture package.
 * @returns Emitted file text keyed by file name.
 */
export function readLibFiles(packageDir: string): Map<string, string> {
  return new Map(
    readdirSync(join(packageDir, 'lib'))
      .filter(file => file !== 'types')
      .map(file => [file, readFileSync(join(packageDir, 'lib', file), 'utf8')]),
  )
}

/**
 * Look up a required emitted artifact by name, throwing when missing.
 * @param artifacts - Map returned by {@link readLibFiles}.
 * @param label - Context label included in the missing-artifact diagnostic.
 * @param file - Artifact file name.
 * @returns Artifact text.
 */
export function requireArtifact(artifacts: ReadonlyMap<string, string>, label: string, file: string): string {
  const text = artifacts.get(file)
  if (text === undefined) throw /* plain-error: fixture assertion helper */ new Error(`fixture artifact missing: ${label}${file}`)
  return text
}

/**
 * Evaluate one emitted client bundle script and capture every registration it passes to `__ModuleLoader__.load`, in order.
 * @param code - Emitted script text.
 * @returns Captured registrations in evaluation order.
 */
export function registrationsOf<T>(code: string): T[] {
  const registrations: T[] = []
  const load = (registration: T): void => { registrations.push(registration) }
  runInNewContext(code, { window: { __ModuleLoader__: { load } } })
  return registrations
}
