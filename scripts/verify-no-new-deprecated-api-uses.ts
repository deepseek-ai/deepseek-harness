/** Reject new references to first-party deprecated APIs while retiring recorded existing references. */

import { createHash } from 'node:crypto'
import { isAbsolute, matchesGlob, relative, resolve } from 'node:path'
import ts from 'typescript'
import {
  countInventory,
  listInventorySources,
  runInventoryGate,
  verifyInventory,
  type InventoryBaseline,
  type InventoryFinding,
  type InventoryGate,
} from './baseline-inventory.ts'
import { TypeScriptProject } from './ts-project.ts'

const root = resolve(import.meta.dirname, '..')
const GATE = 'verify-no-new-deprecated-api-uses'
const BASELINE_PATH = 'scripts/no-new-deprecated-api-uses.baseline.json'
const FACES = ['host', 'client'] as const

/** Test, fixture, and build files outside the production source corpus. */
const EXCLUDED_SOURCE_GLOBS = [
  '**/tests/**',
  '**/*.spec.*',
  '**/*.test.*',
  '**/*.snapshot.*',
  '**/*.js',
  '**/*.mjs',
  '**/*.cjs',
  '**/tsdown.config.ts',
  'vitest.*.ts',
  'apps/web/vite.config.ts',
  'apps/web/reject-react.ts',
  'native/system/scripts/**',
  'packages/tsdown.worker.ts',
  'snapshots/**',
  'scripts/fixtures/**',
  'packages/experimental/claude-code-mods/examples/**',
  'packages/*/*/benchmarks/**',
  '**/.*/**',
] as const

/** Existing deprecated API reference counts, keyed by repository path and API identity. */
export type DeprecatedApiUseBaseline = InventoryBaseline

/** One reference to a first-party API whose declaration carries `@deprecated`. */
export interface DeprecatedApiUse extends InventoryFinding {
  /** Repository-relative path with forward slashes. */
  file: string
  /** One-based source line. */
  line: number
  /** Stable API identity derived from the declaration path, owner, and member name. */
  api: string
  /** SHA-256 of {@link api}; the inventory key for the API, not the syntax. */
  fingerprint: string
}

/** Read a property from a type after removing undefined and null members. */
function propertyOf(
  checker: ts.TypeChecker,
  type: ts.Type,
  name: string,
): ts.Symbol | undefined {
  return checker.getNonNullableType(type).getProperty(name)
}

/** Resolve an alias chain to the symbol whose declaration carries the API. */
function resolveSymbol(symbol: ts.Symbol | undefined, checker: ts.TypeChecker): ts.Symbol | undefined {
  let current = symbol
  const visited = new Set<ts.Symbol>()
  while (current !== undefined && !visited.has(current)) {
    visited.add(current)
    if ((current.flags & ts.SymbolFlags.Alias) === 0) return current
    const next = checker.getAliasedSymbol(current)
    if (next === current) return current
    current = next
  }
  return undefined
}

/** Repository-relative path for a first-party source file, excluding repository-external and vendored files. */
function sourcePath(repoRoot: string, fileName: string): string | undefined {
  const path = relative(repoRoot, fileName).replaceAll('\\', '/')
  if (path.length === 0 || isAbsolute(path) || path === '..' || path.startsWith('../')) return undefined
  if (path.startsWith('vendor/') || path.split('/').includes('node_modules')) return undefined
  return path
}

/** API identity of one deprecated declaration. */
function apiIdentity(declaration: ts.Declaration, symbol: ts.Symbol, repoRoot: string): string | undefined {
  const file = sourcePath(repoRoot, declaration.getSourceFile().fileName)
  if (file === undefined) return undefined
  const name = ts.getNameOfDeclaration(declaration)
  const member = name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
    ? name.text
    : ts.unescapeLeadingUnderscores(symbol.getEscapedName())
  const parent = declaration.parent
  const container = ts.isInterfaceDeclaration(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)
    || ts.isEnumDeclaration(parent) || ts.isModuleDeclaration(parent)
  const parentName = container ? parent.name : undefined
  const owner = parentName !== undefined && ts.isIdentifier(parentName) ? parentName.text : undefined
  return `${file}#${owner === undefined ? '' : `${owner}.`}${member}`
}

/**
 * The stable inventory fingerprint of an API identity.
 * @param api - declaration-derived API identity.
 * @returns the fingerprint recorded in the inventory.
 */
export function apiFingerprint(api: string): string {
  return createHash('sha256').update(api).digest('hex')
}

