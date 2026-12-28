import type { ForgeProvider } from '@deepseek-ai/dsh-experimental-forge'
import { expect, it } from 'vitest'
import { GitLabProvider } from '../src/provider.ts'
import { fakeGlab, HOST, json } from './fixtures.ts'

/** Dotted paths of every optional group and member of a forge provider. */
const OPTIONAL = [
  'status.snapshotBatchSize', 'status.fetchChecks', 'status.briefs', 'status.briefs.briefBatchSize',
  'actions.changeState', 'actions.setAutoMerge', 'actions.updateBranch', 'actions.rerunChecks', 'actions.reviewers',
  'code.mergeBase', 'code.history',
  'review', 'review.read', 'review.write', 'review.submit', 'review.viewed',
  'discussion', 'discussion.readDescription', 'discussion.readActivity', 'discussion.addComment',
  'viewer',
]

/** The optional groups and members `provider` leaves out. */
function omitted(provider: ForgeProvider): string[] {
  return OPTIONAL.filter((path) => {
    let value: unknown = provider
    for (const key of path.split('.')) value = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
    return value === undefined
  })
}

it('declares every optional group and member except brief reads, batch sizes, and viewed marks', () => {
  const subject = new GitLabProvider(fakeGlab(() => json({})).run, [HOST], {
    maxOutputBytes: 8_000_000, maxReviewThreads: 1000, maxCommits: 250, statusBatchSize: 2, maxConcurrentRequests: 2,
    maxCachedVersionBytes: 1_000_000,
  })

  expect(omitted(subject)).toEqual(['status.snapshotBatchSize', 'status.briefs', 'status.briefs.briefBatchSize', 'review.viewed'])
})
