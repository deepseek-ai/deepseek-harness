import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { load } from 'js-yaml'
import { createDesktopUploadPlan } from '../scripts/desktop-upload-plan.ts'
import { desktopUpdateMetadataFilename } from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'
import type { DesktopPackageTargetName } from '../scripts/package-target.ts'
import { createDesktopCos } from '@deepseek-ai/dsh-desktop-publisher/desktop-cos.ts'
import { uploadDesktopRelease } from '../scripts/desktop-upload-run.ts'
import { startCosLoopback } from '../../desktop-publisher/tests/cos-loopback.ts'

const temporaryDirectories: string[] = []
const TEST_ORIGIN = 'https://desktop-updates.example.com'
const TEST_BUCKET = 'test-download-bucket-1250000000'
const RELEASE_ID = '0123456789abcdef0123456789abcdef'
const PRODUCTION_BUCKET = 'production-download-bucket-1250000000'
const require = createRequire(import.meta.url)
const { createBlockmap } = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder.js') as {
  createBlockmap: (file: string, target: object, packager: { info: { emitArtifactBuildCompleted(event: object): Promise<void> } },
    safeArtifactName: string) => Promise<{ size: number; sha512: string }>
}

interface Fixture {
  readonly repositoryRoot: string
  readonly appRoot: string
  readonly artifactsRoot: string
  readonly environment: NodeJS.ProcessEnv
}

function digest(contents: string): string {
  return createHash('sha512').update(contents).digest('base64')
}

async function fixture(
  target: DesktopPackageTargetName,
  version = '1.2.3',
  environment: 'test' | 'production' = 'test',
  channel: 'nightly' | 'stable' | 'develop' = 'nightly',
): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-upload-'))
  temporaryDirectories.push(root)
  const repositoryRoot = join(root, 'repository')
  const appRoot = join(repositoryRoot, 'apps', 'desktop')
  const artifactsRoot = join(appRoot, '.desktop-build', 'artifacts')
  await mkdir(artifactsRoot, { recursive: true })
  await writeFile(join(repositoryRoot, 'package.json'), `${JSON.stringify({ version })}\n`)
  await writeFile(join(appRoot, 'package.json'), `${JSON.stringify({ version })}\n`)

  const [os, arch] = target.split('-') as ['mac' | 'win', 'arm64' | 'x64']
  const base = `deepseek-harness-${version}-${os}-${arch}`
  const origin = environment === 'test'
    ? TEST_ORIGIN
    : 'https://download.deepseek.com'
  await writeFile(join(artifactsRoot, `${target}-release.json`), `${JSON.stringify({
    schemaVersion: 1,
    channel,
    target,
    version,
    environment,
    publicUrl: `${origin}/dsh-desk/${environment === 'test' ? `${RELEASE_ID}/` : ''}feeds/${target}/`,
  })}\n`)

  if (os === 'mac') {
    const zip = 'signed macOS ZIP fixture'
    await writeFile(join(artifactsRoot, `${base}.zip`), zip)
    await writeFile(join(artifactsRoot, `${base}.zip.blockmap`), 'blockmap')
    await writeFile(join(artifactsRoot, `${base}.dmg`), 'notarized DMG fixture')
    await writeFile(join(artifactsRoot, desktopUpdateMetadataFilename(version, 'darwin', channel)), `${JSON.stringify({
      version,
      path: `${base}.zip`,
      files: [{ url: `${base}.zip`, size: Buffer.byteLength(zip), sha512: digest(zip) }],
    })}\n`)
  }
  else {
    const executable = 'signed NSIS executable fixture'
    await writeFile(join(artifactsRoot, `${base}.exe`), executable)
    const info = await createBlockmap(join(artifactsRoot, `${base}.exe`), {},
      { info: { emitArtifactBuildCompleted: async () => {} } }, `${base}.exe`)
    expect(Object.hasOwn(info, 'blockMapSize')).toBe(false)
    await writeFile(join(artifactsRoot, desktopUpdateMetadataFilename(version, 'win32', channel)), `${JSON.stringify({
      version,
      path: `${base}.exe`,
      files: [{
        url: `${base}.exe`,
        ...info,
      }],
    })}\n`)
  }
  return {
    repositoryRoot,
    appRoot,
    artifactsRoot,
    environment: environment === 'test'
      ? {
        DSH_DESKTOP_UPDATE_CHANNEL: channel,
        DSH_DESKTOP_AUTO_UPDATE_ENV: 'test',
        DOWNLOAD_TEST_ORIGIN: TEST_ORIGIN,
        DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
        DOWNLOAD_TEST_COS_BUCKET: TEST_BUCKET,
      }
      : {
        DSH_DESKTOP_UPDATE_CHANNEL: channel,
        DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
        DOWNLOAD_PROD_COS_BUCKET: PRODUCTION_BUCKET,
      },
  }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(async path => rm(path, {
    recursive: true,
    force: true,
  })))
})

