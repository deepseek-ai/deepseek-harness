/**
 * Reject reads of the Cordis fiber lifecycle state outside an explicit allowlist.
 *
 * Production code decides whether to act through `Fiber#isLive`, `Fiber#isReady`, and `Fiber#isDisposed`, which stay
 * correct when Cordis adds lifecycle states. A finding is a reference to the `FiberState` enum, in a value or type
 * position, or a read of the `state` property declared by the Cordis `Fiber` class, by property access, string element
 * access, or object destructuring. References resolve through the type checker, so renamed imports, aliases, and
 * values typed as `Fiber` are covered; a state reached through an untyped value is outside the check.
 *
 * The scanned corpus is the production source of both compiler faces, the same corpus as
 * `verify-no-new-deprecated-api-uses`; vendored Cordis, tests, and generated files are excluded. Files that project
 * the complete state, such as status displays and startup diagnostics, are listed in {@link FIBER_STATE_ALLOWLIST}
 * with the reason they need it. An allowlisted file without a finding fails the gate so the list stays current.
 */

import { isAbsolute, relative, resolve } from 'node:path'
import ts from 'typescript'
import { listInventorySources } from './baseline-inventory.ts'
import { TypeScriptProject } from './ts-project.ts'
import { isScannedSource } from './verify-no-new-deprecated-api-uses.ts'

const root = resolve(import.meta.dirname, '..')
const GATE = 'verify-fiber-state'
const FACES = ['host', 'client'] as const

/** Repository path of the Cordis declarations whose use the gate restricts. */
const CORDIS_FIBER_SOURCE = 'vendor/cordis/src/fiber.ts'

/** Files that may read the fiber state, each with the reason it needs every state rather than a lifecycle getter. */
export const FIBER_STATE_ALLOWLIST: Readonly<Record<string, string>> = {
  'packages/boot/app-boot/src/index.ts': 'startup diagnostics classify pending and failed entries and report the raw state of a failure',
  'packages/boot/app-boot/src/startup-diagnostics.ts': 'startup diagnostics name every state',
  'packages/client/modules/src/client/entries.ts': 'Client module loading restarts entries whose fiber failed',
  'packages/client/web/src/loader-status.ts': 'the boot page labels every Loader entry state',
  'packages/client/web/src/boot-client.ts': 'the boot page reports the state of each Loader entry',
  'packages/host/plugin-inventory/src/index.ts': 'the plugin inventory projects every state into its public phase',
  'packages/preset/agent-preset-registry/src/composition-inventory.ts': 'composition inspection rows carry the raw state',
  'packages/sdk/server/src/server.ts': 'unload origin tracking follows transitions into and out of UNLOADING',
}

/** One read of the fiber state in production source. */
export interface FiberStateRead {
  /** Repository-relative path with forward slashes. */
  readonly file: string
  /** One-based source line. */
  readonly line: number
  /** `FiberState` for an enum reference, `Fiber#state` for a property read. */
  readonly api: 'FiberState' | 'Fiber#state'
}

/** Repository-relative path of a file inside the repository, or undefined outside it. */
function repositoryPath(repoRoot: string, fileName: string): string | undefined {
  const path = relative(repoRoot, fileName).replaceAll('\\', '/')
  if (path.length === 0 || isAbsolute(path) || path === '..' || path.startsWith('../')) return undefined
  if (path.split('/').includes('node_modules')) return undefined
  return path
}

/** Resolve an alias chain to its target symbol. */
function resolveSymbol(symbol: ts.Symbol | undefined, checker: ts.TypeChecker): ts.Symbol | undefined {
  let current = symbol
  const visited = new Set<ts.Symbol>()
  while (current !== undefined && !visited.has(current)) {
    visited.add(current)
    if ((current.flags & ts.SymbolFlags.Alias) === 0) return current
    current = checker.getAliasedSymbol(current)
  }
  return current
}

/** Classify a resolved symbol as a restricted Cordis declaration. */
function restrictedApi(
  symbol: ts.Symbol | undefined,
  checker: ts.TypeChecker,
  repoRoot: string,
): FiberStateRead['api'] | undefined {
  const target = resolveSymbol(symbol, checker)
  for (const declaration of target?.declarations ?? []) {
    if (repositoryPath(repoRoot, declaration.getSourceFile().fileName) !== CORDIS_FIBER_SOURCE) continue
    if (ts.isEnumDeclaration(declaration) && declaration.name.text === 'FiberState') return 'FiberState'
    const owner = declaration.parent
    const name = ts.getNameOfDeclaration(declaration)
    if (name !== undefined && ts.isIdentifier(name) && name.text === 'state'
      && ts.isClassDeclaration(owner) && owner.name?.text === 'Fiber') return 'Fiber#state'
  }
  return undefined
}

