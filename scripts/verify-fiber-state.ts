/**
 * Reject reads of the Cordis fiber lifecycle state outside recorded reads in allowlisted files.
 *
 * Production code decides whether to act through `Fiber#isLive`, `Fiber#isReady`, and `Fiber#isDisposed`, which stay
 * correct when Cordis adds lifecycle states. A finding is a reference to the `FiberState` enum, in a value or type
 * position and through any import or export rename, including a default export, or a read of the `state` property
 * declared by the Cordis `Fiber` class, by property access, string element access, binding destructuring, or
 * assignment destructuring, including static computed keys. References resolve through the type checker, so values
 * typed as `Fiber` are covered; a state reached through an untyped value is outside the check.
 *
 * The scanned corpus is the production source of both compiler faces, the same corpus as
 * `verify-no-new-deprecated-api-uses`; vendored Cordis, tests, and generated files are excluded, and production source
 * outside both compiler faces fails the gate. Only files in {@link FIBER_STATE_ALLOWLIST} may read the state: they
 * display or diagnose states, retry an entry whose fiber failed, or track a specific state transition. They read it
 * only at the reads recorded by syntax fingerprint in `scripts/fiber-state.baseline.json`. A new read in an
 * allowlisted file is rejected like a read elsewhere; an allowlisted file without a read fails the gate so the list
 * stays current.
 */

import { isAbsolute, relative, resolve } from 'node:path'
import ts from 'typescript'
import {
  listInventorySources,
  readInventoryBaseline,
  runInventoryGate,
  syntaxFingerprint,
  verifyInventory,
  type InventoryFinding,
  type InventoryGate,
} from './baseline-inventory.ts'
import { TypeScriptProject } from './ts-project.ts'
import { addSpecifierAliases, isDeclarationName, propertyOf, resolveSymbol } from './ts-symbols.ts'
import { isScannedSource } from './verify-no-new-deprecated-api-uses.ts'

const root = resolve(import.meta.dirname, '..')
const GATE = 'verify-fiber-state'
const BASELINE_PATH = 'scripts/fiber-state.baseline.json'
const FACES = ['host', 'client'] as const

/** Repository path of the Cordis declarations whose use the gate restricts. */
const CORDIS_FIBER_SOURCE = 'vendor/cordis/src/fiber.ts'

/** Files that may read the fiber state, each with the reason it needs a specific state rather than a lifecycle getter. */
export const FIBER_STATE_ALLOWLIST: Readonly<Record<string, string>> = {
  'packages/boot/app-boot/src/index.ts': 'startup diagnostics classify pending and failed entries and report the raw state of a failure',
  'packages/boot/app-boot/src/startup-diagnostics.ts': 'startup diagnostics name every state',
  'packages/boot/hmr/src/index.ts': 'a replacement may wait for services like the fiber it replaced; only a failed start rolls the reload back',
  'packages/client/modules/src/client/entries.ts': 'Client module loading restarts entries whose fiber failed',
  'packages/client/web/src/boot-client.ts': 'the boot page reports the state of each Loader entry',
  'packages/client/web/src/loader-status.ts': 'the boot page labels every Loader entry state',
  'packages/client/web/src/mount.ts': 'the application mount waits for `uiRenderer` and rejects only when the mount failed',
  'packages/computer-use/app-cast/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/computer-use/cua/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/computer-use/cua/src/tool-registration.ts': 'program readiness tolerates a missing `workingDirectory` and rejects only failed starts',
  'packages/context/file-reference-local/src/index.ts': 'an Agent without `systemPrompt` leaves its prompt pending; only a failed installation is reported',
  'packages/experimental/client-ui-claude-code-mods/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-cot-translation/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-exec-host/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-forge/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-im-connector/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-office-frame-forwarding/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-read-aloud/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-sidechat/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-voice-input/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/client-ui-worktree/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/experimental/im-connector/src/index.ts': 'a bot reports the settled state of its adapter fiber as its run state',
  'packages/host/plugin-inventory/src/index.ts': 'the plugin inventory projects every state into its public phase',
  'packages/interaction/user-approval/src/index.ts': 'the policy prompt waits for the optional `systemPrompt` and rejects only when its registration failed',
  'packages/preset/agent-preset-registry/src/composition-inventory.ts': 'composition inspection rows carry the raw state',
  'packages/sdk/server/src/server.ts': 'unload origin tracking follows transitions into and out of UNLOADING',
  'packages/shared-texture/frame-forwarding/src/client/mount.ts': 'the Client mount succeeds while the UI waits for services and fails only when its fiber failed, the former `Fiber#await()` semantics',
  'packages/storage/storage-domain/src/index.ts': 'the domain form waits for its storage backends and rejects only when its activation failed',
}

