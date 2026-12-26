/**
 * Keep Cordis `Context` augmentations out of shared types and Host declarations out of Client imports.
 *
 * `src/types.ts`, the `./types` export and their package-local dependencies must be safe for either
 * face, even if only one face imports them today. `Events` can be shared for `TypertRemoteEvent`.
 *
 * Client sources, tests and benchmarks can load a Host declaration even through type-only imports
 * and module augmentations. Follow literal source references across packages, not build outputs.
 * The inventory pins existing Typert imports and declarations separately so neither can grow.
 */

import { existsSync, globSync, readFileSync } from 'node:fs'
import { basename, posix, relative, resolve } from 'node:path'
import ts from 'typescript'
import { runInventoryGate, syntaxFingerprint, type InventoryGate } from './baseline-inventory.ts'
import { contextKeyMap, cordisModuleBodies } from './cordis-walk.ts'
import { faceConfigs } from './ts-project.ts'
import { sourceEntry } from './verify-export-jsdoc.ts'

const GATE = 'verify-cordis-context-isolation'
const PACKAGE_MANIFESTS = ['packages/*/*/package.json', 'apps/*/package.json']

/** One Cordis `Context` merge declared in a shared type module. */
export interface ContextInTypesFinding {
  /** Repository-relative path with forward slashes. */
  file: string
  /** One-based line of the first `interface Context` in the merge. */
  line: number
  /** Service keys the merge declares; empty when it declares no property. */
  keys: string[]
  /** Import path from the entry to {@link file}, both included. */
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
 * List modules reserved for shared types, independent of current consumers.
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
      const sf = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
      for (const specifier of moduleReferences(sf)) {
        const resolved = ts.resolveModuleName(specifier.text, path, options, ts.sys, cache).resolvedModule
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
  return [...modules.keys()].sort().flatMap((file) => {
    const path = resolve(repoRoot, file)
    const sf = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    return contextMerges(sf).map(({ body, first }) => ({
      file,
      line: sf.getLineAndCharacterOfPosition(first.getStart(sf)).line + 1,
      keys: [...contextKeyMap(body, sf).keys()],
      chain: modules.get(file) ?? [file],
    }))
  })
}

function contextMerges(sf: ts.SourceFile) {
  return cordisModuleBodies(sf).flatMap((body) => {
    if (body.parent.name.text !== '@deepseek-ai/cordis') return []
    const declarations = body.statements.filter((statement): statement is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(statement) && statement.name.text === 'Context')
    const [first] = declarations
    return first ? [{ body, first, declarations }] : []
  })
}

interface ClientFinding {
  file: string
  line: number
  fingerprint: string
  target: string
}

/** Build dependencies can include entire Host projects. Only Client programs seed the import walk. */
function clientEntries(root: string): Set<string> {
  const { root: aggregate, byPath } = faceConfigs(root, 'client')
  const direct = new Set<string>(aggregate.projectReferences?.map(ref => ts.resolveProjectReferencePath(ref)))
  const entries = new Set<string>()
  for (const [path, config] of byPath) {
    if (config !== aggregate && !direct.has(path) && basename(path) !== 'tsconfig.client.json') continue
    for (const file of config.fileNames) entries.add(relative(root, file).replaceAll('\\', '/'))
  }
  // Some dual-face packages register their single project only in the Host aggregate.
  for (const file of globSync('packages/*/*/src/client/**/*.{ts,tsx}', { cwd: root })) entries.add(file.replaceAll('\\', '/'))
  if (!aggregate.fileNames.length || !direct.size || ![...entries].some(file => file.startsWith('packages/') && file.includes('/src/'))) {
    throw new Error(`${GATE}: expected both Client aggregate inputs and Client package sources`)
  }
  return entries
}

function moduleReferences(sf: ts.SourceFile): ts.StringLiteralLike[] {
  const references: ts.StringLiteralLike[] = []
  const visit = (node: ts.Node): void => {
    let specifier: ts.Node | undefined
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) specifier = node.argument.literal
    else if (ts.isModuleDeclaration(node)) specifier = node.name
    else if (ts.isExternalModuleReference(node)) specifier = node.expression
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || ts.isIdentifier(node.expression) && node.expression.text === 'require')) specifier = node.arguments[0]
    if (specifier && ts.isStringLiteralLike(specifier)) references.push(specifier)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return references
}

/**
 * Locate Host Context declarations reachable from Client code and the references loading them.
 * @param root - Checkout with source path mappings and the Client aggregate.
 * @returns Syntax sites for comparison with the existing Typert inventory.
 */
export function scanClientContext(root: string): ClientFinding[] {
  const options = compilerOptions(root)
  const cache = ts.createModuleResolutionCache(root, file => file, options)
  const files = clientEntries(root)
  const declarations = new Map<string, ClientFinding[]>()
  const references: ClientFinding[] = []
  for (const file of files) {
    const path = resolve(root, file)
    const sf = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    const site = (node: ts.Node, target: string): ClientFinding => ({
      file, target, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      fingerprint: syntaxFingerprint(node, sf),
    })
    // Client services declare their members under src/client. A Host entry may delegate its
    // declaration to a sibling file, so check the loaded declaration, not just the index text.
    if (/^(?:packages\/[^/]+\/[^/]+|apps\/[^/]+)\/src\/(?!client\/)/u.test(file)) {
      const merges = contextMerges(sf).flatMap(merge => merge.declarations.flatMap((node) => {
        if (!node.members.length || node.heritageClauses) return [site(node, file)]
        return node.members.map(member => site(member, file))
      }))
      if (merges.length) declarations.set(file, merges)
    }
    for (const specifier of moduleReferences(sf)) {
      const resolved = ts.resolveModuleName(specifier.text, path, options, ts.sys, cache).resolvedModule
      if (!resolved) continue
      const target = relative(root, resolved.resolvedFileName).replaceAll('\\', '/')
      if (!/^(?:packages|apps|scripts|benchmarks)\//u.test(target) || !/\.[cm]?tsx?$/u.test(target)
        || target.includes('/lib/') || target.includes('/node_modules/')) continue
      files.add(target)
      references.push(site(specifier, target))
    }
  }
  return [...declarations.values()].flat().concat(references.filter(ref => declarations.has(ref.target)))
}

/** Pin references by file, literal and occurrence count, and declared members by their syntax. */
export const clientContextGate: InventoryGate<ClientFinding> = {
  name: GATE,
  baselinePath: 'scripts/cordis-context-isolation.baseline.json',
  scan: scanClientContext,
  rejection: 'Client code must not load Host Cordis Context declarations. Use /types or /client instead of a Host entry.',
  describe: ({ file, line, target }) => file === target
    ? `${file}:${String(line)} declares a Host Context member visible to Client code`
    : `${file}:${String(line)} loads Host Context from ${target}`,
  success: count => `${GATE}: no new Host Context declarations or Client references (${String(count)} recorded sites).`,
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
    console.log(`${GATE}: ${String(modules.size)} type modules declare no Cordis Context member.`)
  } else {
    console.error(
      `${GATE}: Type entries and their package-local imports must not augment Cordis Context.`
      + ' Move each `interface Context` merge to the providing face; `Events` merges may stay:\n'
      + findings.map(describe).join('\n'),
    )
    process.exitCode = 1
  }
  runInventoryGate(clientContextGate, root)
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) main()
