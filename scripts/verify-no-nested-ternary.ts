/** Reject new conditional expressions that nest another one, while retiring the recorded ones. */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import {
  countInventory,
  listInventorySources,
  runInventoryGate,
  verifyInventory,
  type InventoryBaseline,
  type InventoryGate,
} from './baseline-inventory.ts'

const root = resolve(import.meta.dirname, '..')

/** Existing nested conditional counts, keyed by repository path and syntax fingerprint. */
export type NestedConditionalBaseline = InventoryBaseline

/** One conditional expression that nests another one in its condition or a branch. */
export interface NestedConditional {
  /** Repository-relative path with forward slashes. */
  file: string
  /** One-based source line of the outer condition. */
  line: number
  /** SHA-256 of the nesting's syntax shape; see {@link nestingFingerprint}. */
  fingerprint: string
}

/**
 * Hash the shape of one conditional expression rather than its text.
 *
 * The rejected form is the nesting itself, so renaming a value or rewording a literal inside a
 * recorded expression must keep its identity; changing the nesting changes it.
 * @param node - the recorded conditional expression.
 * @param source - the file that owns the node.
 * @returns SHA-256 of the token kinds under the node, excluding comments.
 */
export function nestingFingerprint(node: ts.Node, source: ts.SourceFile): string {
  const kinds: number[] = []
  const visit = (child: ts.Node): void => {
    if (ts.isJSDoc(child)) return
    if (ts.isToken(child)) kinds.push(child.kind)
    else child.getChildren(source).forEach(visit)
  }
  visit(node)
  return createHash('sha256').update(JSON.stringify(kinds)).digest('hex')
}

/**
 * Whether a child of `parent` runs when that declaration is called or constructed, not when the
 * expression around it evaluates.
 * @param parent - the node whose children are scanned.
 * @param child - one child of `parent`.
 * @returns `true` for a function body, a class property initializer, and a static block.
 */
function evaluatesLater(parent: ts.Node, child: ts.Node): boolean {
  if (ts.isFunctionLike(parent) && 'body' in parent && child === parent.body) return true
  if (ts.isPropertyDeclaration(parent) && child === parent.initializer) return true
  return ts.isClassStaticBlockDeclaration(parent)
}

/**
 * Whether an operand holds a conditional expression of its own.
 *
 * Code that runs later — a function body, a property initializer, a static block — belongs to the
 * declaration an operand contains, not to this expression. Everything else on that declaration,
 * such as a computed member name, a parameter default or a class heritage clause, evaluates with the
 * operand.
 * @param node - the operand to search.
 * @returns `true` when a conditional expression occurs in the operand's own evaluation.
 */
function nestsConditional(node: ts.Node): boolean {
  if (ts.isConditionalExpression(node)) return true
  return ts.forEachChild(node, child => evaluatesLater(node, child) ? undefined : nestsConditional(child)) ?? false
}

/**
 * Find conditional expressions whose condition or branches hold another conditional expression.
 * @param file - repository-relative source path; its extension selects TS, TSX or JS parsing.
 * @param text - source contents.
 * @returns findings in AST traversal order; comments, strings and separate function bodies do not match.
 */
export function findNestedConditionals(file: string, text: string): NestedConditional[] {
  const normalized = file.replaceAll('\\', '/')
  const source = ts.createSourceFile(normalized, text, ts.ScriptTarget.Latest, true)
  const findings: NestedConditional[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isConditionalExpression(node)
      && (nestsConditional(node.condition) || nestsConditional(node.whenTrue) || nestsConditional(node.whenFalse))) {
      findings.push({
        file: normalized,
        line: source.getLineAndCharacterOfPosition(node.condition.getStart(source)).line + 1,
        fingerprint: nestingFingerprint(node, source),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return findings
}

/**
 * Scan tracked source and non-ignored new source, including tests and configuration files.
 * @param repoRoot - repository root containing the Git index.
 * @returns every nested conditional expression in the current working tree.
 * @throws if discovery omits a required source area or an eligible path is a symlink.
 */
export function scanNestedConditionals(repoRoot: string): NestedConditional[] {
  return listInventorySources(repoRoot, 'verify-no-nested-ternary')
    .flatMap(file => findNestedConditionals(file, readFileSync(resolve(repoRoot, file), 'utf8')))
}

const gate: InventoryGate<NestedConditional> = {
  name: 'verify-no-nested-ternary',
  baselinePath: 'scripts/no-nested-ternary.baseline.json',
  scan: scanNestedConditionals,
  rejection: 'new nested conditional expressions are forbidden. Use statements for nested tests.',
  describe: finding => `${finding.file}:${String(finding.line)} (${finding.fingerprint})`,
  success: count => `verify-no-nested-ternary: no new nesting; ${String(count)} existing nested conditional expressions remain.`,
}

/**
 * Count exact findings without granting a file-wide allowance.
 * @param findings - observed nested conditional expressions.
 * @returns path and fingerprint counts in stable order for comparison and pruning.
 */
export function countNestedConditionals(findings: readonly NestedConditional[]): NestedConditionalBaseline {
  return countInventory(findings)
}

/**
 * Enforce the recorded nesting inventory, optionally deleting retired allowances.
 * @param repoRoot - repository root to scan.
 * @param prune - remove stale entries only after establishing that no new finding exists.
 * @returns the number of existing nested conditional expressions still present.
 * @throws for new findings, malformed inventories, or stale entries without pruning.
 */
export function verifyNoNestedConditionals(repoRoot: string, prune = false): number {
  return verifyInventory(gate, repoRoot, prune)
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  runInventoryGate(gate, root)
}
