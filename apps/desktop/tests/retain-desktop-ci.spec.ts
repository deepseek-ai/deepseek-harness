import { prepareWebsiteInstaller } from '@deepseek-ai/dsh-desktop-publisher/desktop-website-installer.ts'
import { publishDesktopRelease, type DesktopPublishOperations, type DesktopRemoteObject } from '@deepseek-ai/dsh-desktop-publisher/desktop-publish.ts'
import { rollbackDesktopChannel } from '../scripts/desktop-rollback.ts'
import { prepareDesktopRollout } from '@deepseek-ai/dsh-desktop-publisher/desktop-rollout.ts'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { desktopReleasesRoot, retainDesktopCi, resolveDesktopRetentionRunner } from '../scripts/retain-desktop-ci.ts'
import { verifyRetainedDesktopRelease } from '@deepseek-ai/dsh-desktop-publisher/desktop-release-store.ts'
import { verifyDesktopArchive } from '../scripts/archive-desktop-ci.ts'
import { prepareDesktopPublication } from '../scripts/publish-desktop-ci.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function retainedFixture(target: 'win-x64' | 'win-arm64' | 'mac-x64' | 'mac-arm64', qualification: 'unsigned' | 'signed' | 'notarized' | 'unnotarized') {
  const root = await mkdtemp(join(tmpdir(), 'retain-ci-'))
  roots.push(root)
  const appRoot = join(root, 'checkout')
  const config = join(root, 'packaging')
  const debug = qualification === 'unsigned' || qualification === 'unnotarized'
  const artifacts = join(appRoot, '.desktop-build', 'targets', target, debug ? `${qualification}-artifacts` : 'artifacts')
  await mkdir(artifacts, { recursive: true })
  await mkdir(join(config, 'presets'), { recursive: true })
  await writeFile(join(appRoot, 'package.json'), '{"version":"1.0.0"}')
  await writeFile(join(config, 'presets/test.env'), `DSH_DESKTOP_AUTO_UPDATE_ENV=test\nDOWNLOAD_TEST_RELEASE_ID=${'a'.repeat(32)}\n`)
  const names = debug ? (target.startsWith('win-') ? [`deepseek-harness-1.0.0-${target}-${qualification}.exe`]
    : [`deepseek-harness-1.0.0-${target}-${qualification}.dmg`, `deepseek-harness-1.0.0-${target}-${qualification}.zip`]) : target.startsWith('win-')
    ? [`deepseek-harness-1.0.0-${target}.exe`, `deepseek-harness-1.0.0-${target}.exe.blockmap`, `${target}-release.json`, 'stable.yml']
    : [`deepseek-harness-1.0.0-${target}.dmg`, `deepseek-harness-1.0.0-${target}.zip`, `deepseek-harness-1.0.0-${target}.zip.blockmap`, `${target}-release.json`, 'stable-mac.yml']
  await Promise.all(names.map(name => writeFile(join(artifacts, name), `fixture ${name}`)))
  const env = {
    DSH_DESKTOP_RELEASES_DIR: '', DSH_PACKAGING_CONFIG_DIR: config, DSH_PACKAGING_PRESET: 'test', DSH_DESKTOP_TARGET_PLATFORM: target.startsWith('win-') ? 'win32' : 'darwin',
    DSH_DESKTOP_TARGET_ARCH: target.endsWith('-arm64') ? 'arm64' : 'x64', PACKAGE_SOURCE_REF: 'master', PACKAGE_SOURCE_SHA: 'b'.repeat(40), PACKAGE_VERSION: '1.0.0',
    PACKAGE_SIGNING: qualification === 'unsigned' ? 'unsigned' : 'signed', PACKAGE_SKIP_NOTARIZATION: qualification === 'unnotarized' ? 'true' : 'false', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2',
    GITHUB_STEP_SUMMARY: join(root, 'summary.md'),
    DESKTOP_PUBLISH_RUNNERS: JSON.stringify({ dedicated: { label: 'dsh-dedicated', target: [target] } }),
    GITHUB_REPOSITORY: 'owner/repository', GITHUB_SHA: 'b'.repeat(40), RUNNER_NAME: 'dedicated',
  }
  const directory = await retainDesktopCi(env, appRoot)
  const archiveEnv = { ...env, GITHUB_RUN_ATTEMPT: '3', DESKTOP_RETAINED_DIRECTORY: directory,
    DESKTOP_PACKAGE_ATTEMPT: '2', DESKTOP_PACKAGE_RUNNER: env.RUNNER_NAME }
  return { root, debug, names, env, directory, archiveEnv }
}