/** Whether one declaration carries the deprecated JSDoc tag. */
function isDeprecatedDeclaration(declaration: ts.Declaration): boolean {
  return ts.getJSDocDeprecatedTag(declaration) !== undefined
}

/** Resolve one symbol reference to the first-party deprecated API it denotes. */
function deprecatedApiOf(
  reference: ts.Symbol | undefined,
  checker: ts.TypeChecker,
  repoRoot: string,
): string | undefined {
  const symbol = resolveSymbol(reference, checker)
  if (symbol === undefined) return undefined
  for (const declaration of symbol.declarations ?? []) {
    if (sourcePath(repoRoot, declaration.getSourceFile().fileName) === undefined) continue
    if (!isDeprecatedDeclaration(declaration)) continue
    return apiIdentity(declaration, symbol, repoRoot)
  }
  return undefined
}

/** Collect declaration names that need symbol resolution as possible deprecated references. */
function collectCandidateNames(project: TypeScriptProject, repoRoot: string): Set<string> {
  const names = new Set<string>()
  const sources: ts.SourceFile[] = []
  for (const source of project.sourceFiles()) {
    const file = sourcePath(repoRoot, source.fileName)
    if (file !== undefined) sources.push(source)
  }
  for (const source of sources) {
    const visit = (node: ts.Node): void => {
      if (ts.getJSDocDeprecatedTag(node) !== undefined) {
        if (ts.isVariableStatement(node)) {
          for (const declaration of node.declarationList.declarations) {
            if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text)
          }
        } else {
          const name = (node as ts.NamedDeclaration).name
          if (name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name))) names.add(name.text)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  const aliases: { from: string; to: string }[] = []
  for (const source of sources) {
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement) && statement.importClause !== undefined) {
        const bindings = statement.importClause.namedBindings
        if (bindings !== undefined && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            aliases.push({ from: (element.propertyName ?? element.name).text, to: element.name.text })
          }
        }
      }
      if (ts.isExportDeclaration(statement) && statement.exportClause !== undefined
        && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          aliases.push({ from: (element.propertyName ?? element.name).text, to: element.name.text })
        }
      }
    }
  }
  let changed = true
  while (changed) {
    changed = false
    for (const alias of aliases) {
      if (!names.has(alias.from) || names.has(alias.to)) continue
      names.add(alias.to)
      changed = true
    }
  }
  return names
}

/** Whether an identifier is the declared name of its surrounding declaration rather than a reference. */
function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)
    || ts.isExportSpecifier(parent)) return true
  if (ts.isPropertyAccessExpression(parent) || ts.isQualifiedName(parent)
    || ts.isShorthandPropertyAssignment(parent)) return false
  return ts.getNameOfDeclaration(parent as ts.Declaration | ts.Expression) === node
}

/** Position-deduplication key for one occurrence across the two compiler faces. */
function occurrenceKey(file: string, position: number, api: string): string {
  return `${file}:${String(position)}:${api}`
}

/** Whether a tracked file is in the production source corpus. */
export function isScannedSource(file: string): boolean {
  return !EXCLUDED_SOURCE_GLOBS.some(glob => matchesGlob(file, glob))
}

/** One resolved deprecated reference occurrence. */
function addUse(
  uses: Map<string, DeprecatedApiUse>,
  repoRoot: string,
  source: ts.SourceFile,
  node: ts.Node,
  api: string,
): void {
  const file = sourcePath(repoRoot, source.fileName)
  if (file === undefined) return
  const key = occurrenceKey(file, node.getStart(source), api)
  if (uses.has(key)) return
  uses.set(key, {
    file,
    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    api,
    fingerprint: apiFingerprint(api),
  })
}