/** Whether an identifier declares or re-exports a name rather than reading it. */
function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)
    || ts.isExportSpecifier(parent)) return true
  if (ts.isPropertyAccessExpression(parent) || ts.isQualifiedName(parent)) return false
  return ts.getNameOfDeclaration(parent as ts.Declaration) === node
}

/** Read one property symbol from a type after removing undefined and null. */
function propertyOf(checker: ts.TypeChecker, type: ts.Type, name: string): ts.Symbol | undefined {
  return checker.getNonNullableType(type).getProperty(name)
}

/** Local names that may denote `FiberState`: the name itself and every renamed import or re-export of it. */
function enumAliases(source: ts.SourceFile): Set<string> {
  const names = new Set(['FiberState'])
  const visit = (node: ts.Node): void => {
    if ((ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) && node.propertyName !== undefined
      && names.has(node.propertyName.text)) names.add(node.name.text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return names
}

/** Scan one compiler face, adding each read once by file and position. */
function scanProject(
  project: TypeScriptProject,
  repoRoot: string,
  inventory: ReadonlySet<string>,
  reads: Map<string, FiberStateRead>,
): void {
  const checker = project.checker
  for (const source of project.sourceFiles()) {
    const file = repositoryPath(repoRoot, source.fileName)
    if (file === undefined || file.startsWith('vendor/') || !inventory.has(file) || !isScannedSource(file)) continue
    const record = (node: ts.Node, symbol: ts.Symbol | undefined): void => {
      const api = restrictedApi(symbol, checker, repoRoot)
      if (api === undefined) return
      const start = node.getStart(source)
      const key = `${file}:${String(start)}`
      if (reads.has(key)) return
      reads.set(key, { file, line: source.getLineAndCharacterOfPosition(start).line + 1, api })
    }
    const enumNames = enumAliases(source)
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && enumNames.has(node.text) && !isDeclarationName(node)) {
        record(node, checker.getSymbolAtLocation(node))
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'state') {
        record(node.name, checker.getSymbolAtLocation(node.name)
          ?? propertyOf(checker, checker.getTypeAtLocation(node.expression), 'state'))
      }
      if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)
        && node.argumentExpression.text === 'state') {
        record(node.argumentExpression, propertyOf(checker, checker.getTypeAtLocation(node.expression), 'state'))
      }
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const property = node.propertyName ?? node.name
        if ((ts.isIdentifier(property) || ts.isStringLiteral(property)) && property.text === 'state') {
          record(property, propertyOf(checker, checker.getTypeAtLocation(node.parent), 'state'))
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
}

/**
 * Find every fiber state read in production source.
 * @param repoRoot - repository root containing the Git index and both compiler face configs.
 * @returns reads in path and line order.
 */
export function scanFiberStateReads(repoRoot: string): FiberStateRead[] {
  const inventory = new Set(listInventorySources(repoRoot, GATE))
  const reads = new Map<string, FiberStateRead>()
  for (const face of FACES) scanProject(new TypeScriptProject(repoRoot, face), repoRoot, inventory, reads)
  return [...reads.values()].sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line)
}

/**
 * Enforce the allowlist.
 * @param repoRoot - repository root to scan.
 * @param allowlist - files permitted to read the state, keyed by path.
 * @returns the number of allowlisted reads.
 * @throws for a read outside the allowlist or an allowlisted file without a read.
 */
export function verifyFiberState(
  repoRoot: string,
  allowlist: Readonly<Record<string, string>> = FIBER_STATE_ALLOWLIST,
): number {
  const reads = scanFiberStateReads(repoRoot)
  const rejected = reads.filter(read => !Object.hasOwn(allowlist, read.file))
  const stale = Object.keys(allowlist).filter(file => !reads.some(read => read.file === file))
  const problems: string[] = []
  if (rejected.length > 0) {
    problems.push(
      `${GATE}: reading the fiber state is forbidden. Use fiber.isLive to admit work, fiber.isReady for service`
        + ' availability, or fiber.isDisposed for permanent disposal; a file that must show every state belongs in'
        + ` FIBER_STATE_ALLOWLIST with its reason.\n${rejected.map(read => `  ${read.file}:${String(read.line)} ${read.api}`).join('\n')}`,
    )
  }
  if (stale.length > 0) {
    problems.push(`${GATE}: allowlisted files no longer read the fiber state; remove them:\n${stale.map(file => `  ${file}`).join('\n')}`)
  }
  if (problems.length > 0) throw new Error(problems.join('\n'))
  return reads.length
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  try {
    const count = verifyFiberState(root)
    console.log(`${GATE}: no fiber state reads outside the allowlist; ${String(count)} allowlisted reads remain.`)
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
