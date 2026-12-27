import { afterEach, describe, expect, it } from 'vitest'
import { createInventoryRepo, removeInventoryRepos, writeFixture } from './baseline-inventory.fixture.ts'
import { scanFiberStateReads, verifyFiberState } from './verify-fiber-state.ts'

const compilerConfig = `${JSON.stringify({
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  },
  include: ['packages/**/*.ts', 'apps/**/*.ts', 'scripts/**/*.ts', 'website/**/*.ts'],
}, null, 2)}\n`

const cordisFiber = `export const enum FiberState { PENDING, LOADING, ACTIVE }
export class Fiber {
  state = FiberState.PENDING
  get isLive(): boolean { return this.state !== FiberState.PENDING }
}
export class Other {
  state = 'unrelated'
}
`

afterEach(removeInventoryRepos)

function fixture(use: string): string {
  const root = createInventoryRepo('scripts/unused.baseline.json', 'export {}\n')
  writeFixture(root, 'tsconfig.host.json', compilerConfig)
  writeFixture(root, 'tsconfig.client.json', compilerConfig)
  writeFixture(root, 'vendor/cordis/src/fiber.ts', cordisFiber)
  writeFixture(root, 'packages/example/src/use.ts', use)
  return root
}

const reads = `import { FiberState as State, Fiber, Other } from '../../../vendor/cordis/src/fiber'
export function inspect(fiber: Fiber | undefined, other: Other, owner: { fiber: Fiber }): unknown {
  const { state } = owner.fiber
  const typed: State | undefined = fiber?.state
  return [state, typed, fiber?.['state'], other.state, fiber?.isLive, State.ACTIVE]
}
`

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

  it('accepts allowlisted reads and rejects stale entries', () => {
    const root = fixture(reads)
    expect(verifyFiberState(root, { 'packages/example/src/use.ts': 'displays every state' })).toBe(5)
    expect(() => verifyFiberState(root, {
      'packages/example/src/use.ts': 'displays every state',
      'packages/example/src/gone.ts': 'no longer reads it',
    })).toThrow(/no longer read the fiber state[\s\S]*packages\/example\/src\/gone\.ts/)
  })
})
