/**
 * Reject first-party production uses of Cordis `internal/*` events outside the recorded allowlist.
 *
 * Apart from `internal/update`, whose non-global listeners are registered on the plugin's own fiber
 * and receive only that fiber's updates, Cordis internal events are framework hooks for global
 * services to observe global state. A plugin that
 * waits for an optional service uses `ctx.inject()`, one that reacts to its own fiber unloading
 * uses `fiber.signal`, and one that needs to veto its own event needs a public extension point.
 *
 * Discovery is syntax-aware: an `on`, `once`, `emit`, `parallel`, `serial`, `bail`, or `waterfall`
 * call whose event-name argument is a string literal (or a substitution-free template literal)
 * starting with `internal/` is a use wherever the method is reached. The event-name argument is the
 * first argument, or the second for an emit-family call whose explicit object-like `thisArg`
 * occupies the first; an ambiguous non-literal first argument is not guessed as either role.
 * `internal/update` is exempt. Aliased, computed, or assembled event names are outside the check.
 * Only first-party production source is scanned.
 * `scripts/cordis-internal-events.allowlist.json` records the remaining uses with their reasons;
 * an entry that no longer matches a use fails the gate so the list stays current.
 */

import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'

const root = resolve(import.meta.dirname, '..')
const GATE = 'verify-cordis-internal-events'

/** Repository-relative path of the configured allowlist. */
export const CORDIS_INTERNAL_EVENTS_ALLOWLIST = 'scripts/cordis-internal-events.allowlist.json'

const INTERNAL_EVENT_PREFIX = 'internal/'

/** The one internal event that may be listened without an allowlist entry: a non-global listener is
 * registered on the plugin's own fiber (`this.fiber._hooks['internal/update']`) and receives only
 * that fiber's updates. */
const FIBER_SCOPED_EVENT = 'internal/update'

/** Cordis event API methods that accept an event name. */
const EVENT_METHODS = new Set(['on', 'once', 'emit', 'parallel', 'serial', 'bail', 'waterfall'])

/** Production source globs. Tests, generated output, and vendored Cordis are outside the corpus. */
const CORPUS_GLOBS = [
  'packages/*/*/src/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}',
  'apps/*/src/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}',
] as const

/** One use of a Cordis internal event in first-party production source. */
export interface CordisInternalEventUse {
  /** Repository-relative path, with forward slashes. */
  readonly file: string
  /** One-based source line. */
  readonly line: number
  /** Event name, starting with `internal/`. */
  readonly event: string
  /** The event API method the name was passed to. */
  readonly method: string
}

/** One configured exception to the internal event gate. */
export interface CordisInternalEventAllowlistEntry {
  /** Repository-relative path of the production source file, with forward slashes. */
  readonly file: string
  /** Event name the file may use. */
  readonly event: string
  /** Why this use is allowed to remain. */
  readonly reason: string
}

/** Whether the value is a JSON object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Whether the expression is a syntactically definite `thisArg` for an emit-family call: an object or
 * function value such as an object literal or arrow function. A bare identifier may be either a
 * non-literal event name or a `thisArg`, so the gate does not guess and one is not reported here.
 * @param expression - the first call argument.
 * @returns true when the value can only be the optional thisArg, never an event name.
 */
function isExplicitThisArg(expression: ts.Expression | undefined): boolean {
  if (expression === undefined) return false
  if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isNonNullExpression(expression)) {
    return isExplicitThisArg(expression.expression)
  }
  return ts.isObjectLiteralExpression(expression) || ts.isArrayLiteralExpression(expression)
    || ts.isFunctionExpression(expression) || ts.isArrowFunction(expression)
    || ts.isClassExpression(expression) || ts.isNewExpression(expression)
    || expression.kind === ts.SyntaxKind.ThisKeyword || expression.kind === ts.SyntaxKind.NullKeyword
}

/**
 * The Cordis event method name of one call target, when it is one of the event API methods.
 * @param expression - the call expression's callee.
 * @returns the event method name, or undefined for any other call.
 */
function eventMethod(expression: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(expression)) {
    return EVENT_METHODS.has(expression.name.text) ? expression.name.text : undefined
  }
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) {
    const name = expression.argumentExpression.text
    return EVENT_METHODS.has(name) ? name : undefined
  }
  if (ts.isIdentifier(expression) && EVENT_METHODS.has(expression.text)) return expression.text
  return undefined
}

/**
 * Find every Cordis internal event use in one source file.
 * @param file - repository-relative path used in the returned findings.
 * @param sourceText - the file's contents.
 * @returns one finding per literal internal event argument passed to a Cordis event method.
 */
