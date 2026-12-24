import type { ForgeProvider } from '@deepseek-ai/dsh-experimental-forge'
import { expect, it } from 'vitest'
import { GitHubProvider } from '../src/provider.ts'

/** Dotted paths of every optional group and member of a forge provider. */
const OPTIONAL = [
  'status.snapshotBatchSize', 'status.fetchChecks', 'status.briefs', 'status.briefs.briefBatchSize',
  'actions.changeState', 'actions.setAutoMerge', 'actions.updateBranch', 'actions.rerunChecks', 'actions.reviewers',
  'code.mergeBase', 'code.history',
  'review', 'review.read', 'review.write', 'review.submit', 'review.viewed',
  'discussion', 'discussion.readDescription', 'discussion.readActivity', 'discussion.addComment',
  'viewer',
]

/** The optional groups and members `provider` declares. */
function declared(provider: ForgeProvider): string[] {
  return OPTIONAL.filter((path) => {
    let value: unknown = provider
    for (const key of path.split('.')) value = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
    return value !== undefined
  })
}

it('declares every optional group and member of a forge provider', () => {
  const subject = new GitHubProvider(() => Promise.resolve({ exitCode: 0, stdout: '', stderr: '' }), ['github.com'], {
    maxOutputBytes: 8_388_608, maxReviewThreads: 1_000, snapshotBatchSize: 8, briefBatchSize: 25,
    maxCommits: 250, maxViewedFiles: 3_000, maxViewerItems: 50,
  })

  expect(declared(subject)).toEqual(OPTIONAL)
  expect([subject.status.snapshotBatchSize, subject.status.briefs.briefBatchSize]).toEqual([8, 25])
})
