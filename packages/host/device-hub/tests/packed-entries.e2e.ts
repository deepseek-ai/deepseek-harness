/** Loads the public Host entries from the published package and checks its compiler maps. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { glob, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { pnpmInvocation } from '../../../../scripts/pnpm-invocation.ts'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const run = promisify(execFile)

it.skipIf(!existsSync(join(packageRoot, 'lib/index.js')))('loads the packed Host and identity entries and resolves their source maps', { retry: 0 }, async (test) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-device-hub-pack-'))
  test.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const options = { signal: test.signal, timeout: test.task.timeout }
  const pack = pnpmInvocation(['pack', '--pack-destination', root])
  await run(pack.command, pack.args, { ...options, cwd: packageRoot })
  const [archive] = await readdir(root)
  expect(archive).toMatch(/\.tgz$/u)
  await run('tar', ['-xzf', join(root, archive!), '-C', root], options)

  const consumer = join(root, 'package')
  await symlink(join(packageRoot, 'node_modules'), join(root, 'node_modules'), 'junction')
  await run(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import DeviceHub from '@deepseek-ai/dsh-device-hub'
    import { browserProfileId } from '@deepseek-ai/dsh-device-hub/identity'
    assert.equal(typeof DeviceHub, 'function')
    assert.equal(browserProfileId('f97ff18e-3076-4629-8768-7972bf420123'), '53a9955f-6589-8fcc-ad09-52beb86f4c40')
  `], { ...options, cwd: consumer })

  for await (const file of glob('lib/types/**/*.map', { cwd: consumer })) {
    const map = JSON.parse(await readFile(join(consumer, file), 'utf8')) as { sourceRoot?: string; sources: string[] }
    for (const source of map.sources) {
      expect(existsSync(resolve(consumer, dirname(file), map.sourceRoot ?? '', source)), file).toBe(true)
    }
  }
})
