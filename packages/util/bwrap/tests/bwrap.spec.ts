/**
 * Bubblewrap profile, runner argv, and diagnostic constants. The cases check
 * argument arrays only; `packages/sandbox/sandbox-local/tests/bwrap.e2e.ts`
 * runs the profile under a real `bwrap`.
 */

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SandboxInvalidRootError } from '@deepseek-ai/dsh-sandbox'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import {
  BWRAP_DENIAL_SIGNATURES,
  BWRAP_RUNNER_FAILURE_RULES,
  bwrapProfileArgs,
  bwrapRunnerArgv,
} from '@deepseek-ai/dsh-util-bwrap'
import { temporaryRuntimeMount } from '../src/runtime.ts'

const RO: SandboxPolicy = { mode: 'read-only', workspaceRoot: '/ws' }
const WW: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: '/ws' }

/** The read-only base every profile starts with. */
const BASE = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Create a temp directory removed after the test, returned as spelled by `mkdtemp`. */
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('bwrapProfileArgs', () => {
  it('read-only: whole tree read-only with fresh /dev and private PID-scoped /proc, no writable mounts', () => {
    expect(bwrapProfileArgs(RO)).toEqual(BASE)
  })

  it('read-only ignores explicit extra roots without inspecting them', () => {
    expect(bwrapProfileArgs({ ...RO, additionalWritableRoots: ['/absent-extra'] })).toEqual(BASE)
  })

  it('workspace-write adds an ephemeral /tmp and rebinds a missing workspace root as spelled', () => {
    expect(bwrapProfileArgs(WW)).toEqual([...BASE, '--tmpfs', '/tmp', '--bind', '/ws', '/ws'])
  })

  it('workspace-write binds the canonical workspace and each explicit extra root after the /tmp mount', () => {
    const ws = tempDir('dsh-bwrap-ws-')
    const extra = realpathSync.native(tempDir('dsh-bwrap-extra-'))
    const realWs = realpathSync.native(ws)
    expect(bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [extra] })).toEqual([
      ...BASE, '--tmpfs', '/tmp', '--bind', realWs, realWs, '--bind', extra, extra,
    ])
  })

  it('workspace-write binds a workspace under the temp directory once, even when it is also an extra root', () => {
    const ws = realpathSync.native(tempDir('dsh-bwrap-temp-ws-'))
    expect(bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [ws] })).toEqual([
      ...BASE, '--tmpfs', '/tmp', '--bind', ws, ws,
    ])
  })

  it('workspace-write rejects an extra root that is not a directory', () => {
    const file = join(tempDir('dsh-bwrap-file-'), 'file.txt')
    writeFileSync(file, 'file')
    expect(() => bwrapProfileArgs({ ...WW, additionalWritableRoots: [file] })).toThrow(SandboxInvalidRootError)
  })
})

describe('temporaryRuntimeMount', () => {
  it.each([
    ['/tmp/.mount_dsh123', '/tmp/.mount_dsh123/deepseek-harness', '/tmp/.mount_dsh123/resources/app.asar/dsh/index.js'],
    ['/tmp/appimage_extracted_123', '/tmp/appimage_extracted_123/deepseek-harness', '/tmp/appimage_extracted_123/resources/app.asar/dsh/index.js'],
    ['/tmp/.mount_dsh123/resources', '/tmp/.mount_dsh123/resources/primary-runtime/dependencies/node/bin/node', '/tmp/.mount_dsh123/resources/app.asar/dsh/index.js'],
    ['/tmp/myapp', '/tmp/myapp/bin/node', '/tmp/myapp/share/app/app.js'],
  ])('restores the shared application directory %s read-only', (root, executable, moduleFile) => {
    expect(temporaryRuntimeMount(executable, moduleFile)).toEqual(['--ro-bind', root, root])
  })

  it.each([
    ['/tmp/node', '/tmp/resources/app.asar/index.js'],
    ['/opt/app/node', '/opt/app/resources/app.asar/index.js'],
    ['/tmp/node', '/tmp/project/node_modules/index.js'],
    ['/tmp/app/bin/node', '/tmp/app-other/resources/app.asar/index.js'],
  ])('leaves the private temp directory unchanged for %s with module %s', (executable, moduleFile) => {
    expect(temporaryRuntimeMount(executable, moduleFile)).toEqual([])
  })
})

describe('bwrapRunnerArgv', () => {
  it.each([RO, WW])('prefixes the $mode profile with the bwrap program', (policy) => {
    expect(bwrapRunnerArgv(policy)).toEqual(['bwrap', ...bwrapProfileArgs(policy)])
  })
})

describe('diagnostic constants', () => {
  it('names the EROFS text of a write denied by the read-only binds', () => {
    expect(BWRAP_DENIAL_SIGNATURES).toEqual(['read-only file system'])
  })

  it('identifies a bwrap failure by its fatal prefix on any nonzero exit', () => {
    expect(BWRAP_RUNNER_FAILURE_RULES).toEqual([{ fatalSignatures: ['bwrap: '] }])
  })
})
