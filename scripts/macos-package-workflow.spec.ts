import { expectDesktopArchive } from './desktop-archive-workflow-test.ts'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

it.each(['macos-package.yml', 'macos-intel-package.yml', 'cua-helper-package-macos.yml'])(
  'queues %s without replacing pending Mac builds',
  (filename) => {
    const workflow = yaml.load(readFileSync(resolve(import.meta.dirname, `../.github/workflows/${filename}`), 'utf8'))
    expect(workflow).toMatchObject({
      concurrency: { group: 'macos-desktop-package', queue: 'max', 'cancel-in-progress': false },
    })
  },
)

describe.each(['arm64', 'x64'])('macOS %s packaging', (arch) => {
  const filename = arch === 'arm64' ? 'macos-package.yml' : 'macos-intel-package.yml'
  const workflow = yaml.load(readFileSync(resolve(import.meta.dirname, `../.github/workflows/${filename}`), 'utf8')) as {
    on: Record<string, unknown>
    permissions: Record<string, string>
    jobs: Record<string, {
      'runs-on': string[]
      env: Record<string, string>
      steps: Array<{
        id?: string
        name?: string
        if?: string
        uses?: string
        run?: string
        env?: Record<string, string>
        with?: Record<string, unknown>
      }>
    }>
  }

  it('archives using the same persistent pnpm store as packaging', () => {
    const cache = (job: string) => workflow.jobs[job]!.steps.find(step => step.name === 'Configure persistent package caches')
    expect(cache('upload-artifact')).toEqual(cache('package'))
    expect(cache('upload-artifact')?.run).toContain('PNPM_CONFIG_STORE_DIR=')
  })

  it('confines signed Mac packaging to manual dispatch and a dedicated Apple Silicon runner', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
    expect(workflow.jobs.package!.env.PACKAGE_VERSION_MODE).toBe("${{ inputs.version_mode == 'follow-dsh' && 'product' || inputs.version_mode == 'build-number' && 'auto' || inputs.version_mode }}")
    expect(workflow.on.workflow_dispatch).toMatchObject({ inputs: {
      update_channel: { default: 'stable', options: ['stable', 'develop', 'nightly'] },
      version_mode: { default: 'default', options: ['default', 'follow-dsh', 'build-number', 'manual'] },
    } })
    expect(workflow.jobs.package).not.toHaveProperty('name')
    expect(workflow.on.workflow_dispatch).toMatchObject({ inputs: { test_release_id: { type: 'string', default: '', required: false } } })
    expect(workflow.on.workflow_dispatch).not.toHaveProperty('inputs.publish')
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(workflow.jobs.package!['runs-on']).toEqual(['self-hosted', 'macOS', 'ARM64', 'dsh-mac-package-trial'])
    const steps = workflow.jobs.package!.steps
    expect(steps.find(step => step.id === 'checkout')?.with).toMatchObject({ 'persist-credentials': false, clean: true })
    for (const step of steps) expect(step.run ?? '').not.toContain('${{ inputs.')
    const uploads = steps.filter(step => step.uses?.startsWith('actions/upload-artifact@'))
    expect(uploads).toHaveLength(1)
    const archive = workflow.jobs['upload-artifact']!
    expect(archive['runs-on']).toEqual(['self-hosted', '${{ needs.package.outputs.runner }}'])
    const installer = archive.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'))!
    expect(uploads[0]?.if).toBe("always() && steps.checkout.outcome == 'success'")
    expect(installer.if).toBe("${{ !cancelled() && steps.archive.outcome == 'success' }}")
    expect(installer.with?.path).toBe('${{ steps.archive.outputs.dmg-path }}')
    expect(installer.with).toMatchObject({ archive: false, overwrite: true, name: '${{ steps.archive.outputs.dmg-name }}' })
  })

  it('defaults to notarization and labels the explicit debugging option', () => {
    expect(workflow.on.workflow_dispatch).toMatchObject({ inputs: { skip_notarization: {
      type: 'boolean', default: false,
      description: '跳过公证和 stapling：仅限内部调试，禁止发布到 test / production 或用于自动更新；需要发布请勿勾选',
    } } })
    const steps = workflow.jobs.package!.steps
    expect(steps.filter(step => step.run?.includes('args+=(--skip-notarization)'))).toHaveLength(2)
  })

  it('retains build inputs outside checkout and run-specific pnpm installations', () => {
    const env = workflow.jobs.package!.env
    expect(JSON.stringify(env)).not.toContain('runner.')
    const steps = workflow.jobs.package!.steps
    const cache = steps.find(step => step.name === 'Configure persistent package caches')!
    expect(cache.env?.DSH_DESKTOP_PACKAGE_CACHE_DIR).toBe('${{ runner.tool_cache }}/dsh-desktop-package-cache')
    expect(cache.run).toContain('PNPM_CONFIG_STORE_DIR=$DSH_DESKTOP_PACKAGE_CACHE_DIR/workspace-pnpm-store')
    expect(cache.run).toContain('DSH_DESKTOP_PACKAGE_CACHE_DIR=$DSH_DESKTOP_PACKAGE_CACHE_DIR')
    expect(steps.indexOf(cache)).toBeLessThan(steps.findIndex(step => step.name === 'Install locked dependencies'))
  })

  it('offers ZIP compression choices with a fast default', () => {
    expect(workflow.on.workflow_dispatch).toMatchObject({ inputs: { compression_level: {
      type: 'choice', options: ['3', '7'], default: '3', required: true,
    } } })
    expect(workflow.jobs.package!.env.PACKAGE_MACOS_ZIP_COMPRESSION_LEVEL).toBe('${{ inputs.compression_level }}')
  })

  it('stages the target Computer Use helper after the configuration check and before packing the runtime', () => {
    const steps = workflow.jobs.package!.steps
    const staging = steps.findIndex(step => step.name === 'Build and stage the notarized Computer Use helper')
    expect(steps[staging]?.env?.CUA_DESKTOP_ARCH).toBe('${{ env.DSH_DESKTOP_TARGET_ARCH }}')
    expect(staging).toBeGreaterThan(steps.findIndex(step => step.name === 'Check packaging configuration and toolchain'))
    expect(staging).toBeLessThan(steps.findIndex(step => step.name === 'Build signed installers'))
    const run = steps[staging]?.run ?? ''
    // Sources whose dsh does not ship the bundle, or that predate helper packaging, skip staging.
    expect(run).toContain("optionalDependencies?.['@deepseek-ai/dsh-cua-macos']")
    expect(run.indexOf("dependencies?.['@deepseek-ai/dsh-cua-bundle']")).toBeLessThan(run.indexOf('scripts/cua-helper/package.ts --out'))
    expect(run.indexOf('[[ ! -f scripts/cua-helper/package.ts ]]')).toBeLessThan(run.indexOf('scripts/cua-helper/package.ts --out'))
    expect(run).toContain('pnpm exec tsx scripts/cua-helper/package.ts --out dist/cua-helper')
    expect(run).toContain('pnpm exec tsx scripts/cua-helper/stage.ts --from dist/cua-helper/extracted')
  })

  it('passes the same target to preparation, packaging and retention', () => {
    const archive = workflow.jobs['upload-artifact']!
    const uploads = expectDesktopArchive(archive, 3)
    expect(archive.steps.find(step => step.id === 'archive')?.run).toContain('archive-desktop-ci.ts --split-macos')
    for (const [index, kind] of ['dmg', 'update', 'metadata'].entries()) {
      expect(uploads[index]?.with).toMatchObject({
        name: '${{ steps.archive.outputs.' + kind + '-name }}',
        path: '${{ steps.archive.outputs.' + (kind + '-path') + ' }}',
        archive: false, overwrite: true, 'if-no-files-found': 'error', 'retention-days': 14,
      })
      expect(uploads[index]?.if).toBe("${{ !cancelled() && steps.archive.outcome == 'success' }}")
    }
    const job = workflow.jobs.package!
    expect(job.env.DSH_DESKTOP_TARGET_PLATFORM).toBe('darwin')
    expect(job.env.DSH_DESKTOP_TARGET_ARCH).toBe(arch)
    const builds = job.steps.filter(step => step.run?.includes('pnpm run package:desktop:mac:'))
    expect(builds).toHaveLength(2)
    for (const step of builds) expect(step.run).toContain(`package:desktop:mac:${arch}`)
    expect(archive.env.DESKTOP_ARCHIVE_NAME).toBe('macos-' + arch + '-${{ needs.package.outputs.mode }}-${{ needs.package.outputs.version }}-${{ github.run_id }}-${{ needs.package.outputs.attempt }}.zip')
    if (arch === 'x64') {
      const rosetta = job.steps.findIndex(step => step.run === 'arch -x86_64 /usr/bin/true')
      expect(rosetta).toBeGreaterThan(-1)
      expect(rosetta).toBeLessThan(job.steps.findIndex(step => step.name === 'Install locked dependencies'))
    }
  })
})
