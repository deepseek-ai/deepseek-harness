import * as fs from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { daemonIdentity } from '../src/daemon.ts'
import { packageVersion } from '../src/version.ts'

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})

describe('daemon identity', () => {
  let directory: string | undefined

  afterEach(async () => {
    vi.mocked(fs.readFileSync).mockClear()
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
    directory = undefined
  })

  it('reads the package version out of the artifact banner it runs', async () => {
    directory = await mkdtemp(join(tmpdir(), 'dsh-identity-'))
    const artifact = join(directory, 'daemon.js')
    await writeFile(artifact, `// dsh-environment-daemon ${JSON.stringify({ version: '9.9.9', protocol: { major: 1, minor: 0 } })}\nrest\n`)
    expect(daemonIdentity(artifact)).toEqual({
      version: '9.9.9', node: process.versions.node, platform: process.platform, path: artifact,
    })
    // A banner that ends the file states the version just the same.
    const unterminated = join(directory, 'unterminated.js')
    await writeFile(unterminated, `// dsh-environment-daemon ${JSON.stringify({ version: '8.0.0' })}`)
    expect(daemonIdentity(unterminated).version).toBe('8.0.0')
  })

  it('names no version for an artifact without a usable banner, or a path it cannot read', async () => {
    directory = await mkdtemp(join(tmpdir(), 'dsh-identity-'))
    for (const [name, contents] of [
      ['plain.js', 'process.exit(0)\n'],
      ['invalid.js', '// dsh-environment-daemon {\n'],
      ['versionless.js', `// dsh-environment-daemon ${JSON.stringify({ protocol: { major: 1, minor: 0 } })}\n`],
      ['empty.js', `// dsh-environment-daemon ${JSON.stringify({ version: '' })}\n`],
    ] as const) {
      const artifact = join(directory, name)
      await writeFile(artifact, contents)
      expect(daemonIdentity(artifact).version).toBe('unknown')
    }
    expect(daemonIdentity(join(directory, 'absent.js')).version).toBe('unknown')
    expect(daemonIdentity(undefined)).toEqual({
      version: 'unknown', node: process.versions.node, platform: process.platform, path: 'unknown',
    })
  })
})

describe('package version', () => {
  afterEach(() => { vi.mocked(fs.readFileSync).mockClear() })

  it('reads this package version from its manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
    expect(packageVersion()).toBe(manifest.version)
  })

  it('names no version when the manifest states none or cannot be read', () => {
    for (const manifest of ['{}', '{"version": ""}', '{"version": 3}']) {
      vi.mocked(fs.readFileSync).mockReturnValueOnce(manifest)
      expect(packageVersion()).toBe('unknown')
    }
    vi.mocked(fs.readFileSync).mockImplementationOnce(() => { throw new Error('no manifest here') })
    expect(packageVersion()).toBe('unknown')
  })
})
