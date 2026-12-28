import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as yaml from 'js-yaml'
import { expect, it } from 'vitest'

it('delegates only master push tips and manual refreshes with exactly the two Pages App secrets', () => {
  const workflow = yaml.load(readFileSync(resolve(import.meta.dirname, '../.github/workflows/api-map-master.yml'), 'utf8')) as {
    on: Record<string, unknown>
    permissions: unknown
    concurrency?: unknown
    jobs: unknown
  }
  expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch'])
  expect(workflow.on.push).toEqual({ branches: ['master'] })
  expect(workflow.on.workflow_dispatch).toMatchObject({ inputs: { commit: { type: 'string', required: false } } })
  expect(workflow.concurrency).toBeUndefined()
  expect(workflow.permissions).toEqual({ contents: 'read' })
  expect(workflow.jobs).toEqual({
    publish: {
      if: "github.repository == 'deepseek-harness/deepseek-harness' && github.ref == 'refs/heads/master' && !github.event.deleted",
      uses: 'deepseek-harness/dsh-api-map-pages/.github/workflows/api-map-master.yml@dev/api-map-viewer',
      with: { commit: "${{ inputs.commit || '' }}" },
      secrets: {
        DSH_DIFF_PAGES_APP_ID: '${{ secrets.DSH_DIFF_PAGES_APP_ID }}',
        DSH_DIFF_PAGES_APP_PRIVATE_KEY: '${{ secrets.DSH_DIFF_PAGES_APP_PRIVATE_KEY }}',
      },
    },
  })
})