export function findCordisInternalEventUses(file: string, sourceText: string): CordisInternalEventUse[] {
  if (!sourceText.includes(INTERNAL_EVENT_PREFIX)) return []
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true)
  const uses: CordisInternalEventUse[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const method = eventMethod(node.expression)
      if (method !== undefined) {
        const first = node.arguments[0]
        let candidates: readonly (ts.Expression | undefined)[]
        if (method === 'on' || method === 'once') candidates = [first]
        else if (first !== undefined && ts.isStringLiteralLike(first)) candidates = [first]
        else if (isExplicitThisArg(first)) candidates = [node.arguments[1]]
        else candidates = []
        for (const argument of candidates) {
          if (argument === undefined || !ts.isStringLiteralLike(argument)) continue
          if (!argument.text.startsWith(INTERNAL_EVENT_PREFIX) || argument.text === FIBER_SCOPED_EVENT) continue
          uses.push({
            file,
            line: source.getLineAndCharacterOfPosition(argument.getStart(source)).line + 1,
            event: argument.text,
            method,
          })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return uses
}

/**
 * Find every Cordis internal event use in first-party production source.
 * @param repoRoot - repository root whose packages and apps to scan.
 * @returns findings in path and source order.
 * @throws when the source corpus is empty, which would let the gate pass by scanning nothing.
 */
export function scanCordisInternalEventUses(repoRoot: string = root): CordisInternalEventUse[] {
  const files = [...new Set(CORPUS_GLOBS.flatMap(pattern => globSync(pattern, { cwd: repoRoot })
    .map(file => file.replaceAll('\\', '/'))))].sort()
  if (files.length === 0) throw new Error(`${GATE}: scanned an empty corpus; the production source globs no longer match.`)
  const uses: CordisInternalEventUse[] = []
  for (const file of files) {
    const text = readFileSync(resolve(repoRoot, file), 'utf8')
    uses.push(...findCordisInternalEventUses(file, text))
  }
  return uses
}

/**
 * Read and validate the configured allowlist.
 * @param repoRoot - repository root containing the allowlist.
 * @returns allowlist entries in file order.
 * @throws for a missing, malformed, duplicate, or logically invalid entry.
 */
export function readCordisInternalEventAllowlist(repoRoot: string = root): CordisInternalEventAllowlistEntry[] {
  let value: unknown
  try {
    value = JSON.parse(readFileSync(resolve(repoRoot, CORDIS_INTERNAL_EVENTS_ALLOWLIST), 'utf8'))
  } catch (error: unknown) {
    throw new Error(`${GATE}: cannot read ${CORDIS_INTERNAL_EVENTS_ALLOWLIST}: ${String(error)}`)
  }
  if (!Array.isArray(value)) throw new Error(`${GATE}: ${CORDIS_INTERNAL_EVENTS_ALLOWLIST} must be an array of allowlist entries`)
  const seen = new Set<string>()
  return value.map((entry: unknown, index): CordisInternalEventAllowlistEntry => {
    if (!isRecord(entry)) throw new Error(`${GATE}: ${CORDIS_INTERNAL_EVENTS_ALLOWLIST} entry ${String(index)} must be an object`)
    const { file, event, reason } = entry
    if (typeof file !== 'string' || file.length === 0 || file.startsWith('/') || file.includes('\\') || file.split('/').includes('..')) {
      throw new Error(`${GATE}: ${CORDIS_INTERNAL_EVENTS_ALLOWLIST} entry ${String(index)} has an invalid file`)
    }
    if (typeof event !== 'string' || !event.startsWith(INTERNAL_EVENT_PREFIX) || event === FIBER_SCOPED_EVENT) {
      throw new Error(`${GATE}: ${CORDIS_INTERNAL_EVENTS_ALLOWLIST} entry ${String(index)} must name an internal event other than ${FIBER_SCOPED_EVENT}`)
    }
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      throw new Error(`${GATE}: ${CORDIS_INTERNAL_EVENTS_ALLOWLIST} entry ${String(index)} needs a reason`)
    }
    const key = `${file}\0${event}`
    if (seen.has(key)) throw new Error(`${GATE}: ${CORDIS_INTERNAL_EVENTS_ALLOWLIST} repeats ${file} ${event}`)
    seen.add(key)
    return { file, event, reason }
  })
}

/**
 * Require every production internal event use to match an allowlist entry, and every entry to match a use.
 * @param repoRoot - repository root to scan and read the allowlist from.
 * @returns the number of allowed uses.
 * @throws listing uses outside the allowlist, stale entries, or invalid configuration.
 */
export function verifyCordisInternalEvents(repoRoot: string = root): number {
  const allowlist = readCordisInternalEventAllowlist(repoRoot)
  const uses = scanCordisInternalEventUses(repoRoot)
  const allowed = new Set(allowlist.map(entry => `${entry.file}\0${entry.event}`))
  const used = new Set(uses.map(use => `${use.file}\0${use.event}`))
  const outside = uses.filter(use => !allowed.has(`${use.file}\0${use.event}`))
  const stale = allowlist.filter(entry => !used.has(`${entry.file}\0${entry.event}`))
  const problems: string[] = []
  if (outside.length > 0) {
    problems.push(`${GATE}: Cordis internal events are framework hooks for global state. Use a public API (ctx.inject(), fiber.signal, or the owning capability's extension point), or add an entry with its reason to ${CORDIS_INTERNAL_EVENTS_ALLOWLIST}:\n`
      + outside.map(use => `  ${use.file}:${String(use.line)} ${use.event} (${use.method})`).join('\n'))
  }
  if (stale.length > 0) {
    problems.push(`${GATE}: these allowlist entries no longer match a use; remove them from ${CORDIS_INTERNAL_EVENTS_ALLOWLIST}:\n`
      + stale.map(entry => `  ${entry.file} ${entry.event}`).join('\n'))
  }
  if (problems.length > 0) throw new Error(problems.join('\n'))
  return uses.length
}

function main(): void {
  try {
    const count = verifyCordisInternalEvents()
    console.log(`${GATE}: ${String(count)} allowlisted Cordis internal event uses; ${FIBER_SCOPED_EVENT} is exempt.`)
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) main()