const archiveScript = join(import.meta.dirname, '../scripts/archive-desktop-ci.ts')

it.runIf(process.platform === 'darwin' || process.platform === 'win32')('stores installer bytes with local DOS and absolute Unix modification times', async () => {
  const { root, directory, archiveEnv, names } = await retainedFixture('win-x64', 'signed')
  const timestamp = Date.UTC(2026, 9, 23, 8, 2, 43) / 1000
  await utimes(join(directory, 'manifest.json'), timestamp, timestamp)
  const output = join(root, 'archive-output')
  execFileSync(process.execPath, ['--import', 'tsx', archiveScript], {
    env: { ...process.env, ...archiveEnv, TZ: 'TST-3', DESKTOP_ARCHIVE_NAME: 'fixture.zip', GITHUB_OUTPUT: output, RUNNER_TEMP: root },
  })
  const path = (await readFile(output, 'utf8')).trim().slice('path='.length)
  const bytes = await readFile(path)
  const entries = unzipSync(bytes)
  expect(Object.keys(entries)).toEqual(['manifest.json', ...names])
  for (const [name, content] of Object.entries(entries)) expect(Buffer.from(content)).toEqual(await readFile(join(directory, name)))
  // UTC+3 is 11:02:43 on every test host.
  const directoryOffset = bytes.readUInt32LE(bytes.length - 22 + 16)
  expect(bytes.readUInt32LE(directoryOffset)).toBe(0x02014b50)
  const nameLength = bytes.readUInt16LE(directoryOffset + 28)
  expect(bytes.subarray(directoryOffset + 46, directoryOffset + 46 + nameLength).toString('utf8')).toBe('manifest.json')
  expect(bytes.readUInt16LE(directoryOffset + 10)).toBe(0)
  const dosTime = bytes.readUInt16LE(directoryOffset + 12)
  expect([dosTime >>> 11, (dosTime >>> 5) & 63, (dosTime & 31) * 2]).toEqual([11, 2, 42])
  const start = directoryOffset + 46 + nameLength
  const end = start + bytes.readUInt16LE(directoryOffset + 30)
  let unixTime: number | undefined
  for (let offset = start; offset < end; offset += 4 + bytes.readUInt16LE(offset + 2)) {
    if (bytes.readUInt16LE(offset) === 0x5455 && (bytes[offset + 4]! & 1)) unixTime = bytes.readUInt32LE(offset + 5)
  }
  expect(unixTime).toBe(timestamp)
})