/** Scan one compiler face for references to first-party deprecated declarations. */
function scanProject(
  project: TypeScriptProject,
  repoRoot: string,
  inventory: ReadonlySet<string>,
  uses: Map<string, DeprecatedApiUse>,
  scanned: Set<string>,
): {
  readonly missing: readonly string[]
} {
  const checker = project.checker
  const candidates = collectCandidateNames(project, repoRoot)
  for (const source of project.sourceFiles()) {
    const file = sourcePath(repoRoot, source.fileName)
    if (file === undefined || !inventory.has(file) || !isScannedSource(file)) continue
    scanned.add(file)
    const record = (node: ts.Node, symbol: ts.Symbol | undefined): void => {
      if (symbol === undefined) return
      const api = deprecatedApiOf(symbol, checker, repoRoot)
      if (api !== undefined) addUse(uses, repoRoot, source, node, api)
    }
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && candidates.has(node.text) && !isDeclarationName(node)) {
        record(node, checker.getSymbolAtLocation(node))
      }
      if (ts.isPropertyAccessExpression(node) && candidates.has(node.name.text)) {
        const symbol = checker.getSymbolAtLocation(node.name)
        record(node.name, symbol ?? propertyOf(checker, checker.getTypeAtLocation(node.expression), node.name.text))
      }
      if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)
        && candidates.has(node.argumentExpression.text)) {
        const property = propertyOf(checker, checker.getTypeAtLocation(node.expression), node.argumentExpression.text)
        record(node.argumentExpression, property)
      }
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const propertyNode = node.propertyName ?? node.name
        if ((ts.isIdentifier(propertyNode) || ts.isStringLiteral(propertyNode)) && candidates.has(propertyNode.text)) {
          const property = propertyOf(checker, checker.getTypeAtLocation(node.parent), propertyNode.text)
          record(propertyNode, property)
        }
      }
      if (ts.isShorthandPropertyAssignment(node) && candidates.has(node.name.text)) {
        record(node.name, checker.getShorthandAssignmentValueSymbol(node))
        const contextual = checker.getContextualType(node.parent)
        if (contextual !== undefined) {
          record(node.name, propertyOf(checker, contextual, node.name.text))
        }
      }
      if (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)
        || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
        if ((ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
          && candidates.has(node.name.text) && ts.isObjectLiteralExpression(node.parent)) {
          const contextual = checker.getContextualType(node.parent)
          if (contextual !== undefined) record(node.name, propertyOf(checker, contextual, node.name.text))
        }
      }
      if (ts.isIndexedAccessTypeNode(node) && ts.isLiteralTypeNode(node.indexType)
        && ts.isStringLiteral(node.indexType.literal) && candidates.has(node.indexType.literal.text)) {
        const type = checker.getTypeFromTypeNode(node.objectType)
        record(node.indexType.literal, propertyOf(checker, type, node.indexType.literal.text))
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return {
    missing: [...inventory].filter(file => !scanned.has(file)),
  }
}

/**
 * Find references to first-party deprecated declarations in tracked and untracked source.
 * @param repoRoot - repository root containing the Git index.
 * @returns every resolved reference in stable path, line, and API order.
 */
export function scanDeprecatedApiUses(repoRoot: string): DeprecatedApiUse[] {
  const inventory = listInventorySources(repoRoot, GATE)
  const inventorySet = new Set(inventory)
  const uses = new Map<string, DeprecatedApiUse>()
  const scanned = new Set<string>()
  for (const face of FACES) {
    const project = new TypeScriptProject(repoRoot, face)
    scanProject(project, repoRoot, inventorySet, uses, scanned)
  }
  const missing = inventory.filter(file => isScannedSource(file) && !scanned.has(file))
  if (missing.length > 0) {
    throw new Error(
      `${GATE}: production source is outside both compiler faces: ${missing.join(', ')}. `
      + 'Add it to a compiler face so the gate can analyze it.',
    )
  }
  return [...uses.values()].sort((left, right) =>
    left.file.localeCompare(right.file)
    || left.line - right.line
    || left.api.localeCompare(right.api))
}

/**
 * Count exact deprecated API references for baseline comparison and pruning.
 * @param uses - observed references.
 * @returns path and API fingerprint counts in stable order.
 */
export function countDeprecatedApiUses(uses: readonly DeprecatedApiUse[]): DeprecatedApiUseBaseline {
  return countInventory(uses)
}

const gate: InventoryGate<DeprecatedApiUse> = {
  name: GATE,
  baselinePath: BASELINE_PATH,
  scan: scanDeprecatedApiUses,
  rejection: 'new references to deprecated first-party APIs are forbidden. Use the replacement named by the declaration.',
  describe: use => `${use.file}:${String(use.line)} ${use.api} (${use.fingerprint})`,
  success: count => `${GATE}: no new deprecated API references; ${String(count)} existing references remain.`,
}

/**
 * Enforce the recorded deprecated API reference inventory, optionally deleting retired allowances.
 * @param repoRoot - repository root to scan.
 * @param prune - remove stale entries only after establishing that no new reference exists.
 * @returns the number of existing references still present.
 * @throws for new references, malformed inventories, production sources outside both compiler faces, or stale entries without pruning.
 */
export function verifyDeprecatedApiUses(repoRoot: string, prune = false): number {
  return verifyInventory(gate, repoRoot, prune)
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  runInventoryGate(gate, root)
}
