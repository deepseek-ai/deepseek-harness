import assert from 'node:assert/strict'
import test from 'node:test'

import { reviewTargetFromEvent, reviewTargetOutput } from './resolve-review-target.mjs'
import { HEAD_SHA, operatorEvent, operatorResponse, pullRequestEvent } from './review-fixtures.mjs'

const repository = { full_name: 'deepseek-harness/deepseek-harness' }
const pull = ({ state = 'open', draft = false, base = { ref: 'release/dsh-1.2.3' } } = {}) => ({
  number: 42,
  state,
  draft,
  user: { login: 'author', node_id: 'author-id' },
  head: { sha: HEAD_SHA },
  base,
})

const readApiFor = expectedPull => async (path) => {
  assert.equal(path, '/repos/deepseek-harness/deepseek-harness/pulls/42')
  return expectedPull
}

test('resolves the current pull request target from every machine workflow event', async () => {
  const events = [
    pullRequestEvent(),
    {
      repository,
      issue: { number: 42, pull_request: {}, state: 'open' },
    },
    {
      repository,
      workflow_run: {
        path: '.github/workflows/weighted-approval-review-event.yml',
        event: 'pull_request_review',
        conclusion: 'success',
        head_sha: HEAD_SHA,
        display_title: 'weighted-approval-review-event:42',
        pull_requests: [{ number: 42 }],
      },
    },
    { repository, inputs: { pull_number: '42' } },
  ]
  for (const event of events) {
    assert.deepEqual(await reviewTargetFromEvent({ event, readApi: readApiFor(pull()) }), {
      number: 42,
      headSha: HEAD_SHA,
      baseBranch: 'release/dsh-1.2.3',
      author: 'author',
      draft: false,
    })
  }
})

test('passes the verified Operator from the current PR description to review coverage', async () => {
  const current = operatorEvent().pull_request
  const target = await reviewTargetFromEvent({
    event: operatorEvent({ body: 'Operator: @previous' }),
    readApi: async path => {
      if (path === '/graphql') return operatorResponse(current.body)
      return readApiFor(current)(path)
    },
  })
  assert.equal(reviewTargetOutput(target).pr_author, 'Turtle1999')
})

test('formats the target as step outputs', () => {
  assert.deepEqual(reviewTargetOutput({
    number: 42,
    headSha: HEAD_SHA,
    baseBranch: 'master',
    author: 'author',
    draft: true,
  }), {
    found: 'true',
    pull_number: '42',
    head_sha: HEAD_SHA,
    base_branch: 'master',
    pr_author: 'author',
    draft: 'true',
  })
  assert.deepEqual(reviewTargetOutput(null), { found: 'false' })
})

test('skips issues, closed pull requests, and requests without a valid base branch', async () => {
  assert.equal(await reviewTargetFromEvent({
    event: { repository, issue: { number: 7, pull_request: null } },
    readApi: async () => assert.fail('a non-pull-request issue must not call the API'),
  }), null)
  assert.equal(await reviewTargetFromEvent({
    event: pullRequestEvent(),
    readApi: readApiFor(pull({ state: 'closed' })),
  }), null)
  await assert.rejects(reviewTargetFromEvent({
    event: pullRequestEvent(),
    readApi: readApiFor(pull({ base: {} })),
  }), /no valid base branch/u)
  await assert.rejects(reviewTargetFromEvent({
    event: pullRequestEvent(),
    readApi: readApiFor(pull({ base: { ref: 'bad\nref' } })),
  }), /no valid base branch/u)
})
