/**
 * Tests for the daemon's sandbox layer: what each platform can enforce, what one run's policy resolves to there, the
 * wrap it spawns, and the coded failures a refusal carries. The bwrap expectations are the shipped artifact's own, so
 * they hold on every host; only the functional probe depends on the host's bubblewrap.
 */

import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SandboxInvalidRootError, canonicalPath } from '@deepseek-ai/dsh-sandbox'
import type { ConfinedSandboxMode } from '@deepseek-ai/dsh-sandbox'
import { bwrapProfileArgs } from '@deepseek-ai/dsh-util-bwrap'
import { SANDBOX_UNAVAILABLE } from '../src/errors.ts'
import {
  confinedExec, daemonCapability, execFacts, probeRunner, runSandbox, runnerFailure, sandboxCapability, spawnFailure,
} from '../src/sandbox.ts'
import type { ConfinedRun, RunSandbox } from '../src/sandbox.ts'

/** A workspace that exists, so the policy's roots resolve to it. */
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace(): string {
  const created = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-exec-host-sandbox-')))
  roots.push(created)
  return created
}

const full = { runners: ['bwrap'], enforcement: 'full' } as const
const none = { runners: [], enforcement: 'none' } as const

function confined(mode: ConfinedSandboxMode = 'workspace-write', root = workspace()): ConfinedRun {
  const resolved = runSandbox({ mode, workspaceRoot: root }, full, root)
  if (resolved.mode === 'danger-full-access') throw new Error('a confined policy resolved unconfined')
  return resolved
}

describe('sandbox capability', () => {
  it('probes the platform runners the daemon can carry and reports the rest unusable', () => {
    expect(typeof probeRunner('bwrap')).toBe('boolean')
    // The daemon artifact carries no native launcher, so this runner never confines a run there.
    expect(probeRunner('landlock')).toBe(false)
  })

  it('lists the usable runners of the platform and calls enforcement full exactly when one is usable', () => {
    expect(sandboxCapability('linux', () => true)).toEqual({ runners: ['bwrap'], enforcement: 'full' })
    expect(sandboxCapability('linux', () => false)).toEqual({ runners: [], enforcement: 'none' })
    // A platform with no candidate runner confines nothing, whatever the probe would say.
    expect(sandboxCapability('darwin', () => true)).toEqual({ runners: [], enforcement: 'none' })
  })

  it('probes this process platform for the capability the handshake reports', () => {
    expect(daemonCapability()).toEqual(sandboxCapability(process.platform, probeRunner))
  })
})

describe('run policy resolution', () => {
  it('resolves a caller that names no policy to danger-full-access under the daemon directory', () => {
    expect(runSandbox(undefined, none, '/work')).toEqual({
      mode: 'danger-full-access', enforcement: 'none', workspaceRoot: '/work', additionalWritableRoots: [], writableRoots: [],
    })
  })

  it('keeps the named root of an explicit danger-full-access policy and fences nothing', () => {
    expect(runSandbox({ mode: 'danger-full-access', workspaceRoot: '/ws' }, none, '/work')).toEqual({
      mode: 'danger-full-access', enforcement: 'none', workspaceRoot: '/ws', additionalWritableRoots: [], writableRoots: [],
    })
  })

  it('resolves a confined policy to its runner, its canonical writable roots and full enforcement', () => {
    const root = workspace()
    const extra = workspace()
    expect(runSandbox({
      mode: 'workspace-write', workspaceRoot: root, additionalWritableRoots: [extra],
    }, full, '/work')).toEqual({
      mode: 'workspace-write',
      enforcement: 'full',
      runner: 'bwrap',
      policy: { mode: 'workspace-write', workspaceRoot: root, additionalWritableRoots: [extra] },
      workspaceRoot: root,
      additionalWritableRoots: [extra],
      writableRoots: [root, extra, ...new Set([canonicalPath('/tmp'), canonicalPath(tmpdir())])],
    })
  })

  it('grants no writable root under read-only', () => {
    expect(confined('read-only')).toMatchObject({ mode: 'read-only', writableRoots: [] })
  })

  it('admits a confined policy where no runner is usable without enforcement, fencing its writes and refusing each command', () => {
    const root = workspace()
    const run = runSandbox({ mode: 'workspace-write', workspaceRoot: root }, none, '/work')
    expect(run).toMatchObject({ mode: 'workspace-write', enforcement: 'none', runner: undefined, workspaceRoot: root })
    expect(run.writableRoots).toContain(root)
    const refusal = `sandbox mode "workspace-write" is requested on a ${process.platform} daemon, which has no usable sandbox runner; `
      + 'refusing to run the command unconfined. Install bubblewrap on that host, or switch the caller to danger-full-access.'
    expect(() => confinedExec(['bash', '-c', 'true'], run)).toThrow(refusal)
    expect(() => confinedExec(['bash', '-c', 'true'], run)).toThrow(expect.objectContaining({ code: SANDBOX_UNAVAILABLE }))
  })

  it('refuses an additional writable root that cannot be enforced', () => {
    expect(() => runSandbox({ mode: 'workspace-write', workspaceRoot: workspace(), additionalWritableRoots: ['/absent/root'] }, full, '/work'))
      .toThrow(SandboxInvalidRootError)
  })

})

