/**
 * Reject Cordis `Context` merges in the type modules a package shares between its faces.
 *
 * Host and Client programs both load `src/types.ts` and the `./types` export, so a `Context` member
 * merged there type-checks on a face that never provides the service. The merge belongs in the entry
 * of the face that provides it. `Events` merges stay allowed because `TypertRemoteEvent` reads one
 * event declaration on both faces, and merges into any other module are outside this rule.
 *
 * A package's type modules are those entries plus every file of the same package their imports and
 * re-exports load, which is how Typert attributes a merge to a package. A merge in another package's
 * face entry is that package's own declaration and is not reported against its importers.
 */

import { existsSync, globSync, readFileSync } from 'node:fs'
import { posix, relative, resolve } from 'node:path'
import ts from 'typescript'
import { contextKeyMap, contextMergeFiles } from './cordis-walk.ts'
import { sourceEntry } from './verify-export-jsdoc.ts'

const GATE = 'verify-no-cordis-context-in-types'
const PACKAGE_MANIFESTS = ['packages/*/*/package.json', 'apps/*/package.json']

/** One Cordis `Context` merge declared in a shared type module. */
export interface ContextInTypesFinding {
  /** Repository-relative path with forward slashes. */
  file: string
  /** One-based line of the first `interface Context` in the merge. */
  line: number
  /** Service keys the merge declares; empty when it declares no property. */
  keys: string[]
  /** Import path from the package's types entry to {@link file}, both included. */
  chain: readonly string[]
}

/** The type entries of one package. */
interface PackageTypes {
  directory: string
  entries: string[]
}

/** Find each package's `src/types.ts` and the source its `./types` export compiles from. */
function packageTypes(repoRoot: string): PackageTypes[] {
  const packages: PackageTypes[] = []
  let conventional = 0
  let exported = 0
  for (const path of globSync(PACKAGE_MANIFESTS, { cwd: repoRoot }).map(file => file.replaceAll('\\', '/')).sort()) {
    const directory = posix.dirname(path)
    const entries = new Set<string>()
    if (existsSync(resolve(repoRoot, directory, 'src/types.ts'))) {
      entries.add(`${directory}/src/types.ts`)
      conventional += 1
    }
    const manifest = JSON.parse(readFileSync(resolve(repoRoot, path), 'utf8')) as {
      exports?: Record<string, string | { types?: string }>
    }
    const target = manifest.exports?.['./types']
    if (target !== undefined) {
      const declaration = typeof target === 'string' ? target : target.types
      const source = declaration === undefined ? undefined : sourceEntry(declaration)
      if (source === undefined || !existsSync(resolve(repoRoot, directory, source))) {
        throw new Error(`${GATE}: ${path} exports["./types"] does not resolve to a source file: ${JSON.stringify(target)}`)
      }
      entries.add(`${directory}/${source}`)
      exported += 1
    }
    if (entries.size > 0) packages.push({ directory, entries: [...entries] })
  }
  if (conventional === 0 || exported === 0) {
    throw new Error(`${GATE}: discovery found ${String(conventional)} src/types.ts files and ${String(exported)} ./types exports; expected both`)
  }
  return packages
}

/** Read the source-plane path aliases without enumerating the files the config would include. */
function compilerOptions(repoRoot: string): ts.CompilerOptions {
  const base = ts.readConfigFile(resolve(repoRoot, 'tsconfig.base.json'), path => ts.sys.readFile(path))
  if (base.error !== undefined) throw new Error(`${GATE}: ${ts.flattenDiagnosticMessageText(base.error.messageText, '\n')}`)
  return ts.parseJsonConfigFileContent(base.config, { ...ts.sys, readDirectory: () => [] }, repoRoot).options
}

/**
 * List the type modules every package shares between its faces.
 * @param repoRoot - repository root to scan.
 * @returns each module's repository-relative path mapped to a shortest import path from a types entry of its package.
 * @throws when discovery finds no `src/types.ts` or no `./types` export, or an export names no source file.
 */
export function listTypesModules(repoRoot: string): Map<string, readonly string[]> {
  const options = compilerOptions(repoRoot)
  const cache = ts.createModuleResolutionCache(repoRoot, file => file, options)
  const modules = new Map<string, readonly string[]>()
  for (const { directory, entries } of packageTypes(repoRoot)) {
    const queue = entries.map(file => ({ file, chain: [file] }))
    for (const { file, chain } of queue) {
      if (modules.has(file)) continue
      modules.set(file, chain)
      const path = resolve(repoRoot, file)
      for (const { fileName } of ts.preProcessFile(readFileSync(path, 'utf8'), true, true).importedFiles) {
        const resolved = ts.resolveModuleName(fileName, path, options, ts.sys, cache).resolvedModule
        if (resolved === undefined) continue
        const imported = relative(repoRoot, resolved.resolvedFileName).replaceAll('\\', '/')
        if (imported.startsWith(`${directory}/src/`)) queue.push({ file: imported, chain: [...chain, imported] })
      }
    }
  }
  return modules
}

/**
 * Find every Cordis `Context` merge in the given type modules.
 * @param repoRoot - repository root the module paths are relative to.
 * @param modules - type modules from {@link listTypesModules}.
 * @returns one finding per offending `declare module` block, in path then source order.
 */
export function findContextInTypes(
  repoRoot: string,
  modules: ReadonlyMap<string, readonly string[]>,
): ContextInTypesFinding[] {
  return contextMergeFiles(repoRoot, [...modules.keys()]).flatMap(({ rel, sf, body }) => {
    // The shared walk also yields the vendored core's `./context.ts` merges; in a package that names a local file.
    if (body.parent.name.text !== '@deepseek-ai/cordis') return []
    const declaration = body.statements.find(statement => ts.isInterfaceDeclaration(statement) && statement.name.text === 'Context')
    if (declaration === undefined) return []
    return [{
      file: rel,
      line: sf.getLineAndCharacterOfPosition(declaration.getStart(sf)).line + 1,
      keys: [...contextKeyMap(body, sf).keys()],
      chain: modules.get(rel) ?? [rel],
    }]
  })
}

function describe({ file, line, keys, chain }: ContextInTypesFinding): string {
  const names = keys.length === 0 ? 'interface Context' : keys.join(', ')
  return `  ${file}:${String(line)} ${names}${chain.length === 1 ? '' : ` (loaded through ${chain.join(' -> ')})`}`
}

/** CLI entry: list every finding and exit 1, or report the scanned module count. */
function main(): void {
  const root = resolve(import.meta.dirname, '..')
  const modules = listTypesModules(root)
  const findings = findContextInTypes(root, modules)
  if (findings.length === 0) {
    console.log(`${GATE}: ok (${String(modules.size)} shared type modules declare no Cordis Context member).`)
    return
  }
  console.error(
    `${GATE}: Host and Client both load these type modules, so a Cordis \`Context\` member declared there appears on a face that does not provide it.`
    + ' Move each `interface Context` merge to the entry of the providing face (`src/index.ts` or `src/client/index.ts`); `Events` merges may stay:\n'
    + findings.map(describe).join('\n'),
  )
  process.exitCode = 1
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) main()
