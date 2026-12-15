import { readFileSync } from 'node:fs'
import yaml from 'js-yaml'
import { expect, it } from 'vitest'

it('packages selected Linux releases and archives the verified attempt on its original Linux runner', () => {
  const workflow = yaml.load(readFileSync(new URL('../.github/workflows/linux-package.yml', import.meta.url), 'utf8')) as {
    on: { workflow_dispatch: { inputs: Record<string, unknown> } }
    permissions: Record<string, string>
    jobs: Record<string, { if?: string; permissions?: Record<string, string>; concurrency?: Record<string, unknown>; env: Record<string, string>; 'runs-on': string[]; steps: Array<{ uses?: string; with?: Record<string, unknown> }> }>
  }
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
  expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(['source_ref', 'preset', 'update_channel', 'version_mode', 'build_version', 'test_release_id', 'runner_check_only'])
  expect(workflow.permissions).toEqual({})
  expect(workflow.jobs['runner-check']!.if).toBe('inputs.runner_check_only')
  expect(workflow.jobs.package!.if).toBe('${{ !inputs.runner_check_only }}')
  expect(workflow.jobs.package!.permissions).toEqual({ contents: 'read' })
  expect(workflow.jobs['upload-artifact']!.permissions).toEqual({ contents: 'read' })
  expect(workflow.jobs.package!['runs-on']).toEqual(['self-hosted', 'Linux', 'X64', 'dsh-linux-package'])
  expect(workflow.jobs.package!.concurrency).toEqual({ group: 'ci4web-package', queue: 'max', 'cancel-in-progress': false })
  expect(workflow.jobs.package!.env).toMatchObject({
    DSH_PACKAGING_PRESET: '${{ inputs.preset }}', DSH_DESKTOP_UPDATE_CHANNEL: '${{ inputs.update_channel }}',
    PACKAGE_SOURCE_REF: '${{ inputs.source_ref }}', PACKAGE_VERSION_MODE: '${{ inputs.version_mode }}',
    PACKAGE_BUILD_VERSION: '${{ inputs.build_version }}',
  })
  expect(workflow.on.workflow_dispatch.inputs).toMatchObject({
    preset: { options: ['test', 'production'], default: 'test' },
    update_channel: { options: ['stable', 'develop', 'nightly'], default: 'stable' },
    version_mode: { options: ['default', 'follow-dsh', 'build-number', 'manual'] },
  })
  expect(workflow.jobs.package!.steps).toContainEqual(expect.objectContaining({
    id: 'checkout', with: expect.objectContaining({ ref: '${{ inputs.source_ref }}' }),
  }))
  expect(workflow.jobs.package!.steps).toContainEqual(expect.objectContaining({
    id: 'retained', env: expect.objectContaining({ PACKAGE_SOURCE_SHA: '${{ steps.checkout.outputs.commit }}' }),
  }))
  const archive = workflow.jobs['upload-artifact']!
  expect(archive['runs-on']).toEqual(['self-hosted', '${{ needs.package.outputs.runner }}'])
  expect(archive.env.DESKTOP_PACKAGE_ATTEMPT).toBe('${{ needs.package.outputs.attempt }}')
  expect(archive.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'))?.with?.path).toBe('${{ steps.archive.outputs.path }}')
})

it('shares the workspace store across jobs and reserves packaging caches for the build', () => {
  const { jobs } = yaml.load(readFileSync(new URL('../.github/workflows/linux-package.yml', import.meta.url), 'utf8')) as {
    jobs: Record<string, { steps: Array<{ env?: Record<string, string>; uses?: string; run?: string }> }>
  }
  for (const name of ['package', 'upload-artifact']) {
    const steps = jobs[name]!.steps
    const setup = steps.findIndex(step => step.uses?.startsWith('pnpm/action-setup@'))
    const cache = steps.slice(0, setup).find(step => step.env?.CACHE_ROOT)
    expect(cache?.env?.CACHE_ROOT).toBe('${{ runner.tool_cache }}/dsh-desktop-package-cache')
    expect(cache?.run).toContain('PNPM_CONFIG_STORE_DIR=$CACHE_ROOT/workspace-pnpm-store')
    if (name === 'package') {
      expect(cache?.run).toContain('DSH_DESKTOP_PACKAGE_CACHE_DIR=$CACHE_ROOT')
      expect(cache?.run).toContain('ELECTRON_BUILDER_CACHE=$CACHE_ROOT/electron-builder')
    } else {
      expect(cache?.run).not.toMatch(/DSH_DESKTOP_PACKAGE_CACHE_DIR|ELECTRON_BUILDER_CACHE/)
    }
  }
})