describe('one run command', () => {
  it('spawns the bare argv of an unconfined run and reports the mode without enforcement', () => {
    const run: RunSandbox = runSandbox(undefined, none, '/work')
    expect(confinedExec(['bash', '-c', 'true'], run)).toBeUndefined()
    expect(execFacts(undefined, run, 0, '')).toEqual({ mode: 'danger-full-access', denied: false })
    const failure = new Error('spawn bash ENOENT')
    expect(spawnFailure(undefined, failure)).toBe(failure)
    expect(runnerFailure(undefined, 1, 'bwrap: profile rejected')).toBeUndefined()
  })

  it('wraps the argv of a confined run and reports its enforcement', () => {
    const run = confined('workspace-write')
    const command = confinedExec(['bash', '-c', 'true'], run)
    expect(command?.run).toMatchObject({ mode: 'workspace-write', enforcement: 'full', runner: 'bwrap' })
    expect(command?.wrap).toEqual({
      argv: ['bwrap', ...bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: run.workspaceRoot }), '--', 'bash', '-c', 'true'],
      enforcement: 'full',
      denialSignatures: ['read-only file system'],
      runnerFailureRules: [{ fatalSignatures: ['bwrap: '] }],
    })
    expect(command === undefined ? undefined : execFacts(command, run, 0, '')).toEqual({
      mode: 'workspace-write', enforcement: 'full', denied: false,
    })
  })

  it('classifies a refused file effect by the runner dialect, and only for a non-zero exit', () => {
    const run = confined('read-only')
    const command = confinedExec(['bash', '-c', 'touch /etc/x'], run)
    expect(command === undefined ? undefined : execFacts(command, run, 1, 'bash: /etc/x: Read-only file system')).toEqual({
      mode: 'read-only', enforcement: 'full', denied: true,
    })
    expect(command === undefined ? undefined : execFacts(command, run, 0, 'read-only file system')).toEqual({
      mode: 'read-only', enforcement: 'full', denied: false,
    })
  })

  it('attributes a runner that refused its profile to the runner, never to the command', () => {
    const run = confined('read-only')
    const command = confinedExec(['bash', '-c', 'true'], run)
    const failure = command === undefined ? undefined : runnerFailure(command, 1, 'bwrap: Creating new namespace failed')
    expect(failure).toMatchObject({ code: SANDBOX_UNAVAILABLE })
    expect(failure?.message).toBe(
      'the bwrap runner failed before the command ran under sandbox mode "read-only": bwrap: Creating new namespace failed. '
      + 'The command did not run; repair that runner on the daemon host, or switch the caller to danger-full-access.',
    )
    // A command that merely prints the dialect text while exiting non-zero is its own failure, not the runner's.
    expect(command === undefined ? undefined : runnerFailure(command, 1, 'error: bwrap: not a profile failure')).toBeDefined()
    expect(command === undefined ? undefined : runnerFailure(command, 0, 'bwrap: ')).toBeUndefined()
  })

  it('attributes a spawn rejection of a confined command to its runner, keeping the rejection as cause', () => {
    const run = confined('workspace-write')
    const command = confinedExec(['bash', '-c', 'true'], run)
    const rejection = Object.assign(new Error('spawn bwrap ENOENT'), { code: 'ENOENT' })
    const failure = command === undefined ? undefined : spawnFailure(command, rejection)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain('the bwrap runner failed before the command ran under sandbox mode "workspace-write": spawn bwrap ENOENT.')
    expect((failure as Error & { code?: string }).code).toBe(SANDBOX_UNAVAILABLE)
    expect((failure as Error).cause).toBe(rejection)
  })
})
