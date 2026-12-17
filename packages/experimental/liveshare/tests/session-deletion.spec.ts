/** LiveShare clean-up for permanently deleted Sessions: fork registry removal and share stop or narrowing. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForkRegistry, type ForkOperation, type ForkRecord } from '../src/host/fork-registry.ts'
import { READ_ONLY_FORK_CEILING } from '../src/host/fork-policy.ts'
import { forgetDeletedSessions, type SessionDeletionDeps } from '../src/host/session-deletion.ts'
import type { OwnerShare } from '../src/host/owner-types.ts'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function registryFile(): string {
  const directory = mkdtempSync(join(tmpdir(), 'liveshare-deletion-'))
  directories.push(directory)
  return join(directory, 'forks.json')
}

const creator = { providerId: 'p', tenantId: 't', subjectId: 'alice' }

function record(childSessionId: string): ForkRecord {
  return {
    childSessionId, shareId: 'share-1', sourceSessionId: 'source', boundary: 3, creator,
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

function operation(key: string, childSessionId: string): ForkOperation {
  return { key, childSessionId, boundary: 3, ready: true, status: 200, body: { childSessionId } }
}

function stored(file: string): { forks: ForkRecord[]; operations: ForkOperation[] } {
  return JSON.parse(readFileSync(file, 'utf8')) as { forks: ForkRecord[]; operations: ForkOperation[] }
}

describe('ForkRegistry.forget', () => {
  it('removes deleted children, their operations, and their limits, including entries another process wrote', async () => {
    const file = registryFile()
    const registry = new ForkRegistry(file)
    await registry.record(record('deleted'))
    await registry.record(record('kept'))
    await registry.recordOperation(operation('op-deleted', 'deleted'))
    await registry.recordOperation(operation('op-kept', 'kept'))
    await registry.reserveOperation('op-reserved', 3)
    registry.installEnforcement('deleted', READ_ONLY_FORK_CEILING)
    // Another process recorded a child of its own that this instance never read.
    const document = stored(file)
    writeFileSync(file, JSON.stringify({ ...document, forks: [...document.forks, record('elsewhere')] }))

    await registry.forget(['deleted', 'elsewhere'])

    expect(registry.find('deleted')).toBeUndefined()
    expect(registry.operationOf('op-deleted')).toBeUndefined()
    expect(registry.enforcementInstalled('deleted')).toBe(false)
    expect(registry.find('kept')).toBeDefined()
    const after = stored(file)
    expect(after.forks.map(entry => entry.childSessionId)).toEqual(['kept'])
    expect(after.operations.map(entry => entry.key).sort()).toEqual(['op-kept', 'op-reserved'])
  })

  it('drops a pending record of a deleted child and retries a failed removal with the next change', async () => {
    const file = registryFile()
    const registry = new ForkRegistry(file)
    await registry.record(record('deleted'))
    // A directory where the file belongs makes the next commits fail.
    rmSync(file)
    mkdirSync(file)
    await expect(registry.recordOperation(operation('op-pending', 'deleted'))).rejects.toThrow()
    await expect(registry.forget(['deleted'])).rejects.toThrow()
    rmSync(file, { recursive: true, force: true })
    writeFileSync(file, JSON.stringify({ version: 1, forks: [record('deleted')], operations: [operation('op-pending', 'deleted')] }))
    await registry.record(record('later'))
    const after = stored(file)
    expect(after.forks.map(entry => entry.childSessionId)).toEqual(['later'])
    expect(after.operations).toEqual([])
  })
})

function share(shareId: string, sessionIds: readonly string[]): OwnerShare {
  return { shareId, sessionIds } as OwnerShare
}

function deps(shares: readonly OwnerShare[]): SessionDeletionDeps & {
  readonly stop: ReturnType<typeof vi.fn>
  readonly removeSessions: ReturnType<typeof vi.fn>
  readonly forget: ReturnType<typeof vi.fn>
} {
  const stop = vi.fn(() => Promise.resolve({ ok: true as const }))
  const removeSessions = vi.fn(() => Promise.resolve({ shareId: '', sessionIds: [] }))
  const forget = vi.fn(() => Promise.resolve())
  return {
    ownerShares: new Map(shares.map(entry => [entry.shareId, entry])),
    operations: { stop, removeSessions },
    forks: { forget },
    stop, removeSessions, forget,
  }
}

describe('forgetDeletedSessions', () => {
  it('stops a share whose every source is deleted and narrows one that keeps another source', async () => {
    const state = deps([
      share('whole', ['root', 'side']),
      share('partial', ['root', 'other']),
      share('unrelated', ['other']),
    ])
    await forgetDeletedSessions(state, ['root', 'side'], new AbortController().signal)
    expect(state.stop).toHaveBeenCalledExactlyOnceWith({ shareId: 'whole' })
    expect(state.removeSessions).toHaveBeenCalledExactlyOnceWith({ shareId: 'partial', sessionIds: ['root'] })
    expect(state.forget).toHaveBeenCalledExactlyOnceWith(['root', 'side'])
  })

  it('runs every step and reports each failure together', async () => {
    const state = deps([share('first', ['root']), share('second', ['root'])])
    state.stop.mockRejectedValueOnce(new Error('owner state held'))
    state.forget.mockRejectedValueOnce(new Error('registry unwritable'))
    const failure: unknown = await forgetDeletedSessions(state, ['root'], new AbortController().signal).catch((error: unknown) => error)
    if (!(failure instanceof AggregateError)) throw new Error('expected an aggregate clean-up failure')
    expect(failure.errors.map(String)).toEqual(['Error: owner state held', 'Error: registry unwritable'])
    expect(state.stop).toHaveBeenCalledTimes(2)
  })

  it('starts no further step after the deletion stops waiting', async () => {
    const state = deps([share('first', ['root']), share('second', ['root'])])
    const signal = new AbortController()
    state.stop.mockImplementationOnce(() => { signal.abort() })
    await forgetDeletedSessions(state, ['root'], signal.signal)
    expect(state.stop).toHaveBeenCalledTimes(1)
    expect(state.forget).not.toHaveBeenCalled()
  })
})
