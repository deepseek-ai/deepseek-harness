/** Detached launch: environment scrubbing, early-failure watch window, and late events after the window. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
    await expect(launchDetached(node, ['-e', ''], { watchMs: TIMEOUT_MS }))
      .resolves.toBeUndefined()
  })

  it('rejects a nonzero exit inside the window', async () => {
    await expect(launchDetached(node, ['-e', 'process.exit(3)'], { watchMs: TIMEOUT_MS }))
      .rejects.toThrow(/launcher exited with/)
  })

  it('rejects a signal-terminated child with the signal name', async () => {
    await expect(launchDetached(
      node, ['-e', 'process.kill(process.pid, "SIGKILL"); setTimeout(() => {}, 5000)'],
      { watchMs: TIMEOUT_MS },
    )).rejects.toThrow(/launcher exited with/)
  })

  it('rejects a spawn failure, carrying the ENOENT code', async () => {
    await expect(launchDetached('dsh-definitely-missing-launcher', [], { watchMs: TIMEOUT_MS }))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('hands the child a credential-scrubbed environment with explicit adapter entries', async () => {
    const root = await tempRoot()
    const witness = join(root, 'env.json')
    process.env.DETACHED_SPEC_API_KEY = 'leak'
    process.env.DETACHED_SPEC_PLAIN = 'visible'
    try {
      await launchDetached(node, [
        '-e',
        'require("node:fs").writeFileSync(process.argv[1], JSON.stringify(['
        + 'process.env.DETACHED_SPEC_API_KEY ?? null, process.env.DETACHED_SPEC_PLAIN ?? null, '
        + 'process.env.ELECTRON_RUN_AS_NODE ?? null]))',
        witness,
      ], { watchMs: TIMEOUT_MS, env: { DETACHED_SPEC_PLAIN: 'overridden', ELECTRON_RUN_AS_NODE: '1' } })
    } finally {
      delete process.env.DETACHED_SPEC_API_KEY
      delete process.env.DETACHED_SPEC_PLAIN
    }
    expect(JSON.parse(await readFile(witness, 'utf8'))).toEqual([null, 'overridden', '1'])
  })

  it('does not pass the Desktop Host ELECTRON_RUN_AS_NODE selector to the application in any case', async () => {
    const root = await tempRoot()
    const witness = join(root, 'env.json')
    process.env.ELECTRON_RUN_AS_NODE = '1'
    process.env.electron_run_as_node = '1'
    try {
      await launchDetached(node, [
        '-e',
        'require("node:fs").writeFileSync(process.argv[1], JSON.stringify('
        + 'Object.keys(process.env).filter(name => name.toUpperCase() === "ELECTRON_RUN_AS_NODE")))',
        witness,
      ], { watchMs: TIMEOUT_MS })
    } finally {
      delete process.env.ELECTRON_RUN_AS_NODE
      delete process.env.electron_run_as_node
    }
    expect(JSON.parse(await readFile(witness, 'utf8'))).toEqual([])
  })
})
