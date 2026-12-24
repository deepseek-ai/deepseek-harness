/** Detached launch: explicit environments, early-failure watch window, and late events after the window. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { launchDetached } from '../src/detached.ts'

const TIMEOUT_MS = 5_000
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-detached-spec-'))
  roots.push(root)
  return root
}

describe('launchDetached', () => {
  const node = process.execPath

  it('resolves when the child exits 0 inside the watch window', async () => {
    await expect(launchDetached(node, ['-e', ''], { baseEnv: {}, watchMs: TIMEOUT_MS }))
      .resolves.toBeUndefined()
  })

  it('rejects a nonzero exit inside the window', async () => {
    await expect(launchDetached(node, ['-e', 'process.exit(3)'], { baseEnv: {}, watchMs: TIMEOUT_MS }))
      .rejects.toThrow(/launcher exited with/)
  })

  it('rejects a signal-terminated child with the signal name', async () => {
    await expect(launchDetached(
      node, ['-e', 'process.kill(process.pid, "SIGKILL"); setTimeout(() => {}, 5000)'],
      { baseEnv: {}, watchMs: TIMEOUT_MS },
    )).rejects.toThrow(/launcher exited with/)
  })

  it('rejects a spawn failure, carrying the ENOENT code', async () => {
    await expect(launchDetached('dsh-definitely-missing-launcher', [], { baseEnv: {}, watchMs: TIMEOUT_MS }))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('uses only the supplied environment and applies explicit overrides after filtering Electron selectors', async () => {
    const witness = join(await tempRoot(), 'env.json')
    await launchDetached(node, [
      '-e',
      'require("node:fs").writeFileSync(process.argv[1], JSON.stringify(['
      + 'process.env.DETACHED_FIXTURE, process.env.DETACHED_OVERRIDE, process.env.ELECTRON_RUN_AS_NODE]))',
      witness,
    ], {
      baseEnv: { DETACHED_FIXTURE: 'supplied', DETACHED_OVERRIDE: 'base', ELECTRON_RUN_AS_NODE: '0' },
      env: { DETACHED_OVERRIDE: 'explicit', ELECTRON_RUN_AS_NODE: '1' },
      watchMs: TIMEOUT_MS,
    })
    expect(JSON.parse(await readFile(witness, 'utf8'))).toEqual(['supplied', 'explicit', '1'])
  })

  it('excludes ambient values and inherited Electron selectors in any case', async ({ onTestFinished }) => {
    const witness = join(await tempRoot(), 'env.json')
    vi.stubEnv('DETACHED_AMBIENT', 'ambient')
    onTestFinished(() => { vi.unstubAllEnvs() })
    await launchDetached(node, [
      '-e',
      'require("node:fs").writeFileSync(process.argv[1], JSON.stringify('
      + 'Object.keys(process.env).filter(name => ["ELECTRON_RUN_AS_NODE", "DETACHED_AMBIENT"].includes(name.toUpperCase()))))',
      witness,
    ], { baseEnv: { ELECTRON_RUN_AS_NODE: '1', electron_run_as_node: '1' }, watchMs: TIMEOUT_MS })
    expect(JSON.parse(await readFile(witness, 'utf8'))).toEqual([])
  })
})