it.runIf(process.platform === 'darwin' || process.platform === 'win32')('reports a ZIP creation failure without emitting an upload path', async () => {
  const { root, archiveEnv } = await retainedFixture('win-x64', 'signed')
  const output = join(root, 'archive-output')
  const result = spawnSync(process.execPath, ['--import', 'tsx', archiveScript], { encoding: 'utf8',
    env: { ...process.env, ...archiveEnv, RUNNER_TEMP: root, GITHUB_OUTPUT: output, DESKTOP_ARCHIVE_NAME: 'a'.repeat(256) + '.zip' } })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('desktop archival: ZIP creation failed')
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['../escape.zip', '-option.zip', 'missing-extension', 'missing-output'])('rejects invalid archive settings %s without emitting an upload path', async (name) => {
  const { root, archiveEnv } = await retainedFixture('win-x64', 'signed')
  const output = join(root, 'archive-output')
  const result = spawnSync(process.execPath, ['--import', 'tsx', archiveScript], { encoding: 'utf8',
    env: { ...process.env, ...archiveEnv, RUNNER_TEMP: root, GITHUB_OUTPUT: name === 'missing-output' ? '' : output,
      DESKTOP_ARCHIVE_NAME: name === 'missing-output' ? 'fixture.zip' : name, RUNNER_NAME: 'wrong-machine' } })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('desktop archival: invalid ZIP output settings')
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([
  ['mac-arm64', 'notarized'], ['mac-x64', 'notarized'], ['mac-x64', 'unnotarized'], ['win-x64', 'signed'], ['win-arm64', 'signed'], ['mac-arm64', 'unnotarized'], ['win-x64', 'unsigned'],
] as const)('retains the complete %s %s release without signing or upload credentials', async (target, qualification) => {
  const { debug, names, env, archiveEnv } = await retainedFixture(target, qualification)
  await verifyDesktopArchive(archiveEnv)
  await expect(verifyDesktopArchive({ ...archiveEnv, RUNNER_NAME: 'other' })).rejects.toThrow('wrong original machine')
  await expect(verifyDesktopArchive({ ...archiveEnv, DESKTOP_PACKAGE_ATTEMPT: '3' })).rejects.toThrow('original build')
  const manifest = await verifyRetainedDesktopRelease(desktopReleasesRoot(env), '123', '2')
  expect(manifest.files.map(file => file.name)).toEqual(names)
  expect(manifest.source).toMatchObject({ target, qualification })
  expect(manifest.source.publishRequested).toBeUndefined()
  const summary = await readFile(env.GITHUB_STEP_SUMMARY, 'utf8')
  if (debug) {
    expect(summary).toContain('不能发布到 test 或 production')
    expect(summary).not.toContain('Publish separately')
    await expect(prepareDesktopPublication({ ...env, DESKTOP_PUBLISH_STABLE: 'true', DESKTOP_PUBLISH_ROUTE: JSON.stringify({
      runId: '123', attempt: '2', commit: env.GITHUB_SHA, runnerName: env.RUNNER_NAME, target, preset: 'test', sourceRef: 'master', channel: 'stable',
    }) })).rejects.toThrow('重跑当前发布任务无效')
    await expect(summary).toMatchFileSnapshot(`./expected/retained-${qualification}.md`)
  } else expect(summary).toContain('Publish separately with package_run_id=123 and package_run_attempt=2')
})

it('rejects missing or ambiguous archival routing before packaging starts', () => {
  const env = { RUNNER_NAME: 'dedicated', DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: 'arm64' }
  expect(() => resolveDesktopRetentionRunner(env)).toThrow('DESKTOP_PUBLISH_RUNNERS is required')
  expect(() => resolveDesktopRetentionRunner({ ...env, DESKTOP_PUBLISH_RUNNERS: JSON.stringify({
    dedicated: { label: 'dsh-shared', target: 'mac-arm64' }, other: { label: 'dsh-shared', target: 'mac-arm64' },
  }) })).toThrow('unique artifact routing label')
})

it.runIf(process.platform === 'darwin' || process.platform === 'win32').each([
  ['mac-arm64', 'notarized'], ['mac-x64', 'notarized'], ['mac-arm64', 'unnotarized'], ['mac-x64', 'unnotarized'],
] as const)('splits %s %s installers without changing retained publication inputs', async (target, qualification) => {
  const { root, directory, archiveEnv, names, env } = await retainedFixture(target, qualification)
  const original = await verifyRetainedDesktopRelease(desktopReleasesRoot(env), '123', '2')
  const base = `macos-${target.slice(4)}-${qualification === 'notarized' ? 'signed' : 'unnotarized-debug'}-1.0.0-123-2`
  for (const attempt of ['3', '4']) {
    const output = join(root, `archive-output-${attempt}`)
    execFileSync(process.execPath, ['--import', 'tsx', archiveScript, '--split-macos'], {
      env: { ...process.env, ...archiveEnv, GITHUB_RUN_ATTEMPT: attempt,
        DESKTOP_ARCHIVE_NAME: `${base}.zip`, GITHUB_OUTPUT: output, RUNNER_TEMP: root },
    })
    const outputs = Object.fromEntries((await readFile(output, 'utf8')).trim().split('\n').map((line) => {
      const separator = line.indexOf('=')
      return [line.slice(0, separator), line.slice(separator + 1)]
    }))
    expect(outputs['dmg-name']).toBe(`${base}.dmg`)
    expect(outputs['update-name']).toBe(`${base}-update.zip`)
    expect(outputs['metadata-name']).toBe(`${base}-metadata.zip`)
    for (const [kind, extension] of [['dmg', '.dmg'], ['update', '.zip']]) {
      const name = names.find(file => file.endsWith(extension!))!
      expect(await readFile(outputs[`${kind}-path`]!)).toEqual(await readFile(join(directory, name)))
    }
    const metadata = unzipSync(await readFile(outputs['metadata-path']!))
    expect(Object.keys(metadata)).toEqual(['manifest.json', ...names.filter(name => !/\.(?:dmg|zip)$/u.test(name))])
    for (const [name, bytes] of Object.entries(metadata)) expect(Buffer.from(bytes)).toEqual(await readFile(join(directory, name)))
    expect(await verifyRetainedDesktopRelease(desktopReleasesRoot(env), '123', '2')).toEqual(original)
  }
})

it.each(['wrong-runner', 'corrupted-installer', 'windows'] as const)('emits no split upload paths for %s', async (failure) => {
  const { root, directory, names, archiveEnv } = await retainedFixture(failure === 'windows' ? 'win-x64' : 'mac-arm64', failure === 'windows' ? 'signed' : 'notarized')
  if (failure === 'corrupted-installer') await writeFile(join(directory, names[0]!), 'corrupted')
  const output = join(root, 'archive-output')
  const result = spawnSync(process.execPath, ['--import', 'tsx', archiveScript, '--split-macos'], { encoding: 'utf8',
    env: { ...process.env, ...archiveEnv, RUNNER_NAME: failure === 'wrong-runner' ? 'other' : archiveEnv.RUNNER_NAME,
      DESKTOP_ARCHIVE_NAME: 'fixture.zip', GITHUB_OUTPUT: output, RUNNER_TEMP: root } })
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(failure === 'wrong-runner' ? 'wrong original machine'
    : failure === 'windows' ? 'one DMG and one update ZIP' : 'changed file')
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects unsupported archive arguments without emitting upload paths', async () => {
  const { root, archiveEnv } = await retainedFixture('mac-arm64', 'notarized')
  const output = join(root, 'archive-output')
  const result = spawnSync(process.execPath, ['--import', 'tsx', archiveScript, '--unknown'], { encoding: 'utf8',
    env: { ...process.env, ...archiveEnv, DESKTOP_ARCHIVE_NAME: 'fixture.zip', GITHUB_OUTPUT: output, RUNNER_TEMP: root } })
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('desktop archival: usage: archive-desktop-ci.ts [--split-macos]')
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([
  ['test', 'nightly'], ['production', 'stable'], ['production', 'develop'], ['production', 'nightly'],
] as const)('retains and publishes a verified %s/%s AppImage from the selected clean commit', async (preset, channel) => {
  const production = preset === 'production'
  const metadata = `${channel}-linux.yml`
  const root = await mkdtemp(join(tmpdir(), 'linux-retain-'))
  roots.push(root)
  const target = 'linux-x64'
  const artifacts = join(root, '.desktop-build', 'targets', target, 'artifacts')
  const config = join(root, 'config')
  const origin = production ? 'https://download.deepseek.com' : 'https://updates.example.com'
  const id = 'a'.repeat(32)
  const prefix = production ? 'dsh-desk' : `dsh-desk/${id}`
  const commit = 'b'.repeat(40)
  const filename = 'deepseek-harness-1.0.0-linux-x86_64.AppImage'
  const env = {
    DSH_PACKAGING_CONFIG_DIR: config, DSH_PACKAGING_PRESET: preset, DSH_DESKTOP_UPDATE_CHANNEL: channel,
    DSH_DESKTOP_TARGET_PLATFORM: 'linux', DSH_DESKTOP_TARGET_ARCH: 'x64', PACKAGE_SOURCE_REF: 'master',
    PACKAGE_SOURCE_SHA: commit, PACKAGE_VERSION: '1.0.0', GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'c'.repeat(40), RUNNER_NAME: 'linux',
    DESKTOP_PUBLISH_RUNNERS: JSON.stringify({ linux: { label: 'dsh-linux', target } }),
  }
  await mkdir(artifacts, { recursive: true })
  await mkdir(join(config, 'presets'), { recursive: true })
  await mkdir(join(config, 'publishing'))
  await writeFile(join(config, `publishing/${preset}.json`), JSON.stringify({ origin, bucket: 'test-123', credentialsFile: join(root, 'absent'),
    ...(production ? { githubApp: { clientId: 'fixture', privateKeyFile: join(root, 'key') } } : {}) }))
  await writeFile(join(config, `presets/${preset}.env`), production ? 'DSH_DESKTOP_AUTO_UPDATE_ENV=production\n' : `DSH_DESKTOP_AUTO_UPDATE_ENV=test\nDOWNLOAD_TEST_ORIGIN=${origin}\nDOWNLOAD_TEST_RELEASE_ID=${id}\n`)
  await writeFile(join(root, 'package.json'), '{"version":"1.0.0"}')
  const record = { schemaVersion: 1, target, environment: preset, channel, version: '1.0.0',
    publicUrl: `${origin}/${prefix}/feeds/linux-x64/`, commit, dirty: false }
  const payload = Buffer.from('AppImage fixture')
  const entry = { url: filename, size: payload.length, sha512: createHash('sha512').update(payload).digest('base64') }
  const yaml = (file = entry) => JSON.stringify({ version: record.version, files: [file], packages: { x64: { path: 'stale.7z' } } })
  await writeFile(join(artifacts, filename), payload)
  await writeFile(join(artifacts, 'deepseek-harness-0.9.0-linux-x86_64.AppImage'), payload)
  await writeFile(join(artifacts, 'other-linux.yml'), yaml())
  const completionPath = join(artifacts, 'linux-x64-release.json')
  await writeFile(completionPath, JSON.stringify(record))
  await expect(retainDesktopCi(env, root)).rejects.toThrow(metadata)
  for (const invalid of [{ size: payload.length + 1 }, { sha512: 'incorrect' }, { url: '../other.AppImage' }]) {
    await writeFile(join(artifacts, metadata), yaml({ ...entry, ...invalid }))
    await expect(retainDesktopCi(env, root)).rejects.toThrow()
  }
  await writeFile(join(artifacts, metadata), yaml())
  await expect(retainDesktopCi({ ...env, PACKAGE_SOURCE_SHA: env.GITHUB_SHA }, root)).rejects.toThrow('identity')
  await expect(readFile(join(root, 'releases/1/1/manifest.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(completionPath, JSON.stringify({ ...record, dirty: true }))
  await expect(retainDesktopCi(env, root)).rejects.toThrow('completion record')
  await writeFile(completionPath, JSON.stringify(record))
  const directory = await retainDesktopCi(env, root)
  const manifest = await verifyRetainedDesktopRelease(desktopReleasesRoot(env), '1', '1')
  expect(manifest.files.map(file => file.name)).toEqual([filename, metadata, 'linux-x64-release.json'])
  const inputs = { ...env, DESKTOP_PUBLISH_ROUTE: JSON.stringify(manifest.source), DESKTOP_PUBLISH_NIGHTLY: 'true' }
  const selected = await prepareDesktopPublication({ ...inputs, DESKTOP_PUBLISH_DEVELOP: 'true', DESKTOP_PUBLISH_STABLE: 'true' }, async () => {})
  expect(selected.plans.map(({ plan }) => plan.artifacts[1]?.key)).toEqual(
    ['stable', 'develop', 'nightly'].map(name => `${prefix}/feeds/linux-x64/${name}-linux.yml`),
  )
  if (channel === 'stable') {
    const installer = await prepareWebsiteInstaller(directory, manifest, { ...selected.route, runnerLabel: 'dsh-linux' }, 'owner/repo', 'test-123')
    try {
      expect(installer.plan.publicUrl).toBe('https://download.deepseek.com/desktop/dsh-latest-linux-x64.AppImage')
      expect(installer.contentDisposition).toContain(filename)
    } finally {
      await installer.handle.close()
    }
  } else {
    await expect(prepareDesktopPublication({ ...inputs, DESKTOP_UPLOAD_WEBSITE: 'true' })).rejects.toThrow('stable')
  }
  const rollout = await prepareDesktopRollout(directory, manifest, { DSH_DESKTOP_AUTO_UPDATE_ENV: preset, DOWNLOAD_PROD_COS_BUCKET: 'test-123', DOWNLOAD_TEST_COS_BUCKET: 'test-123',
    DOWNLOAD_TEST_ORIGIN: origin, DOWNLOAD_TEST_RELEASE_ID: id }, 'nightly')
  expect(rollout.expected).not.toContain('stale.7z')
  const objects = new Map<string, DesktopRemoteObject>()
  const writes: string[] = []
  const operations: DesktopPublishOperations = {
    transport: {
      async read(key) { return objects.get(key) ?? null },
      async put(file, digest) {
        writes.push(file.key)
        objects.set(file.key, { ...digest, ...(file.contents === undefined ? {} : { contents: file.contents }) })
      },
    },
    async record() {},
  }
  for (const options of [{}, { rollbackChannel: 'nightly' as const }]) {
    const { plan } = await prepareDesktopPublication(inputs, async () => {}, options)
    expect(plan?.artifacts.map(file => file.key)).toEqual([`${prefix}/bin/linux-x64/${filename}`, `${prefix}/feeds/linux-x64/nightly-linux.yml`])
    if (!plan) throw new Error('missing Linux nightly plan')
    const keys = plan.artifacts.map(file => file.key)
    if (options.rollbackChannel) {
      const newer = 'version: 2.0.0'
      objects.set(keys[1]!, { contents: newer, size: newer.length, sha512: createHash('sha512').update(newer).digest('base64') })
      await rollbackDesktopChannel(plan, '2.0.0', true, operations)
      expect(writes).toEqual([...keys, keys[1]])
    } else {
      await publishDesktopRelease(plan, operations)
      expect(writes).toEqual(keys)
    }
    expect(plan.artifacts[1]?.contents).toBe(rollout.expected)
    expect(plan?.artifacts[1]?.contents).toContain(`${origin}/${prefix}/bin/linux-x64/${filename}`)
  }
})
