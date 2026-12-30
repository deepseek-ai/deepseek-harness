/** Session write lease contention, release, and lock-file residue. The lock's own rules are pinned by the dsh-file-lock suites. @module */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import { SessionWriteLease, LEASE_FILENAME } from '../src/lease.ts'

async function fixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sqlite-lease-'))
  const leases: SessionWriteLease[] = []
  onTestFinished(async () => {
    try { await Promise.all(leases.map(lease => lease.release())) }
    finally { await rm(root, { recursive: true, force: true }) }
  })
  async function acquire(dir = root) {
    const lease = await SessionWriteLease.acquire(dir, SessionId('lease'))
    leases.push(lease)
    return lease
  }
  return { root, acquire }
}

describe('SQLite Session write lease', () => {
  it('excludes a second holder until the first releases its lock', async () => {
    const fixture = await fixtureRoot()
    const first = await fixture.acquire()
    await expect(fixture.acquire()).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await first.release()
    const next = await fixture.acquire()
    await next.release()
    await next.release()
    // POSIX keeps an empty lock file; Windows locks a kernel object and creates no file.
    if (process.platform !== 'win32') expect(await readFile(join(fixture.root, LEASE_FILENAME), 'utf8')).toBe('')
  })

  it('creates the Session directory it locks', async () => {
    const fixture = await fixtureRoot()
    const dir = join(fixture.root, 'project', 'session')
    await fixture.acquire(dir)
    await expect(fixture.acquire(dir)).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
  })
})
