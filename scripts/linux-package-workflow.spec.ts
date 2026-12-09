import { readFileSync } from 'node:fs'
import yaml from 'js-yaml'
import { expect, it } from 'vitest'

it('packages only test/nightly and archives the verified attempt on its original Linux runner', () => {
  const workflow = yaml.load(readFileSync(new URL('../.github/workflows/linux-package.yml', import.meta.url), 'utf8')) as {
    on: { workflow_dispatch: { inputs: Record<string, unknown> } }
    permissions: Record<string, string>
    jobs: Record<string, { if?: string; permissions?: Record<string, string>; concurrency?: Record<string, unknown>; env: Record<string, string>; 'runs-on': string[]; steps: Array<{ uses?: string; with?: Record<string, unknown> }> }>
  }
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
  expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(['test_release_id'])
  expect(workflow.permissions).toEqual({})
  expect(workflow.jobs['runner-check']!.if).toBe("inputs.test_release_id == ''")
  expect(workflow.jobs.package!.if).toBe("inputs.test_release_id != ''")
  expect(workflow.jobs.package!.permissions).toEqual({ contents: 'read' })
  expect(workflow.jobs['upload-artifact']!.permissions).toEqual({ contents: 'read' })
  expect(workflow.jobs.package!['runs-on']).toEqual(['self-hosted', 'Linux', 'X64', 'dsh-linux-package'])
  expect(workflow.jobs.package!.concurrency).toEqual({ group: 'ci4web-package', queue: 'max', 'cancel-in-progress': false })
  expect(workflow.jobs.package!.env).toMatchObject({ DSH_PACKAGING_PRESET: 'test', DSH_DESKTOP_UPDATE_CHANNEL: 'nightly' })
  const archive = workflow.jobs['upload-artifact']!
  expect(archive['runs-on']).toEqual(['self-hosted', '${{ needs.package.outputs.runner }}'])
  expect(archive.env.DESKTOP_PACKAGE_ATTEMPT).toBe('${{ needs.package.outputs.attempt }}')
  expect(archive.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'))?.with?.path).toBe('${{ steps.archive.outputs.path }}')
})