/** One read of the fiber state in production source. */
export interface FiberStateRead extends InventoryFinding {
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

/** Classify a resolved symbol as a restricted Cordis declaration. */
function restrictedApi(
  symbol: ts.Symbol | undefined,
  checker: ts.TypeChecker,
  repoRoot: string,
): FiberStateRead['api'] | undefined {
  for (const declaration of resolveSymbol(symbol, checker)?.declarations ?? []) {
    if (repositoryPath(repoRoot, declaration.getSourceFile().fileName) !== CORDIS_FIBER_SOURCE) continue
    if (ts.isEnumDeclaration(declaration) && declaration.name.text === 'FiberState') return 'FiberState'
    const owner = declaration.parent
    const name = ts.getNameOfDeclaration(declaration)
    if (name !== undefined && ts.isIdentifier(name) && name.text === 'state'
      && ts.isClassDeclaration(owner) && owner.name?.text === 'Fiber') return 'Fiber#state'
  }
  return undefined
}

/** Whether an object literal is, or is nested in, the target of an `=` assignment or a `for...in`/`for...of` head. */
function isAssignmentTarget(literal: ts.ObjectLiteralExpression): boolean {
  let node: ts.Node = literal
  while (ts.isPropertyAssignment(node.parent) || ts.isSpreadAssignment(node.parent) || ts.isSpreadElement(node.parent)
    || ts.isObjectLiteralExpression(node.parent) || ts.isArrayLiteralExpression(node.parent)) node = node.parent
  const parent = node.parent
  if (ts.isBinaryExpression(parent)) return parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  return (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === node
}

/** The static text of a property name: an identifier, a string literal, or a computed string literal. */
function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text
  return undefined
}

/** The node whose tokens identify an enum reference: `FiberState.X` when the reference is qualified. */
function enumReferenceNode(node: ts.Identifier): ts.Node {
  const parent = node.parent
  if ((ts.isPropertyAccessExpression(parent) && parent.expression === node)
    || (ts.isQualifiedName(parent) && parent.left === node)) return parent
  return node
}

/** Scan one compiler face, adding each read once by file and position. */
function scanProject(
  project: TypeScriptProject,
  repoRoot: string,
  inventory: ReadonlySet<string>,
  reads: Map<string, FiberStateRead>,
  scanned: Set<string>,
): void {
  const checker = project.checker
  const repositorySources = project.sourceFiles().filter(source => repositoryPath(repoRoot, source.fileName) !== undefined)
  const enumNames = addSpecifierAliases(repositorySources, new Set(['FiberState']))
  for (const source of repositorySources) {
    const file = repositoryPath(repoRoot, source.fileName)
    if (file === undefined || file.startsWith('vendor/') || !inventory.has(file) || !isScannedSource(file)) continue
    scanned.add(file)
    const record = (node: ts.Node, identity: ts.Node, symbol: ts.Symbol | undefined): void => {
      const api = restrictedApi(symbol, checker, repoRoot)
      if (api === undefined) return
      const start = node.getStart(source)
      const key = `${file}:${String(start)}`
      if (reads.has(key)) return
      reads.set(key, {
        file,
        line: source.getLineAndCharacterOfPosition(start).line + 1,
        api,
        fingerprint: syntaxFingerprint(identity, source),
      })
    }
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && enumNames.has(node.text) && !isDeclarationName(node)) {
        record(node, enumReferenceNode(node), checker.getSymbolAtLocation(node))
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'state') {
        record(node.name, node, checker.getSymbolAtLocation(node.name)
          ?? propertyOf(checker, checker.getTypeAtLocation(node.expression), 'state'))
      }
      if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)
        && node.argumentExpression.text === 'state') {
        record(node.argumentExpression, node, propertyOf(checker, checker.getTypeAtLocation(node.expression), 'state'))
      }
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const property = node.propertyName ?? node.name
        if (!ts.isObjectBindingPattern(property) && !ts.isArrayBindingPattern(property)
          && propertyNameText(property) === 'state') {
          record(property, node, propertyOf(checker, checker.getTypeAtLocation(node.parent), 'state'))
        }
      }
      if ((ts.isShorthandPropertyAssignment(node) || ts.isPropertyAssignment(node))
        && propertyNameText(node.name) === 'state' && ts.isObjectLiteralExpression(node.parent)
        && isAssignmentTarget(node.parent)) {
        record(node.name, node, propertyOf(checker, checker.getTypeOfAssignmentPattern(node.parent), 'state'))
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
 * @throws when production source is outside both compiler faces.
 */
export function scanFiberStateReads(repoRoot: string): FiberStateRead[] {
  const inventory = new Set(listInventorySources(repoRoot, GATE))
  const reads = new Map<string, FiberStateRead>()
  const scanned = new Set<string>()
  for (const face of FACES) scanProject(new TypeScriptProject(repoRoot, face), repoRoot, inventory, reads, scanned)
  const missing = [...inventory].filter(file => isScannedSource(file) && !scanned.has(file))
  if (missing.length > 0) {
    throw new Error(`${GATE}: production source is outside both compiler faces: ${missing.join(', ')}. `
      + 'Add it to a compiler face so the gate can analyze it.')
  }
  return [...reads.values()].sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line)
}

