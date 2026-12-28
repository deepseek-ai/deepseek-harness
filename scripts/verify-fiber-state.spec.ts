import { afterEach, describe, expect, it } from 'vitest'
import { countInventory } from './baseline-inventory.ts'
import { createInventoryRepo, inventoryCompilerConfig, removeInventoryRepos, writeFixture } from './baseline-inventory.fixture.ts'
import { scanFiberStateReads, verifyFiberState } from './verify-fiber-state.ts'

const baselinePath = 'scripts/fiber-state.baseline.json'
const use = 'packages/example/src/use.ts'
const allowlist = { [use]: 'displays every state' }

const cordisFiber = `export const enum FiberState { PENDING, LOADING, ACTIVE }
export class Fiber {
  state = FiberState.PENDING
  get isLive(): boolean { return this.state !== FiberState.PENDING }
}
export class Other {
  state = 'unrelated'
}
`

const reads = `import { FiberState as State, Fiber, Other } from '../../../vendor/cordis/src/fiber'
export function inspect(fiber: Fiber | undefined, other: Other, owner: { fiber: Fiber }): unknown {
  const { state } = owner.fiber
  const typed: State | undefined = fiber?.state
  return [state, typed, fiber?.['state'], other.state, fiber?.isLive, State.ACTIVE]
}
`

afterEach(removeInventoryRepos)

function fixture(source: string): string {
  const root = createInventoryRepo(baselinePath, 'export {}\n')
  writeFixture(root, 'tsconfig.host.json', inventoryCompilerConfig)
  writeFixture(root, 'tsconfig.client.json', inventoryCompilerConfig)
  writeFixture(root, 'vendor/cordis/src/fiber.ts', cordisFiber)
  writeFixture(root, use, source)
  return root
}

function record(root: string): void {
  writeFixture(root, baselinePath, `${JSON.stringify(countInventory(scanFiberStateReads(root)), null, 2)}\n`)
}

describe('fiber state scan', () => {
  it('finds enum references and Fiber state reads through aliases, optional chains, elements, and destructuring', () => {
    const root = fixture(reads)
    expect(scanFiberStateReads(root).map(read => `${String(read.line)} ${read.api}`)).toEqual([
      '3 Fiber#state',
      '4 FiberState',
      '4 Fiber#state',
      '5 Fiber#state',
      '5 FiberState',
    ])
  })

  it('follows re-exported renames and reads in assignment, array, for-of, and computed destructuring', () => {
    const root = fixture(`import { Phase, type Fiber } from './phase'
export function inspect(fiber: Fiber, owner: { fiber: Fiber }, fibers: Fiber[]): unknown {
  let state: unknown
  let nested: unknown
  ;({ state } = fiber)
  ;({ fiber: { state: nested } } = owner)
  ;({ state } = { state: 'value' })
  ;[{ state }] = [fiber]
  for ({ state } of fibers) void state
  const { ['state']: computed } = fiber
  return [state, nested, computed, { state: 'value' }, Phase.ACTIVE]
}
`)
    writeFixture(root, 'packages/example/src/phase.ts', `export { FiberState as Phase, type Fiber } from '../../../vendor/cordis/src/fiber'
`)
    expect(scanFiberStateReads(root).map(read => `${read.file}:${String(read.line)} ${read.api}`)).toEqual([
      `${use}:5 Fiber#state`,
      `${use}:6 Fiber#state`,
      `${use}:8 Fiber#state`,
      `${use}:9 Fiber#state`,
      `${use}:10 Fiber#state`,
      `${use}:11 FiberState`,
    ])
  })

  it('follows a default export of the enum into a default import', () => {
    const root = fixture(`import State from './phase'
export const active = State.ACTIVE
`)
    writeFixture(root, 'packages/example/src/phase.ts', `export { FiberState as default } from '../../../vendor/cordis/src/fiber'
`)
    expect(scanFiberStateReads(root).map(read => `${read.file}:${String(read.line)} ${read.api}`)).toEqual([`${use}:2 FiberState`])
    expect(() => verifyFiberState(root, {})).toThrow(/reading the fiber state is forbidden[\s\S]*use\.ts:2 FiberState/)
  })

  it('rejects production source outside both compiler faces', () => {
    const root = fixture('export {}\n')
    writeFixture(root, 'packages/example/src/outside.mts', 'export {}\n')
    expect(() => scanFiberStateReads(root)).toThrow(/outside both compiler faces: packages\/example\/src\/outside\.mts/)
  })

  it('skips tests and lifecycle getters', () => {
    const root = fixture('export {}\n')
    writeFixture(root, 'packages/example/tests/use.spec.ts', reads)
    writeFixture(root, 'packages/example/src/getter.ts', `import type { Fiber } from '../../../vendor/cordis/src/fiber'
export const live = (fiber: Fiber): boolean => fiber.isLive
`)
    expect(scanFiberStateReads(root)).toEqual([])
  })
})

describe('fiber state allowlist', () => {
  it('rejects reads outside the allowlist', () => {
    const root = fixture(reads)
    expect(() => verifyFiberState(root, {}))
      .toThrow(/reading the fiber state is forbidden[\s\S]*packages\/example\/src\/use\.ts:3 Fiber#state/)
  })

  it('accepts recorded reads and rejects a new read in an allowlisted file', () => {
    const root = fixture(reads)
    record(root)
    expect(verifyFiberState(root, allowlist)).toBe(5)
    writeFixture(root, use, `${reads}export const added = (fiber: import('../../../vendor/cordis/src/fiber').Fiber) => fiber.state
`)
    expect(() => verifyFiberState(root, allowlist))
      .toThrow(/new fiber state read in an allowlisted file[\s\S]*use\.ts:7 Fiber#state/)
  })

  it('rejects stale allowlist entries and recorded files outside the allowlist', () => {
    const root = fixture(reads)
    record(root)
    expect(() => verifyFiberState(root, { ...allowlist, 'packages/example/src/gone.ts': 'no longer reads it' }))
      .toThrow(/no longer read the fiber state[\s\S]*packages\/example\/src\/gone\.ts/)
    writeFixture(root, use, 'export {}\n')
    expect(() => verifyFiberState(root, {})).toThrow(/records files outside FIBER_STATE_ALLOWLIST[\s\S]*use\.ts/)
  })
})
