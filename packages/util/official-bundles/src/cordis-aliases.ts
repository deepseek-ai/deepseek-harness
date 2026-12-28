/**
 * Upstream Cordis package names and the `@deepseek-ai` packages the installation publishes under them.
 * See the [npm alias decision](../../../../.agents/notes/implemented/architecture/2026-12-20-cordis-upstream-package-aliases.md).
 */

/**
 * Upstream package name to published package name, for every vendored Cordis package that a plugin may depend on
 * under its upstream name through an `npm:` alias. Both names of a pair denote one package: one directory, one module
 * instance, and one plugin. Subpaths keep their path. The Loader and the IM packages have no pair.
 */
export const CORDIS_PACKAGE_ALIASES: ReadonlyMap<string, string> = new Map([
  ['cordis', '@deepseek-ai/cordis'],
  ['cosmokit', '@deepseek-ai/cosmokit'],
  ['schemastery', '@deepseek-ai/schemastery'],
  ['@cordisjs/include', '@deepseek-ai/cordis-plugin-include'],
  ['@cordisjs/group', '@deepseek-ai/cordis-plugin-group'],
  ['@cordisjs/timer', '@deepseek-ai/cordis-plugin-timer'],
  ['@cordisjs/hmr', '@deepseek-ai/cordis-plugin-hmr'],
  ['@cordisjs/http', '@deepseek-ai/cordis-plugin-http'],
  ['@cordisjs/logger-console', '@deepseek-ai/cordis-plugin-logger-console'],
  ['@cordisjs/element', '@deepseek-ai/cordis-element'],
  ['@cordisjs/fetch-file', '@deepseek-ai/cordis-fetch-file'],
])

const PARTNERS: ReadonlyMap<string, string> = new Map([
  ...CORDIS_PACKAGE_ALIASES,
  ...[...CORDIS_PACKAGE_ALIASES].map(([upstream, published]) => [published, upstream] as const),
])

/**
 * The other name of an aliased package pair.
 * @param name - bare package name, without a subpath.
 * @returns the published name for an upstream name, the upstream name for a published name, or undefined for a
 * package without a pair.
 */
export function cordisPackageAlias(name: string): string | undefined {
  return PARTNERS.get(name)
}

/**
 * A module specifier with its package name replaced by the other name of its pair; the subpath is kept.
 * @param specifier - module specifier such as `cordis` or `@deepseek-ai/cordis-plugin-include/src/index.ts`.
 * @returns the specifier under the other name, or undefined for a specifier that names no aliased package.
 */
export function aliasCordisRequest(specifier: string): string | undefined {
  let end = specifier.indexOf('/')
  // A scoped name spans its first separator.
  if (specifier.startsWith('@') && end >= 0) end = specifier.indexOf('/', end + 1)
  const name = end < 0 ? specifier : specifier.slice(0, end)
  const alias = PARTNERS.get(name)
  return alias === undefined ? undefined : alias + specifier.slice(name.length)
}

/**
 * Whether two bare package names denote one package: they are equal or form an aliased pair.
 * @param left - bare package name.
 * @param right - bare package name.
 * @returns true when both names reach the same package.
 */
export function sameCordisPackage(left: string, right: string): boolean {
  return left === right || PARTNERS.get(left) === right
}