/** Describe one read with the fingerprint an allowlisted file records. */
function describe(read: FiberStateRead): string {
  return `${read.file}:${String(read.line)} ${read.api} (${read.fingerprint})`
}

/** The gate over one allowlist: the scan rejects reads outside the allowlist before the inventory is compared. */
function fiberStateGate(allowlist: Readonly<Record<string, string>>): InventoryGate<FiberStateRead> {
  const gate: InventoryGate<FiberStateRead> = {
    name: GATE,
    baselinePath: BASELINE_PATH,
    scan: (repoRoot) => {
      const reads = scanFiberStateReads(repoRoot)
      const problems: string[] = []
      const outside = reads.filter(read => !Object.hasOwn(allowlist, read.file))
      if (outside.length > 0) {
        problems.push(
          `${GATE}: reading the fiber state is forbidden. Use fiber.isLive to admit work, fiber.isReady for service`
            + ' availability, or fiber.isDisposed for permanent disposal; a file that must read a specific state belongs in'
            + ` FIBER_STATE_ALLOWLIST with its reason.\n${outside.map(read => `  ${describe(read)}`).join('\n')}`,
        )
      }
      const unlisted = Object.keys(readInventoryBaseline(gate, repoRoot)).filter(file => !Object.hasOwn(allowlist, file))
      if (unlisted.length > 0) {
        problems.push(`${GATE}: ${BASELINE_PATH} records files outside FIBER_STATE_ALLOWLIST:\n${unlisted.map(file => `  ${file}`).join('\n')}`)
      }
      const stale = Object.keys(allowlist).filter(file => !reads.some(read => read.file === file))
      if (stale.length > 0) {
        problems.push(`${GATE}: allowlisted files no longer read the fiber state; remove them:\n${stale.map(file => `  ${file}`).join('\n')}`)
      }
      if (problems.length > 0) throw new Error(problems.join('\n'))
      return reads
    },
    rejection: 'a new fiber state read in an allowlisted file is forbidden. Use a lifecycle getter, or record the'
      + ` fingerprint in ${BASELINE_PATH} only when the read displays or diagnoses the state, retries an entry whose`
      + ' fiber failed, or tracks a specific state transition.',
    describe,
    success: count => `${GATE}: no fiber state reads outside the allowlist; ${String(count)} recorded reads remain.`,
  }
  return gate
}

/**
 * Enforce the allowlist and the recorded reads.
 * @param repoRoot - repository root to scan.
 * @param allowlist - files permitted to read the state, keyed by path.
 * @param prune - remove recorded reads that no longer exist, after establishing that no new read exists.
 * @returns the number of recorded reads still present.
 * @throws for a read outside the allowlist, an unrecorded read, an allowlisted file without a read, or a recorded file
 * outside the allowlist.
 */
export function verifyFiberState(
  repoRoot: string,
  allowlist: Readonly<Record<string, string>> = FIBER_STATE_ALLOWLIST,
  prune = false,
): number {
  return verifyInventory(fiberStateGate(allowlist), repoRoot, prune)
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  runInventoryGate(fiberStateGate(FIBER_STATE_ALLOWLIST), root)
}
