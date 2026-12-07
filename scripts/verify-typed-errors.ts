/** Require typed failures or a local exception for new direct uses of built-in Error constructors in product source. */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import {
  listInventorySources,
  runInventoryGate,
  syntaxFingerprint,
  verifyInventory,
  type InventoryFinding,
  type InventoryGate,
} from './baseline-inventory.ts'

const root = resolve(import.meta.dirname, '..')
const builtins = new Set([
  'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError',
])

/** Direct use of a built-in error constructor in product source. */
export interface UntypedError extends InventoryFinding {
  /** One-based line of the construction or base class. */
  line: number
}

function unparenthesize(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression
  return expression
}

function isBuiltinError(expression: ts.Expression): boolean {
  const target = unparenthesize(expression)
  if (ts.isIdentifier(target)) return builtins.has(target.text)
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return false
  const receiver = unparenthesize(target.expression)
  if (!ts.isIdentifier(receiver) || receiver.text !== 'globalThis') return false
  if (ts.isPropertyAccessExpression(target)) return builtins.has(target.name.text)
  return ts.isStringLiteralLike(target.argumentExpression) && builtins.has(target.argumentExpression.text)
}

function builtinErrorSite(node: ts.Node): ts.Node | undefined {
  if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
    if (isBuiltinError(node.expression)) return node
  } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    const base = node.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression
    if (base !== undefined && isBuiltinError(base)) return base
  }
  return undefined
}

function hasException(site: ts.Node, source: ts.SourceFile): boolean {
  const { text } = source
  const pos = site.getFullStart()
  const start = site.getStart(source)
  return [ts.getLeadingCommentRanges(text, pos)?.at(-1), ts.getTrailingCommentRanges(text, pos)?.at(-1)]
    .some(comment => comment?.kind === ts.SyntaxKind.MultiLineCommentTrivia
      && /^[ \t]*$/u.test(text.slice(comment.end, start))
      && /^\/\* plain-error:[ \t]+\S[^\r\n]*\*\/$/u.test(text.slice(comment.pos, comment.end)))
}

function declaresCode(member: ts.ClassElement): boolean {
  const name = member.name
  if (name === undefined) return false
  if (ts.isComputedPropertyName(name)) {
    const key = unparenthesize(name.expression)
    return ts.isStringLiteralLike(key) && key.text === 'code'
  }
  return (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === 'code'
}

function errorFingerprint(node: ts.Node, site: ts.Node, source: ts.SourceFile): string {
  if (!ts.isClassDeclaration(node) && !ts.isClassExpression(node)) return syntaxFingerprint(node, source)
  const codedMembers = node.members.filter(member => ts.isConstructorDeclaration(member) || declaresCode(member))
  return createHash('sha256').update(JSON.stringify([
    node.name?.text,
    syntaxFingerprint(site, source),
    ...codedMembers.map(member => syntaxFingerprint(member, source)),
  ])).digest('hex')
}

/**
 * Find direct built-in error construction and inheritance without a local exception.
 * @param file - repository-relative source path; its extension selects the parser mode.
 * @param text - source contents.
 * @returns findings in AST traversal order; this scan does not resolve aliases or trace thrown values.
 */
export function findUntypedErrors(file: string, text: string): UntypedError[] {
  const normalized = file.replaceAll('\\', '/')
  const source = ts.createSourceFile(normalized, text, ts.ScriptTarget.Latest, true)
  const errors: UntypedError[] = []
  const visit = (node: ts.Node): void => {
    const site = builtinErrorSite(node)
    if (site !== undefined && !hasException(site, source)) {
      errors.push({
        file: normalized,
        line: source.getLineAndCharacterOfPosition(site.getStart(source)).line + 1,
        fingerprint: errorFingerprint(node, site, source),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return errors
}

/**
 * Scan authored JavaScript and TypeScript under package and app `src/` directories, except test-support packages.
 * @param repoRoot - repository root containing the Git index.
 * @returns unexcepted direct uses from tracked and non-ignored untracked source.
 * @throws if discovery omits package or app source.
 */
export function scanUntypedErrors(repoRoot: string): UntypedError[] {
  const files = listInventorySources(repoRoot, 'verify-typed-errors')
  const packages = files.filter(file => /^packages\/[^/]+\/[^/]+\/src\//u.test(file) && !file.startsWith('packages/test-support/'))
  const apps = files.filter(file => /^apps\/[^/]+\/src\//u.test(file))
  if (packages.length === 0 || apps.length === 0) throw new Error('verify-typed-errors: discovery omitted package or app src files')
  return [...packages, ...apps].flatMap(file => findUntypedErrors(file, readFileSync(resolve(repoRoot, file), 'utf8')))
}

const gate: InventoryGate<UntypedError> = {
  name: 'verify-typed-errors',
  baselinePath: 'scripts/typed-errors.baseline.json',
  scan: scanUntypedErrors,
  rejection: 'use HarnessError for coded and expected tool failures. For an allowed built-in error, add a local /* plain-error: reason */ exception. See dsh-error-handling.',
  describe: error => `${error.file}:${String(error.line)}`,
  success: count => `verify-typed-errors: no new unexcepted built-in errors; ${String(count)} recorded uses remain.`,
}

/**
 * Enforce the recorded inventory of existing built-in Error uses.
 * @param repoRoot - repository root containing the Git index and baseline.
 * @param prune - remove stale entries after verifying that no new use exists.
 * @returns the number of recorded uses still present.
 * @throws for new uses, malformed inventories, or stale entries without pruning.
 */
export function verifyTypedErrors(repoRoot: string, prune = false): number {
  return verifyInventory(gate, repoRoot, prune)
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  runInventoryGate(gate, root)
}
