/** The published collection plugin is usable by an independent Loader consumer. */
import { readFile } from 'node:fs/promises'
import { cpus, platform, release, totalmem } from 'node:os'
import { resolve } from 'node:path'
import { runLoaderSmoke, LOADER_SMOKE_TEST_TIMEOUT_MS } from '@deepseek-ai/dsh-loader-smoke'
import { expect, it } from 'vitest'

it('collects actual local machine data through a separately loaded consumer', async () => {
  const driver = resolve(import.meta.dirname, 'fixtures/loader.ts')
  let captured: unknown
  await runLoaderSmoke({
    label: 'device information collector', tempDirPrefix: 'dsh-device-info-',
    binScript: driver, libBinScript: driver,
    configPath: resolve(import.meta.dirname, 'fixtures/collector.cordis.yml'),
    tsconfigPath: resolve(import.meta.dirname, '../../../../tsconfig.base.json'),
    inspect: async (cwd) => { captured = JSON.parse(await readFile(resolve(cwd, 'device-info.json'), 'utf8')) },
  })
  let name: string = platform()
  if (name === 'darwin') name = 'macos'
  else if (name === 'win32') name = 'windows'
  expect(captured).toMatchObject({
    source: 'system', platform: name, processArchitecture: process.arch,
    kernelRelease: release(), totalMemoryBytes: totalmem(), logicalCpuCount: cpus().length,
  })
  expect(captured).not.toHaveProperty('deviceId')
  expect(captured).not.toHaveProperty('hostname')
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
