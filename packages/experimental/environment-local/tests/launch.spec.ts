/**
 * Tests for the launch vector of one execution daemon: its artifact under plain Node, its TypeScript source through the
 * tsx hook that maps workspace imports to `src/`, which is what a lane without built `lib/` needs.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { daemonLaunchArgv, daemonSourceHook } from '../src/launch.ts'

const entry = fileURLToPath(new URL('../src/daemon-entry.ts', import.meta.url))
/** The repository's paths facade, the file the hook must name for any source daemon inside this workspace. */
const repoConfig = fileURLToPath(new URL('../../../../tsconfig.base.json', import.meta.url))
const directories: string[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

/** The registration module a hook URL carries, decoded for assertions. */
function registration(hook: string): string {
  expect(hook.startsWith('data:text/javascript,')).toBe(true)
  return decodeURIComponent(hook.slice('data:text/javascript,'.length))
}

describe('daemon launch vector', () => {
  it('starts a TypeScript entry through the tsx hook pinned to this workspace', () => {
    const [executable, flag, hook, launched] = daemonLaunchArgv('/usr/bin/node', entry)
    expect(executable).toBe('/usr/bin/node')
    expect(flag).toBe('--import')
    expect(launched).toBe(entry)
    const text = registration(hook as string)
    expect(text).toContain('import { register } from "file://')
    expect(text).toContain('/tsx/dist/esm/api/index.mjs"')
    expect(text).toContain(`register({ tsconfig: ${JSON.stringify(repoConfig)} })`)
  })

  it('starts a built artifact under plain Node, with no hook and no paths map', () => {
    const artifact = fileURLToPath(new URL('../lib/daemon.js', import.meta.url))
    expect(daemonLaunchArgv('/usr/bin/node', artifact)).toEqual(['/usr/bin/node', artifact])
    expect(daemonSourceHook(artifact)).toBeUndefined()
  })

  it('adds no hook for a TypeScript entry outside a workspace with a paths map', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-launch-'))
    directories.push(directory)
    const outside = join(directory, 'daemon-entry.ts')
    await mkdir(join(directory, 'nested'))
    await writeFile(outside, 'export {}\n')
    // A directory with no tsconfig.base.json anywhere above it has no paths map to project.
    expect(daemonSourceHook(outside)).toBeUndefined()
    expect(daemonLaunchArgv('/usr/bin/node', outside)).toEqual(['/usr/bin/node', outside])
  })
})