describe('desktop upload plan', () => {
  it('uploads only the selected latest installer to each deployment using the existing COS transport', async () => {
    const published = []
    for (const environment of ['production', 'test'] as const) {
      for (const target of ['mac-arm64', 'mac-x64', 'win-x64'] as const) {
        const paths = await fixture(target, '1.2.3', environment, 'stable')
        const plan = await createDesktopUploadPlan(target, { ...paths, latest: true })
        const loopback = await startCosLoopback()
        try {
          const cos = createDesktopCos({ secretId: 'fixture-id', secretKey: 'fixture-secret' })
          loopback.redirect(cos)
          const directory = await uploadDesktopRelease(plan, cos, join(paths.appRoot, 'records'))
          expect(plan.artifacts).toHaveLength(1)
          const artifact = plan.artifacts[0]!
          expect(loopback.requests).toHaveLength(1)
          const request = loopback.requests[0]!
          expect(request.method).toBe('PUT')
          expect(request.path).toBe(`/${artifact.key}`)
          expect(request.body).toEqual(await readFile(artifact.path))
          expect(request.headers['content-disposition']).toBe(`attachment; filename="deepseek-harness-1.2.3-${target}.${target === 'win-x64' ? 'exe' : 'dmg'}"`)
          expect(JSON.parse(await readFile(join(directory, 'result.json'), 'utf8'))).toMatchObject({
            success: true, confirmedPuts: 1, publicReadback: 'not-performed',
          })
          published.push({ environment, target, bucket: plan.bucket, publicUrl: plan.publicUrl,
            filename: artifact.filename, key: artifact.key, contentType: artifact.contentType,
            channelMetadata: artifact.channelMetadata })
        } finally {
          await loopback.close()
        }
      }
    }
    await expect(`${JSON.stringify(published, null, 2)}\n`).toMatchFileSnapshot('./expected/latest-installer-uploads.json')
  })

  it('allows an explicitly selected production prerelease at the fixed installer URL', async () => {
    const paths = await fixture('win-x64', '1.2.3-alpha.4', 'production', 'stable')
    const plan = await createDesktopUploadPlan('win-x64', { ...paths, latest: true })
    expect(plan.version).toBe('1.2.3-alpha.4')
    expect(plan.artifacts).toHaveLength(1)
    expect(plan.artifacts[0]).toMatchObject({
      path: join(paths.artifactsRoot, 'deepseek-harness-1.2.3-alpha.4-win-x64.exe'),
      key: 'desktop/dsh-latest-windows-x64.exe', channelMetadata: false,
      contentDisposition: 'attachment; filename="deepseek-harness-1.2.3-alpha.4-win-x64.exe"',
    })
  })

  it.each(['completion', 'deployment', 'checksum'] as const)('rejects invalid %s before planning a latest upload', async (failure) => {
    const paths = await fixture('win-x64', '1.2.3', 'production', 'stable')
    if (failure === 'completion') await rm(join(paths.artifactsRoot, 'win-x64-release.json'))
    if (failure === 'deployment') Object.assign(paths.environment, {
      DSH_DESKTOP_AUTO_UPDATE_ENV: 'test', DOWNLOAD_TEST_ORIGIN: TEST_ORIGIN,
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID, DOWNLOAD_TEST_COS_BUCKET: TEST_BUCKET,
    })
    if (failure === 'checksum') {
      const path = join(paths.artifactsRoot, 'deepseek-harness-1.2.3-win-x64.exe')
      await writeFile(path, Buffer.alloc((await readFile(path)).length))
    }
    await expect(createDesktopUploadPlan('win-x64', { ...paths, latest: true }))
      .rejects.toThrow(failure === 'checksum' ? /SHA-512/u : /completion record/u)
  })

  it.each(['test', 'production'] as const)('isolates stable-channel packages from nightly in %s', async (environment) => {
    const nightly = await createDesktopUploadPlan('win-x64', { ...await fixture('win-x64', '1.2.3', environment, 'nightly'), stagingPercentage: 10 })
    const stable = await createDesktopUploadPlan('win-x64', { ...await fixture('win-x64', '1.2.3', environment, 'stable'), stagingPercentage: 10 })
    expect(stable.artifacts.filter(file => file.channelMetadata).map(file => file.filename)).toEqual(['stable.yml'])
    expect(nightly.artifacts.filter(file => file.channelMetadata).map(file => file.filename)).toEqual(['nightly.yml'])
    expect(stable.artifacts.every(file => !nightly.artifacts.some(other => other.key === file.key))).toBe(true)
    for (const plan of [nightly, stable]) {
      expect(plan.artifacts.find(file => file.channelMetadata)!.contents).toContain('stagingPercentage: 10')
    }
  })

  it.each(['mac-arm64', 'mac-x64', 'win-x64'] as const)('publishes manually selected prereleases on stable for %s', async (target) => {
    const summaries: { environment: string; version: string; keys: string[] }[] = []
    for (const environment of ['test', 'production'] as const) {
      for (const version of ['1.2.3-alpha.1', '1.2.3-rc.1']) {
        const plan = await createDesktopUploadPlan(target, await fixture(target, version, environment, 'stable'))
        expect(plan.version).toBe(version)
        const feed = plan.artifacts.find(file => file.channelMetadata)!
        expect(feed.filename).toBe(target === 'win-x64' ? 'stable.yml' : 'stable-mac.yml')
        const payload = plan.artifacts.find(file => file.filename.endsWith(target === 'win-x64' ? '.exe' : '.zip'))!
        expect(payload.key).toContain(`/bin/${target}/stable/`)
        expect(load(feed.contents!)).toMatchObject({ version, files: [{
          url: `${environment === 'test' ? TEST_ORIGIN : 'https://download.deepseek.com'}/${payload.key}`,
        }] })
        summaries.push({ environment, version, keys: plan.artifacts.map(file => file.key) })
      }
    }
    await expect(`${JSON.stringify(summaries, null, 2)}\n`).toMatchFileSnapshot(`./expected/stable-prerelease-${target}.json`)
  })

  it('publishes fixed feeds referencing versioned binaries without overriding CDN cache policy', async () => {
    const paths = await fixture('win-x64', '1.2.3', 'production')
    const plan = await createDesktopUploadPlan('win-x64', paths)
    expect(plan.artifacts.map(artifact => artifact.key)).toEqual([
      'dsh-desk/bin/win-x64/deepseek-harness-1.2.3-win-x64.exe',
      'dsh-desk/bin/win-x64/deepseek-harness-1.2.3-win-x64.exe.blockmap',
      'dsh-desk/feeds/win-x64/nightly.yml',
    ])
    expect(load(plan.artifacts[2]!.contents!)).toMatchObject({
      version: '1.2.3',
      files: [{
        url: 'https://download.deepseek.com/dsh-desk/bin/win-x64/deepseek-harness-1.2.3-win-x64.exe',
        sha512: digest('signed NSIS executable fixture'),
      }],
    })
    expect(plan.artifacts.every(artifact => !('cacheControl' in artifact))).toBe(true)
  })

  it('validates macOS artifacts and puts channel metadata last', async () => {
    const paths = await fixture('mac-arm64')
    const plan = await createDesktopUploadPlan('mac-arm64', paths)
    expect(plan).toMatchObject({
      environment: 'test',
      version: '1.2.3',
      publicUrl: `https://desktop-updates.example.com/dsh-desk/${RELEASE_ID}/feeds/mac-arm64/`,
      bucket: TEST_BUCKET,
    })
    expect(plan.artifacts.map(artifact => artifact.filename)).toEqual([
      'deepseek-harness-1.2.3-mac-arm64.dmg',
      'deepseek-harness-1.2.3-mac-arm64.zip',
      'deepseek-harness-1.2.3-mac-arm64.zip.blockmap',
      'nightly-mac.yml',
    ])
    expect(plan.artifacts.at(-1)).toMatchObject({
      channelMetadata: true,
    })
  })

  it.each(['mac-arm64', 'mac-x64', 'win-x64'] as const)('publishes every %s object and YAML reference inside the test release directory', async (target) => {
    const paths = await fixture(target)
    const plan = await createDesktopUploadPlan(target, paths)
    const prefix = `dsh-desk/${RELEASE_ID}`
    const payload = plan.artifacts.find(artifact => artifact.filename.endsWith(target === 'win-x64' ? '.exe' : '.zip'))!
    for (const artifact of plan.artifacts) {
      expect(artifact.key).toBe(`${prefix}/${artifact.channelMetadata ? 'feeds' : 'bin'}/${target}/${artifact.filename}`)
      if (artifact.channelMetadata) {
        expect(load(artifact.contents!)).toMatchObject({
          path: `${TEST_ORIGIN}/${payload.key}`,
          files: [{ url: `${TEST_ORIGIN}/${payload.key}` }],
        })
      }
    }
    await expect(JSON.stringify(plan.artifacts.map(({ key, contents }) => ({ key, contents })), null, 2) + '\n')
      .toMatchFileSnapshot(`./expected/test-release-upload-${target}.json`)
  })

  it('publishes the ARM64 installer and its update feed under win-arm64', async () => {
    const plan = await createDesktopUploadPlan('win-arm64', await fixture('win-arm64'))
    const prefix = `dsh-desk/${RELEASE_ID}`
    const installer = `${prefix}/bin/win-arm64/deepseek-harness-1.2.3-win-arm64.exe`
    const feed = plan.artifacts.find(file => file.channelMetadata)!
    expect(feed.key).toBe(`${prefix}/feeds/win-arm64/nightly.yml`)
    expect(load(feed.contents!)).toMatchObject({ files: [{ url: `${TEST_ORIGIN}/${installer}` }] })
    expect(plan.artifacts.map(file => file.key)).toContain(installer)
  })

  it('rejects an x64 completion record copied into an ARM64 release', async () => {
    const arm = await fixture('win-arm64')
    const intel = await fixture('win-x64')
    await writeFile(join(arm.artifactsRoot, 'win-arm64-release.json'), await readFile(join(intel.artifactsRoot, 'win-x64-release.json')))
    await expect(createDesktopUploadPlan('win-arm64', arm)).rejects.toThrow(/does not match/u)
  })

  it('rejects a changed or missing release ID before uploading a completed package', async () => {
    const paths = await fixture('mac-arm64')
    await expect(createDesktopUploadPlan('mac-arm64', {
      ...paths, environment: { ...paths.environment, DOWNLOAD_TEST_RELEASE_ID: 'a'.repeat(32) },
    })).rejects.toThrow(/completion record/u)
    await expect(createDesktopUploadPlan('mac-arm64', {
      ...paths, environment: { ...paths.environment, DOWNLOAD_TEST_RELEASE_ID: undefined },
    })).rejects.toThrow(/DOWNLOAD_TEST_RELEASE_ID/u)
  })

  it('uploads the prerelease channel metadata emitted by electron-builder', async () => {
    const paths = await fixture('mac-arm64', '1.2.3-alpha.4')
    const plan = await createDesktopUploadPlan('mac-arm64', paths)
    expect(plan.artifacts.map(artifact => artifact.filename)).toEqual([
      'deepseek-harness-1.2.3-alpha.4-mac-arm64.dmg',
      'deepseek-harness-1.2.3-alpha.4-mac-arm64.zip',
      'deepseek-harness-1.2.3-alpha.4-mac-arm64.zip.blockmap',
      'nightly-mac.yml',
    ])
  })

  it('validates the Windows installer with the emitted external blockmap and production destination', async () => {
    const paths = await fixture('win-x64', '2.0.0', 'production')
    const plan = await createDesktopUploadPlan('win-x64', paths)
    expect(plan.artifacts.map(artifact => artifact.filename)).toEqual([
      'deepseek-harness-2.0.0-win-x64.exe',
      'deepseek-harness-2.0.0-win-x64.exe.blockmap',
      'nightly.yml',
    ])
    expect(plan).toMatchObject({
      publicUrl: 'https://download.deepseek.com/dsh-desk/feeds/win-x64/',
      bucket: PRODUCTION_BUCKET,
    })
  })

  it.each(['missing', 'empty'])('rejects a %s Windows blockmap before publishing its feed', async (condition) => {
    const paths = await fixture('win-x64')
    const path = join(paths.artifactsRoot, 'deepseek-harness-1.2.3-win-x64.exe.blockmap')
    if (condition === 'missing') await rm(path)
    else await writeFile(path, '')
    await expect(createDesktopUploadPlan('win-x64', paths)).rejects.toThrow(/missing or empty artifact.*\.exe\.blockmap/u)
  })

  it('rejects a completed build from another dsh version or deployment', async () => {
    const paths = await fixture('mac-x64')
    await writeFile(join(paths.repositoryRoot, 'package.json'), '{"version":"1.2.4"}\n')
    await writeFile(join(paths.appRoot, 'package.json'), '{"version":"1.2.4"}\n')
    await expect(createDesktopUploadPlan('mac-x64', paths)).rejects.toThrow(/completion record.*1\.2\.4/u)

    const productionPaths = await fixture('mac-x64', '1.2.3', 'production')
    await expect(createDesktopUploadPlan('mac-x64', {
      ...productionPaths,
      environment: {
        DSH_DESKTOP_AUTO_UPDATE_ENV: 'test',
        DOWNLOAD_TEST_ORIGIN: TEST_ORIGIN,
        DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
        DOWNLOAD_TEST_COS_BUCKET: TEST_BUCKET,
      },
    })).rejects.toThrow(/completion record.*test/u)
  })

  it('validates retained builds against their original product version after the checkout advances', async () => {
    const paths = await fixture('mac-arm64', '1.2.3')
    await writeFile(join(paths.repositoryRoot, 'package.json'), '{"version":"2.0.0"}\n')
    await writeFile(join(paths.appRoot, 'package.json'), '{"version":"2.0.0"}\n')
    await expect(createDesktopUploadPlan('mac-arm64', paths)).rejects.toThrow(/completion record/u)
    const plan = await createDesktopUploadPlan('mac-arm64', { ...paths, packagedProductVersion: '1.2.3' })
    expect(plan.version).toBe('1.2.3')
    await expect(createDesktopUploadPlan('mac-arm64', { ...paths, packagedProductVersion: '1.2.4' }))
      .rejects.toThrow(/completion record/u)
    await writeFile(join(paths.artifactsRoot, 'deepseek-harness-1.2.3-mac-arm64.zip'), 'tampered')
    await expect(createDesktopUploadPlan('mac-arm64', { ...paths, packagedProductVersion: '1.2.3' }))
      .rejects.toThrow(/size.*metadata/u)
  })

  it('rejects stale architecture metadata and modified updater bytes', async () => {
    const paths = await fixture('mac-arm64')
    const metadataPath = join(paths.artifactsRoot, 'nightly-mac.yml')
    const zipPath = join(paths.artifactsRoot, 'deepseek-harness-1.2.3-mac-arm64.zip')
    await writeFile(zipPath, 'modified')
    await expect(createDesktopUploadPlan('mac-arm64', paths)).rejects.toThrow(/size.*metadata/u)

    const x64 = 'wrong architecture'
    await writeFile(metadataPath, `${JSON.stringify({
      version: '1.2.3',
      files: [{
        url: 'deepseek-harness-1.2.3-mac-x64.zip',
        size: Buffer.byteLength(x64),
        sha512: digest(x64),
      }],
    })}\n`)
    await expect(createDesktopUploadPlan('mac-arm64', paths)).rejects.toThrow(/mac-arm64\.zip/u)
  })

  it('decouples target publication channels from the packaged channel marker', async () => {
    const stablePaths = await fixture('mac-arm64', '1.2.3-rc.1', 'production', 'stable')
    const toNightly = await createDesktopUploadPlan('mac-arm64', {
      ...stablePaths,
      packagedChannel: 'stable',
      stagingPercentage: 25,
      environment: { ...stablePaths.environment, DSH_DESKTOP_UPDATE_CHANNEL: 'nightly' },
    })
    expect(toNightly.artifacts.map(artifact => artifact.key)).toEqual([
      'dsh-desk/bin/mac-arm64/deepseek-harness-1.2.3-rc.1-mac-arm64.dmg',
      'dsh-desk/bin/mac-arm64/deepseek-harness-1.2.3-rc.1-mac-arm64.zip',
      'dsh-desk/bin/mac-arm64/deepseek-harness-1.2.3-rc.1-mac-arm64.zip.blockmap',
      'dsh-desk/feeds/mac-arm64/nightly-mac.yml',
    ])
    expect(load(toNightly.artifacts[3]!.contents!)).toMatchObject({
      version: '1.2.3-rc.1',
      stagingPercentage: 25,
      files: [{ url: 'https://download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-1.2.3-rc.1-mac-arm64.zip' }],
    })
    await expect(createDesktopUploadPlan('mac-arm64', {
      ...stablePaths,
      packagedChannel: 'nightly',
      environment: { ...stablePaths.environment, DSH_DESKTOP_UPDATE_CHANNEL: 'nightly' },
    })).rejects.toThrow(/completion record/u)
  })
})


it.each(['nightly', 'develop'] as const)('rejects %s builds at fixed installer URLs even when targeting stable', async (channel) => {
  for (const target of ['mac-arm64', 'win-x64'] as const) {
    const paths = await fixture(target, '1.2.3', 'production', channel)
    await expect(createDesktopUploadPlan(target, { ...paths, latest: true }))
      .rejects.toThrow('fixed installer must be built for stable')
    await expect(createDesktopUploadPlan(target, { ...paths, latest: true, packagedChannel: channel,
      environment: { ...paths.environment, DSH_DESKTOP_UPDATE_CHANNEL: 'stable' },
    })).rejects.toThrow('fixed installer must be built for stable')
  }
})
