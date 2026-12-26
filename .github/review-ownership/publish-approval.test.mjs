import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  effectiveReviewDecisions,
  evaluateApproval as evaluateWithHistory,
} from './check-approval.mjs'
import {
  APPROVAL_BOT_LOGIN,
  APPROVAL_BOT_USER_ID,
  approvalEventFromWorkflowDispatch,
  isPublisherReview,
  isStatusComment,
  parseReviewResult,
  runApprovalCheck as runPublisher,
} from './publish-approval.mjs'
import {
  ACTIONS_BOT,
  APPROVAL_BOT,
  HEAD_SHA,
  PUBLISHER,
  STATUS_MARKER,
  accountUser,
  comment,
  delegationApi,
  evaluateDelegation,
  operatorEvent,
  operatorResponse,
  pullRequestEvent,
  reviewResult,
  statusComment,
} from './review-fixtures.mjs'

const policySource = readFileSync(new URL('approval-policy.json', import.meta.url), 'utf8')
const withoutComments = api => (path, options) =>
  path.includes('/comments?') ? [] : api(path, options)
const evaluateApproval = options => evaluateWithHistory({ getMergedCount: async () => 0, ...options, readApi: withoutComments(options.readApi) })
const runWithHistory = options => runPublisher(options)
const runApprovalCheck = options => runWithHistory({ getMergedCount: async () => 0, ...options })
const noOwnership = async () => ({ totalLines: 0, reviewerLines: {} })
const OLD_SHA = 'abcdef1234567890abcdef1234567890abcdef12'

const review = (login, state, submitted_at = '2026-09-14T00:00:00Z', id = 10, commit_id = HEAD_SHA) => ({
  user: accountUser(login), state, submitted_at, id, commit_id,
})
const publisherReview = (state = 'APPROVED', id = 200, commit_id = HEAD_SHA) => ({
  user: accountUser(PUBLISHER.login), state, submitted_at: '2026-09-14T00:00:00Z', id, commit_id,
  body: `${STATUS_MARKER}\nWeighted approval satisfied.`,
})

// The read token owns repository reads, the approval App installation token owns only the
// status-comment mutations, and the machine-user PAT owns only identity verification and review
// writes. Each caller rejects every path owned by the other two.
function pilotApis({
  reviews = [], comments = [], permissions = {}, currentHead = HEAD_SHA,
  currentState = 'open', currentDraft = false, currentTitle, currentBase, events = [],
  submittedReview = { id: 200, state: 'APPROVED', commit_id: HEAD_SHA, user: { ...PUBLISHER } },
  identity = { ...PUBLISHER },
  createdUser = { ...APPROVAL_BOT },
  dismissal = id => ({ id, state: 'DISMISSED' }),
} = {}) {
  const readCalls = []
  const commentCalls = []
  const reviewCalls = []
  let nextCommentId = 500
  const pull = () => ({
    ...pullRequestEvent({ title: currentTitle, base: currentBase }).pull_request,
    state: currentState, draft: currentDraft, head: { sha: currentHead },
  })
  const readApi = async (path, options = {}) => {
    const method = options.method ?? 'GET'
    readCalls.push({ path, method, body: options.body })
    if (path === '/user') throw new Error('the read token must not verify the machine identity')
    if (method !== 'GET' && path !== '/graphql') throw new Error(`the read token must not write ${path}`)
    if (path.includes('/reviews?')) return reviews
    const permission = /\/collaborators\/([^/]+)\/permission$/u.exec(path)
    if (permission) return { permission: permissions[decodeURIComponent(permission[1]).toLowerCase()] ?? 'write' }
    if (path.includes('/comments?')) return comments
    if (path.includes('/events?')) return events
    if (path.endsWith('/pulls/42')) return pull()
    throw new Error(`unexpected read API path ${path}`)
  }
  const commentApi = async (path, options = {}) => {
    const method = options.method ?? 'GET'
    commentCalls.push({ path, method, body: options.body })
    const commentPath = /\/issues\/comments\/([0-9]+)$/u.exec(path)
    if (path.endsWith('/issues/42/comments') && method === 'POST') {
      const created = { id: nextCommentId++, user: { ...createdUser }, body: options.body.body }
      comments.push(created)
      return created
    }
    if (commentPath && method === 'DELETE') {
      const index = comments.findIndex(entry => entry.id === Number(commentPath[1]))
      if (index >= 0) comments.splice(index, 1)
      return undefined
    }
    if (commentPath && method === 'PATCH') {
      const existing = comments.find(entry => entry.id === Number(commentPath[1]))
      if (!existing) throw new Error(`unknown comment ${commentPath[1]}`)
      existing.body = options.body.body
      return existing
    }
    throw new Error(`unexpected comment API path ${path}`)
  }
  const reviewApi = async (path, options = {}) => {
    const method = options.method ?? 'GET'
    reviewCalls.push({ path, method, body: options.body })
    if (path === '/user') return identity
    if (path.endsWith('/pulls/42/reviews') && method === 'POST') return submittedReview
    const dismissalPath = /\/reviews\/([0-9]+)\/dismissals$/u.exec(path)
    if (dismissalPath && method === 'PUT') return dismissal(Number(dismissalPath[1]))
    throw new Error(`unexpected review API path ${path}`)
  }
  return { readApi, commentApi, reviewApi, readCalls, commentCalls, reviewCalls, comments }
}

test('pins the approval App, workflow, and machine identities and their record markers', () => {
  assert.equal(APPROVAL_BOT_USER_ID, 345_756_341)
  assert.equal(APPROVAL_BOT_LOGIN, 'dsh-weighted-approval[bot]')
  assert.equal(APPROVAL_BOT.id, APPROVAL_BOT_USER_ID)
  assert.equal(APPROVAL_BOT.login, APPROVAL_BOT_LOGIN)
  assert.equal(ACTIONS_BOT.id, 41_898_282)
  assert.equal(PUBLISHER.id, 359_032_549)
  assert.equal(isStatusComment(statusComment()), true)
  assert.equal(isPublisherReview(publisherReview()), true)
})

test('recognizes a status comment only when the approval App authors it with the marker first', () => {
  assert.equal(isStatusComment({ ...statusComment(), body: `${STATUS_MARKER}\n## Weighted approval` }), true)
  for (const body of [
    `Quoted status:\n${STATUS_MARKER}\n## Weighted approval`,
    `The marker ${STATUS_MARKER} appears in prose.`,
    `${STATUS_MARKER} trailing text`,
    'no marker',
  ]) {
    assert.equal(isStatusComment({ id: 91, body, user: { ...APPROVAL_BOT } }), false, body)
  }
  assert.equal(isStatusComment({ id: 92, body: `${STATUS_MARKER}\nstatus`, user: accountUser('reviewer') }), false)
  assert.equal(isStatusComment({ id: 93, body: `${STATUS_MARKER}\nstatus`, user: { id: String(APPROVAL_BOT.id) } }), false)
  assert.equal(isStatusComment({ id: 94, body: `${STATUS_MARKER}\nstatus` }), false)
  assert.equal(isStatusComment({ id: 95, user: { ...APPROVAL_BOT } }), false)
  assert.equal(isStatusComment({ id: 96, body: `${STATUS_MARKER}\nstatus`, user: { ...ACTIONS_BOT } }), false)
  assert.equal(isStatusComment({ id: 97, body: `${STATUS_MARKER}\nstatus`, user: { ...PUBLISHER } }), false)
  assert.equal(isStatusComment(null), false)
  assert.equal(isStatusComment([]), false)
})

test('recognizes a machine review by account and marker anywhere in its body', () => {
  assert.equal(isPublisherReview(publisherReview()), true)
  assert.equal(isPublisherReview({ ...publisherReview(), body: `Quoted marker ${STATUS_MARKER}` }), true)
  assert.equal(isPublisherReview({ ...publisherReview(), user: accountUser('reviewer') }), false)
  assert.equal(isPublisherReview({ ...publisherReview(), body: 'manual machine review' }), false)
  assert.equal(isPublisherReview({ ...publisherReview(), body: undefined }), false)
  assert.equal(isPublisherReview({ state: 'APPROVED' }), false)
})

test('rejects reviews without immutable account IDs', () => {
  for (const user of [{ login: 'writer' }, { login: 'writer', id: 0 }, { login: 'writer', id: '7' }]) {
    assert.throws(() => effectiveReviewDecisions([{ user, state: 'APPROVED' }]), /no valid account ID/u)
  }
})

test('parses review results and treats unsupported or malformed results as unavailable', () => {
  assert.deepEqual(parseReviewResult(JSON.stringify(reviewResult())), reviewResult())
  assert.deepEqual(parseReviewResult('{"schemaVersion":1,"complete":false,"markdown":"Ask @dev-a","extra":true}'), {
    schemaVersion: 1,
    complete: false,
    markdown: 'Ask dev-a',
  })
  for (const source of [
    undefined,
    '',
    'not json',
    'null',
    '[]',
    '{}',
    JSON.stringify({ schemaVersion: 2, complete: true, markdown: 'status' }),
    JSON.stringify({ schemaVersion: 1, complete: 'true', markdown: 'status' }),
    JSON.stringify({ schemaVersion: 1, complete: true }),
    JSON.stringify({ schemaVersion: 1, complete: true, markdown: '  ' }),
  ]) {
    assert.equal(parseReviewResult(source), null, String(source))
  }
})

test('includes the review result in a pending status comment', async () => {
  const { readApi, commentApi, commentCalls } = pilotApis()
  await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewResultAuthor: '',
    reviewResult: reviewResult({ markdown: '### Review coverage\n\nAsk @dev-a to review' }),
    write: () => {},
  })
  const body = commentCalls.find(call => call.path.endsWith('/issues/42/comments'))?.body.body
  assert.ok(typeof body === 'string')
  assert.match(body, /## Weighted approval:/u)
  assert.match(body, /## \(Optional\) Review coverage\n\nAsk dev-a to review/u)
  assert.doesNotMatch(body, /@dev-a/u)
  assert.match(body, /The review coverage is advisory; it does not block the weighted approval\./u)
  assert.match(body, /removed when the weighted policy holds and the review coverage is complete or unavailable/u)
})

test('labels headed and headingless review coverage as optional without duplicating its heading', async () => {
  const content = 'Ask @dev-a to review\n\n### Source files\n\n- `packages/client/a/src/index.ts`'
  for (const markdown of [content, `### Review coverage\n\n${content}`, `### Review coverage\r\n\r\n${content}`]) {
    const { readApi, commentApi, comments } = pilotApis()
    await runApprovalCheck({
      event: pullRequestEvent(),
      policySource,
      getOwnership: noOwnership,
      readApi,
      commentApi,
      reviewResult: reviewResult({ markdown }),
      write: () => {},
    })
    assert.equal(comments[0].body, `${STATUS_MARKER}
## Weighted approval: 0/2 points

Counted approvals:
- (none)

Author credit: 0 points.

2 more approval points are required.

## (Optional) Review coverage

Ask dev-a to review

### Source files

- \`packages/client/a/src/index.ts\`

The review coverage is advisory; it does not block the weighted approval.

This comment is updated on each evaluation and removed when the weighted policy holds and the review coverage is complete or unavailable.
`)
  }
})

test('marks review coverage unavailable when no result was published', async () => {
  const { readApi, commentApi, commentCalls } = pilotApis()
  await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  const body = commentCalls.find(call => call.path.endsWith('/issues/42/comments'))?.body.body
  assert.match(String(body), /## \(Optional\) Review coverage\n\nUnavailable: this evaluation did not produce a review result\./u)
})

test('comments a write-capable change request while ignoring the author and read-only reviewers', async () => {
  const { readApi, commentApi, readCalls, commentCalls } = pilotApis({
    reviews: [
      review('turtle1999', 'APPROVED'),
      review('blocker', 'CHANGES_REQUESTED'),
      review('reader', 'CHANGES_REQUESTED'),
      review('author', 'CHANGES_REQUESTED'),
    ],
    permissions: { reader: 'read' },
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent({ author: 'author' }),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  assert.equal(result.points, 2)
  assert.deepEqual(result.blockers, ['blocker'])
  assert.deepEqual(result.ignoredReviewers, ['reader'])
  const created = commentCalls.find(call => call.path.endsWith('/issues/42/comments'))
  assert.equal(created?.method, 'POST')
  assert.match(created.body.body, /2\/2 points/u)
  assert.match(created.body.body, /^## Blocking change requests\n\n- @blocker$/mu)
  assert.match(created.body.body, /Reviews without write access are not counted: @reader\./u)
  assert.equal(created.body.body.split('\n', 1)[0], STATUS_MARKER)
  assert.ok(readCalls.every(call => call.method === 'GET'))
})

test('keeps delegation and ignored-reviewer details in the weighted score section when reviews block approval', async () => {
  const readApi = delegationApi({
    comments: [comment('turtle1999', '/delegate @writer')],
    reviews: [review('blocker', 'CHANGES_REQUESTED'), review('reader', 'CHANGES_REQUESTED')],
    permissions: { reader: 'read' },
  })
  const { commentApi, comments } = pilotApis()
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  assert.deepEqual(result.blockers, ['blocker'])
  assert.equal(result.delegations[0].approved, false)
  const sections = comments[0].body.split('\n## ')
  assert.equal(sections.length, 4)
  assert.equal(sections[1].trim(), `Weighted approval: 0/2 points

Counted approvals:
- (none)

2 more approval points are required.

Delegated reviews awaited:
- @writer for @turtle1999

Reviews without write access are not counted: @reader.`)
  assert.equal(sections[2].trim(), 'Blocking change requests\n\n- @blocker')
  assert.match(sections[3], /^\(Optional\) Review coverage\n/u)
})

test('submits the approving review and removes a stale status comment', async () => {
  const output = []
  const { readApi, commentApi, reviewApi, readCalls, reviewCalls, commentCalls, comments } = pilotApis({
    reviews: [review('turtle2099', 'APPROVED')],
    comments: [statusComment()],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi,
    reviewResult: reviewResult({ complete: true }),
    write: line => output.push(line),
  })
  assert.equal(result.state, 'success')
  assert.equal(output[0], 'Author credit: not evaluated (reviewer points suffice).')
  assert.equal(output[1], 'Approval score: 2/2.')
  const removal = commentCalls.find(call => call.path.endsWith('/issues/comments/90'))
  assert.equal(removal?.method, 'DELETE')
  assert.equal(comments.length, 0)
  assert.ok(!readCalls.some(call => call.method !== 'GET'))
  const approval = readCalls.find(call => call.path.endsWith('/pulls/42/reviews') && call.method === 'POST')
  assert.equal(approval, undefined)
  const submitted = reviewCalls.find(call => call.path.endsWith('/pulls/42/reviews') && call.method === 'POST')
  assert.equal(submitted?.body.event, 'APPROVE')
  assert.equal(submitted.body.commit_id, HEAD_SHA)
  assert.match(submitted.body.body, /Weighted approval satisfied: 2\/2 points\./u)
  assert.match(submitted.body.body, /- @turtle2099: 2 points/u)
  assert.deepEqual(reviewCalls.map(call => `${call.method} ${call.path}`), [
    'GET /user',
    'POST /repos/deepseek-harness/deepseek-harness/pulls/42/reviews',
  ])
  assert.ok(!commentCalls.some(call => call.path.endsWith('/issues/42/comments') && call.method === 'POST'))
})

test('approves but keeps the comment while review coverage remains incomplete', async () => {
  const { readApi, commentApi, reviewApi, commentCalls, comments } = pilotApis({
    reviews: [review('turtle2099', 'APPROVED')],
    comments: [statusComment()],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi,
    reviewResult: reviewResult({ complete: false, markdown: '### Review coverage\n\nReview needed: dev-a' }),
    write: () => {},
  })
  assert.equal(result.state, 'success')
  assert.ok(!commentCalls.some(call => call.method === 'DELETE'))
  const update = commentCalls.find(call => call.method === 'PATCH')
  assert.equal(update?.path, '/repos/deepseek-harness/deepseek-harness/issues/comments/90')
  assert.match(update.body.body, /## \(Optional\) Review coverage\n\nReview needed: dev-a/u)
  assert.match(update.body.body, /The weighted approval policy is satisfied\./u)
  assert.match(update.body.body, /This comment is updated on each evaluation and removed when the review coverage is complete or unavailable\./u)
  assert.equal(comments.length, 1)
})

test('creates the retained comment after approval when none exists', async () => {
  const { readApi, commentApi, reviewApi, commentCalls, comments } = pilotApis({
    reviews: [review('turtle2099', 'APPROVED')],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi,
    reviewResult: reviewResult(),
    write: () => {},
  })
  assert.equal(result.state, 'success')
  assert.equal(commentCalls.filter(call => call.method === 'POST').length, 1)
  assert.equal(comments.length, 1)
  assert.match(comments[0].body, /The weighted approval policy is satisfied\./u)
})

const fullApprovalBody = login => `${STATUS_MARKER}\nWeighted approval satisfied: 2/2 points.\n\nCounted approvals:\n- @${login}: 2 points\n`

async function evaluateHead(reviews, currentHead) {
  const event = pullRequestEvent()
  event.pull_request.head.sha = currentHead
  const { readApi, commentApi, reviewApi, reviewCalls } = pilotApis({
    reviews, currentHead, submittedReview: publisherReview('APPROVED', 200 + reviews.length, currentHead),
  })
  const { state } = await runApprovalCheck({ event, policySource, getOwnership: noOwnership, readApi, commentApi, reviewApi, write: () => {} })
  return { state, writes: reviewCalls.filter(call => call.method !== 'GET') }
}

const approvalPost = (head, body) => ({
  path: '/repos/deepseek-harness/deepseek-harness/pulls/42/reviews', method: 'POST',
  body: { event: 'APPROVE', commit_id: head, body },
})

test('skips consecutive identical approvals across heads, but publishes each change in A/B/A', async () => {
  const history = []
  for (const [index, [login, changed]] of [
    ['turtle2099', true], ['turtle2099', false], ['turtle2099', false], ['turtle1999', true], ['turtle2099', true],
  ].entries()) {
    const head = String(index + 1).repeat(40)
    const human = review(login, 'APPROVED', undefined, index + 1, head)
    const { state, writes } = await evaluateHead([human, ...history], head)
    assert.equal(state, 'success')
    assert.deepEqual(writes, changed ? [approvalPost(head, fullApprovalBody(login))] : [])
    for (const { body } of writes) {
      history.push({ ...publisherReview('APPROVED', 200 + index, body.commit_id), body: body.body })
    }
  }
})

test('does not republish an approval on its head when the score breakdown changes', async () => {
  const approval = { ...publisherReview(), body: fullApprovalBody('turtle1999') }
  const result = await evaluateHead([approval, review('turtle2099', 'APPROVED')], HEAD_SHA)
  assert.deepEqual(result, { state: 'success', writes: [] })
})

test('submits the full approval when the matching review was dismissed or belongs to another account', async () => {
  const body = fullApprovalBody('turtle2099')
  for (const prior of [
    { ...publisherReview('DISMISSED', 77, OLD_SHA), body },
    { ...publisherReview('APPROVED', 77, OLD_SHA), body, user: { ...APPROVAL_BOT } },
  ]) {
    const result = await evaluateHead([prior, review('turtle2099', 'APPROVED')], HEAD_SHA)
    assert.deepEqual(result, { state: 'success', writes: [approvalPost(HEAD_SHA, body)] })
  }
})

test('uses the latest machine decision across heads even when the later review is unmarked', async () => {
  const body = fullApprovalBody('turtle2099')
  const prior = { ...publisherReview('APPROVED', 77, OLD_SHA), body }
  for (const [state, writes] of [
    ['CHANGES_REQUESTED', [approvalPost(HEAD_SHA, body)]],
    ['DISMISSED', [approvalPost(HEAD_SHA, body)]],
    ['COMMENTED', []],
    ['PENDING', []],
  ]) {
    const later = { ...publisherReview(state, 78, OLD_SHA), body: 'Manual machine review.' }
    const result = await evaluateHead([prior, later, review('turtle2099', 'APPROVED')], HEAD_SHA)
    assert.deepEqual(result, { state: 'success', writes }, state)
  }
})

test('dismisses the retained approval on the older head when points are lost', async () => {
  const prior = { ...publisherReview('APPROVED', 77, OLD_SHA), body: fullApprovalBody('turtle2099') }
  assert.deepEqual(await evaluateHead([prior, review('turtle2099', 'APPROVED')], HEAD_SHA), { state: 'success', writes: [] })
  const { state, writes } = await evaluateHead([prior], HEAD_SHA)
  assert.equal(state, 'pending')
  assert.deepEqual(writes.map(({ method, path }) => `${method} ${path}`), [
    'PUT /repos/deepseek-harness/deepseek-harness/pulls/42/reviews/77/dismissals',
  ])
})

test('keeps its approval out of the score and does not submit a second review', async () => {
  const { readApi, commentApi, readCalls, reviewCalls, commentCalls } = pilotApis({
    reviews: [publisherReview(), review('writer', 'APPROVED'), review('second', 'APPROVED')],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  assert.equal(result.state, 'success')
  assert.equal(result.points, 2)
  assert.ok(!readCalls.some(call => call.path.endsWith('/pulls/42/reviews') && call.method === 'POST'))
  assert.ok(!readCalls.some(call => call.path.endsWith('/dismissals')))
  assert.deepEqual(reviewCalls, [])
  assert.deepEqual(commentCalls, [])
})

test('fails without publishing when evaluation fails', async () => {
  const calls = []
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    readApi: async (path, options = {}) => {
      calls.push({ path, method: options.method ?? 'GET' })
      if (path.includes('/reviews?')) throw new Error('reviews unavailable')
      throw new Error(`unexpected API path ${path}`)
    },
  }), /reviews unavailable; retracting the previous weighted approval also failed: reviews unavailable/u)
  assert.deepEqual(calls.map(call => call.path), [
    '/repos/deepseek-harness/deepseek-harness/pulls/42/reviews?per_page=100&page=1',
    '/repos/deepseek-harness/deepseek-harness/pulls/42/reviews?per_page=100&page=1',
  ])
})

test('retracts its own approval when scoring fails after identity verification', async () => {
  const { readApi: baseRead, reviewApi, reviewCalls } = pilotApis({ reviews: [publisherReview('APPROVED', 77)] })
  const original = new Error('scoring unavailable')
  let reviewReads = 0
  const readApi = async (path, options) => {
    if (path.includes('/reviews?')) {
      reviewReads++
      if (reviewReads === 1) throw original
    }
    return baseRead(path, options)
  }
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    readApi,
    reviewApi,
    write: () => {},
  }), (error) => {
    assert.equal(error, original)
    return true
  })
  assert.equal(reviewReads, 2)
  assert.ok(reviewCalls.some(call => call.path.endsWith('/reviews/77/dismissals') && call.method === 'PUT'))
  assert.ok(!reviewCalls.some(call => call.path.endsWith('/pulls/42/reviews') && call.method === 'POST'))
})

test('preserves both scoring and retraction diagnostics when dismissal fails', async () => {
  const { readApi: baseRead, reviewApi } = pilotApis({ reviews: [publisherReview('APPROVED', 77)] })
  let reviewReads = 0
  const readApi = async (path, options = {}) => {
    if (path.includes('/reviews?')) {
      reviewReads++
      if (reviewReads === 1) throw new Error('scoring failed')
    }
    return baseRead(path, options)
  }
  const failing = async (path, options = {}) => {
    if (path.endsWith('/reviews/77/dismissals') && options.method === 'PUT') {
      throw new Error('dismissal rejected')
    }
    return reviewApi(path, options)
  }
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    readApi,
    reviewApi: failing,
    write: () => {},
  }), (error) => {
    assert.match(error.message, /scoring failed/u)
    assert.match(error.message, /dismissal rejected/u)
    return true
  })
})

test('does not retract a nonowned or unmarked approval', async () => {
  const { readApi: baseRead, reviewCalls } = pilotApis({ reviews: [
    { ...publisherReview('APPROVED', 77), user: accountUser('reviewer') },
    { ...publisherReview('APPROVED', 78), body: 'manual machine review' },
  ] })
  let reviewReads = 0
  const readApi = async (path, options) => {
    if (path.includes('/reviews?')) {
      reviewReads++
      if (reviewReads === 1) throw new Error('scoring unavailable')
    }
    return baseRead(path, options)
  }
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    readApi,
    write: () => {},
  }), /scoring unavailable/u)
  assert.equal(reviewReads, 2)
  assert.ok(!reviewCalls.some(call => call.path.endsWith('/dismissals')))
})

test('does not retract when the publisher identity is unverified', async () => {
  const { readApi, reviewApi, reviewCalls } = pilotApis({
    reviews: [publisherReview('APPROVED', 77)],
    identity: { id: 1, login: 'other' },
  })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    readApi,
    reviewApi,
    write: () => {},
  }), /not the @deepseek-ai-harness machine user/u)
  assert.deepEqual(reviewCalls.map(call => call.path), ['/user'])
})

test('excludes unmarked reviews by either publisher ID even with write permission', async () => {
  for (const state of ['APPROVED', 'CHANGES_REQUESTED']) {
    const reviews = [review('writer', 'APPROVED'), ...[PUBLISHER, APPROVAL_BOT].map((user, i) => ({
      ...review(`automation-${i}`, state), user: { id: user.id, login: `automation-${i}` },
    }))]
    const result = await evaluateDelegation({ readApi: delegationApi({ reviews }) })
    assert.deepEqual(result.approvals.map(({ login }) => login), ['writer'])
    assert.deepEqual(result.blockers, [])
    assert.equal(result.points, 1)
  }
})

test('machine reviews do not reclaim delegated points', async () => {
  const result = await evaluateDelegation({ readApi: delegationApi({
    comments: [comment('turtle1999', '/delegate @writer')],
    reviews: [review('writer', 'APPROVED'),
      { ...publisherReview('COMMENTED', 300), submitted_at: '2026-09-16T00:00:00Z' }],
  }) })
  assert.equal(result.points, 3)
  assert.equal(result.delegations.length, 1)
})

test('publisher-authored commands and publisher recipients do not delegate', async () => {
  const ignoredCommand = await evaluateDelegation({ readApi: delegationApi({
    comments: [PUBLISHER, APPROVAL_BOT].map(({ id }, i) => {
      const command = comment(`automation-${i}`, '/delegate @writer')
      return { ...command, user: { ...command.user, id } }
    }),
    reviews: [review('writer', 'APPROVED')],
  }) })
  assert.equal(ignoredCommand.points, 1)
  assert.deepEqual(ignoredCommand.delegations, [])

  const read = delegationApi({
    comments: [comment('turtle1999', `/delegate @${PUBLISHER.login}`), comment('writer-2', `/delegate @${APPROVAL_BOT.login}`)],
    reviews: [review('writer', 'APPROVED')],
  })
  const result = await evaluateDelegation({ readApi: (path, options) => {
    assert.ok(![PUBLISHER, APPROVAL_BOT].some(({ login }) => decodeURIComponent(path).includes(`/collaborators/${login}/`)))
    return read(path, options)
  } })
  assert.equal(result.points, 1)
  assert.deepEqual(result.delegations, [])
})

test('only the machine identity with the marker owns reviews', async () => {
  const { readApi, commentApi, reviewApi, reviewCalls } = pilotApis({ reviews: [
    { ...publisherReview('APPROVED', 77), body: 'manual machine review' },
    publisherReview('APPROVED', 78),
    review('writer', 'APPROVED'),
  ] })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.points, 1)
  assert.ok(reviewCalls.some(call => call.path.endsWith('/reviews/78/dismissals')))
  assert.ok(!reviewCalls.some(call => call.path.endsWith('/reviews/77/dismissals')))
})

test('publishes an approval for the current head after an older approval', async () => {
  const { readApi, reviewApi, reviewCalls } = pilotApis({
    reviews: [publisherReview('APPROVED', 200, OLD_SHA), review('turtle2099', 'APPROVED')],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.state, 'success')
  const approval = reviewCalls.find(call => call.path.endsWith('/pulls/42/reviews') && call.method === 'POST')
  assert.equal(approval?.body.commit_id, HEAD_SHA)
})

test('rejects an approval response for another commit, state, or reviewer', async () => {
  for (const submittedReview of [
    { id: 200, state: 'APPROVED', commit_id: OLD_SHA, user: { ...PUBLISHER } },
    { id: 200, state: 'CHANGES_REQUESTED', commit_id: HEAD_SHA, user: { ...PUBLISHER } },
    { id: 200, state: 'APPROVED', commit_id: HEAD_SHA, user: accountUser('other-reviewer') },
    { id: 200, state: 'APPROVED', commit_id: HEAD_SHA },
  ]) {
    const { readApi, reviewApi } = pilotApis({ reviews: [review('turtle2099', 'APPROVED')], submittedReview })
    await assert.rejects(runApprovalCheck({
      event: pullRequestEvent(),
      policySource,
      getOwnership: noOwnership,
      readApi,
      reviewApi,
      write: () => {},
    }), /evaluated head and machine user/u)
  }
})

test('checks the base and title keywords again before approving the same head', async () => {
  for (const current of [{ currentBase: 'master' }, { currentTitle: 'Update the guide' }]) {
    const apis = pilotApis({ reviews: [review('turtle1999', 'APPROVED')], currentTitle: '[no-product-changes] Update the guide', ...current })
    await assert.rejects(runApprovalCheck({
      event: pullRequestEvent({ title: '[no-product-changes] Update the guide' }), policySource,
      productApprovalTeamSource: 'product-approvers', ...apis, write: () => {},
    }), /changed base branch or title keywords/u)
    assert.deepEqual(apis.reviewCalls, [])
  }
})

test('reports both exemptions alongside outstanding points and in the final approval', async () => {
  const title = '[no-product-changes][no-tech-changes] Update the guide'
  const reviews = [review('writer', 'APPROVED')]
  const apis = pilotApis({
    reviews, currentBase: 'master', currentTitle: 'Updated wording [no-tech-change] [no-product-change]',
    events: [
      { event: 'review_requested', actor: { login: 'author' }, requested_team: { slug: 'tech-approvers' } },
    ],
  })
  const run = () => runApprovalCheck({
    event: pullRequestEvent({ base: 'master', title }), policySource,
    productApprovalTeamSource: 'product-approvers', getOwnership: noOwnership, ...apis, write: () => {},
  })
  assert.equal((await run()).state, 'pending')
  const status = apis.comments[0].body
  assert.match(status, /1 more approval point is required/u)
  reviews.push(review('another', 'APPROVED'))
  assert.equal((await run()).state, 'success')
  for (const body of [status, apis.reviewCalls.find(call => call.method === 'POST').body.body]) {
    assert.match(body, /Product approval waived by `\[no-product-changes\]`/u)
    assert.match(body, /Tech approval waived by `\[no-tech-changes\]`/u)
    assert.doesNotMatch(body, /## (Tech|Product) approval required/u)
  }
})

test('retracts a marked approval when a Tech Approver requests the waived Product team', async () => {
  const title = '[no-product-changes] Refactor the parser'
  const apis = pilotApis({
    reviews: [review('turtle1999', 'APPROVED'), publisherReview()],
    events: [
      { event: 'renamed', rename: { from: 'Refactor the parser', to: title } },
      { event: 'review_requested', actor: { login: 'turtle1999' }, requested_team: { slug: 'product-approvers' } },
    ],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent({ title, base: 'master' }), policySource, ...apis,
    productApprovalTeamSource: 'product-approvers', write: () => {},
    teamApi: async path => path.includes('/tech-approvers/') ? [accountUser('turtle1999')] : [accountUser('product-lead')],
  })
  assert.equal(result.state, 'pending')
  assert.equal(apis.reviewCalls.at(-1).body.event, 'DISMISS')
  assert.match(apis.comments[0].body, /## Product approval required\n\n@turtle1999 requested approval from a member of the `product-approvers` team or their delegate\./u)
  assert.doesNotMatch(apis.comments[0].body, /0 non-comment|waived by/u)
})

test('a Tech delegate can request waived Product approval without approving and loses that authority on cancellation', async () => {
  const title = '[no-product-changes][no-tech-changes] Update the guide'
  const comments = [comment('tech-lead', '/delegate @writer')]
  const prior = publisherReview()
  const apis = pilotApis({
    comments, reviews: [review('turtle1999', 'APPROVED'), prior], currentTitle: title, currentBase: 'master',
    events: [
      { event: 'renamed', rename: { from: 'Update the guide', to: title } },
      { event: 'review_requested', created_at: '2026-09-15T01:00:00Z', actor: accountUser('writer'),
        requested_team: { slug: 'product-approvers' } },
    ],
  })
  const editors = delegationApi({ comments })
  const run = () => runApprovalCheck({
    ...apis, event: pullRequestEvent({ title, base: 'master' }), policySource, write: () => {},
    productApprovalTeamSource: 'product-approvers',
    teamApi: async path => path.includes('/tech-approvers/') ? [accountUser('tech-lead')] : [accountUser('product-lead')],
    readApi: (path, options) => path === '/graphql' ? editors(path, options) : apis.readApi(path, options),
  })
  const pending = await run()
  assert.equal(pending.points, 2)
  assert.equal(pending.state, 'pending')
  assert.equal(apis.reviewCalls.at(-1).body.event, 'DISMISS')
  assert.match(comments.at(-1).body, /## Product approval required\n\n@writer requested approval on behalf of @tech-lead from a member of the `product-approvers` team or their delegate\./u)

  prior.state = 'DISMISSED'
  comments.push(comment('tech-lead', '/delegate @tech-lead', '2026-09-15T02:00:00Z', 501))
  assert.equal((await run()).state, 'success')
  const approval = apis.reviewCalls.at(-1).body
  assert.equal(approval.event, 'APPROVE')
  assert.match(approval.body, /Product approval waived by `\[no-product-changes\]`/u)
  assert.equal(comments.some(isStatusComment), false)
})

function operatorPublication({ current = operatorEvent().pull_request, ...records }) {
  const event = operatorEvent()
  const apis = pilotApis(records)
  const readApi = async (path, options) => {
    if (path === '/graphql') return operatorResponse(event.pull_request.body)
    if (path.endsWith('/pulls/42')) return current
    return apis.readApi(path, options)
  }
  return { event, policySource, ...apis, readApi, write: () => {} }
}

test('refreshes a same-head approval for a different Operator and retains the matching body', async () => {
  const body = `${fullApprovalBody('CreatixChu')}\nOperator: @Turtle1999\n`
  for (const [previous, writes] of [
    [body.replace('@Turtle1999', '@previous'), [approvalPost(HEAD_SHA, body)]],
    [`${body}  \n`, []],
  ]) {
    const options = operatorPublication({
      reviews: [review('CreatixChu', 'APPROVED'), review('turtle1999', 'APPROVED'), { ...publisherReview(), body: previous }],
    })
    assert.equal((await runApprovalCheck(options)).state, 'success')
    assert.deepEqual(options.reviewCalls.filter(call => call.method !== 'GET'), writes)
  }
})

test('retracts the approval and names the Operator until the Operator approves', async () => {
  const output = []
  const reviews = [review('CreatixChu', 'APPROVED'), publisherReview()]
  const options = operatorPublication({ reviews })
  const result = await runApprovalCheck({ ...options, write: line => output.push(line) })
  assert.equal(result.state, 'pending')
  assert.equal(result.points, 2)
  assert.equal(options.reviewCalls.at(-1).body.event, 'DISMISS')
  assert.ok(output.includes('Operator approval: required from @Turtle1999.'))
  const sections = options.comments[0].body.split('\n## ')
  assert.equal(sections.length, 4)
  assert.equal(sections[1].trim(), 'Weighted approval: 2/2 points\n\nCounted approvals:\n- @CreatixChu: 2 points\n\nOperator: @Turtle1999')
  assert.equal(sections[2].trim(), 'Operator approval required\n\n'
    + '@Turtle1999 must approve this pull request. The approval confirms the Operator declaration and adds no points.')

  reviews.push(review('turtle1999', 'APPROVED'))
  assert.equal((await runApprovalCheck({ ...options, write: line => output.push(line) })).state, 'success')
  assert.ok(output.includes('Operator approval: approved by @Turtle1999.'))
  assert.equal(options.reviewCalls.at(-1).body.event, 'APPROVE')
  assert.deepEqual(options.comments, [])
})

test('retracts the previous approval if the Operator changes during scoring', async () => {
  const options = operatorPublication({
    current: operatorEvent({ body: 'Operator: @CreatixChu' }).pull_request,
    reviews: [review('CreatixChu', 'APPROVED'), publisherReview()],
  })
  await assert.rejects(runApprovalCheck(options), /Operator declaration may have changed/u)
  assert.deepEqual(options.reviewCalls.map(call => `${call.method} ${call.path}`), [
    'GET /user',
    'PUT /repos/deepseek-harness/deepseek-harness/pulls/42/reviews/200/dismissals',
  ])
  assert.equal(options.reviewCalls.at(-1).body.event, 'DISMISS')
})

test('reports both the changed Operator and a failed approval dismissal', async () => {
  const options = operatorPublication({
    current: operatorEvent({ body: 'Operator: @CreatixChu' }).pull_request,
    reviews: [review('CreatixChu', 'APPROVED'), publisherReview()],
    dismissal: () => { throw new Error('dismissal denied') },
  })
  await assert.rejects(runApprovalCheck(options), /Operator declaration may have changed.*dismissal denied/su)
})

test('reports a failed status cleanup alongside the invalid declaration', async () => {
  const options = operatorPublication({ comments: [statusComment()], reviews: [publisherReview()] })
  options.event.pull_request.body = ''
  await assert.rejects(runApprovalCheck({ ...options, commentApi: undefined }),
    /Operator.*removing the shared PR status comment also failed.*COMMENT_TOKEN/su)
  assert.equal(options.reviewCalls.at(-1).body.event, 'DISMISS')
})

test('removes stale status instead of publishing pending points for a superseded Operator', async () => {
  const options = operatorPublication({
    current: operatorEvent({ body: 'Operator: @CreatixChu' }).pull_request,
    reviews: [review('turtle1999', 'APPROVED')],
    comments: [statusComment()],
  })
  await assert.rejects(runApprovalCheck(options), /Operator declaration may have changed/u)
  assert.deepEqual(options.comments, [])
  assert.deepEqual(options.commentCalls.map(call => `${call.method} ${call.path}`), [
    'DELETE /repos/deepseek-harness/deepseek-harness/issues/comments/90',
  ])
})

test('does not approve after the head changes, the PR closes, or it becomes a draft', async () => {
  for (const current of [
    { currentHead: OLD_SHA },
    { currentState: 'closed' },
    { currentDraft: true },
  ]) {
    const { readApi, commentApi, reviewApi, readCalls, reviewCalls, commentCalls, comments } = pilotApis({
      reviews: [review('turtle2099', 'APPROVED')], comments: [statusComment()], ...current,
    })
    await assert.rejects(runApprovalCheck({
      event: pullRequestEvent(),
      policySource,
      getOwnership: noOwnership,
      readApi,
      commentApi,
      reviewApi,
      write: () => {},
    }), /closed, became a draft, or changed head/u)
    assert.ok(!reviewCalls.some(call => call.path.endsWith('/pulls/42/reviews') && call.method === 'POST'))
    assert.equal(comments.length, 1)
    assert.ok(!readCalls.some(call => call.method === 'DELETE' && call.path.endsWith('/issues/comments/90')))
    assert.deepEqual(commentCalls, [])
  }
})

test('verifies the pinned machine user before any review write', async () => {
  for (const identity of [
    { id: PUBLISHER.id, login: 'someone-else' },
    { id: 1, login: PUBLISHER.login },
    { id: String(PUBLISHER.id), login: PUBLISHER.login },
    { ...ACTIONS_BOT },
    null,
  ]) {
    const { readApi, commentApi, reviewApi, readCalls, reviewCalls, commentCalls } = pilotApis({
      reviews: [review('turtle2099', 'APPROVED')], comments: [statusComment()], identity,
    })
    await assert.rejects(runApprovalCheck({
      event: pullRequestEvent(),
      policySource,
      readApi,
      commentApi,
      reviewApi,
      write: () => {},
    }), /not the @deepseek-ai-harness machine user/u)
    assert.deepEqual(reviewCalls.map(call => call.path), ['/user'])
    assert.ok(!readCalls.some(call => call.method !== 'GET'))
    assert.ok(!readCalls.some(call => call.path.endsWith('/issues/comments/90')))
    assert.deepEqual(commentCalls, [])
  }

  const { readApi, commentApi, reviewCalls, commentCalls } = pilotApis({
    reviews: [review('turtle2099', 'APPROVED')], comments: [statusComment()],
  })
  const appTokenIdentity = async (path, options = {}) => {
    assert.equal(path, '/user')
    assert.equal(options.method ?? 'GET', 'GET')
    throw new Error('Resource not accessible by integration')
  }
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    readApi,
    commentApi,
    reviewApi: appTokenIdentity,
    write: () => {},
  }), /Resource not accessible by integration/u)
  assert.deepEqual(reviewCalls, [])
  assert.deepEqual(commentCalls, [])
})

test('fails without publishing when production attribution fails', async () => {
  const { readApi, readCalls, reviewCalls } = pilotApis({ reviews: [review('writer', 'APPROVED')] })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(), policySource,
    getOwnership: async () => { throw new Error('incomplete history') },
    readApi, write: () => {},
  }), /incomplete history/u)
  assert.ok(readCalls.every(call => call.method === 'GET'))
  assert.deepEqual(reviewCalls, [])
})

test('does not publish before evaluating expensive attribution', async () => {
  const { readApi, readCalls, reviewApi } = pilotApis({ reviews: [review('writer', 'APPROVED')] })
  await runApprovalCheck({
    event: pullRequestEvent(), policySource, write: () => {},
    getOwnership: async () => {
      assert.ok(readCalls.every(call => call.method === 'GET'))
      return { totalLines: 100, reviewerLines: { writer: 25 } }
    },
    readApi,
    reviewApi,
  })
})

test('reuses one status comment and updates it when the score changes', async () => {
  const { readApi, commentApi, reviewCalls, commentCalls, comments } = pilotApis({
    reviews: [review('writer', 'APPROVED')],
    comments: [statusComment()],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  assert.deepEqual(commentCalls.map(call => `${call.method} ${call.path}`), [
    'PATCH /repos/deepseek-harness/deepseek-harness/issues/comments/90',
  ])
  const update = commentCalls[0]
  assert.match(update.body.body, /1\/2 points/u)
  assert.match(update.body.body, /- @writer: 1 point\n/u)
  assert.match(update.body.body, /1 more approval point is required\./u)
  assert.ok(!commentCalls.some(call => call.path.endsWith('/issues/42/comments') && call.method === 'POST'))
  assert.equal(comments.length, 1)
  assert.deepEqual(reviewCalls, [])
})

test('does not round a pending score up to the threshold or show zero remaining', async () => {
  const { readApi, commentApi, commentCalls } = pilotApis({ reviews: [review('writer', 'APPROVED')] })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: async () => ({ totalLines: 1_000_000, reviewerLines: { writer: 249_941 } }),
    readApi,
    commentApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  assert.ok(result.points < 2 && result.points > 1.999)
  const created = commentCalls.find(call => call.path.endsWith('/issues/42/comments') && call.method === 'POST')
  assert.match(created.body.body, /Weighted approval: 1\.999\/2 points/u)
  assert.match(created.body.body, /- @writer: 1\.999 points/u)
  assert.match(created.body.body, /0\.001 more approval points are required\./u)
  assert.doesNotMatch(created.body.body, /2\/2 points/u)
  assert.doesNotMatch(created.body.body, /0 more approval/u)
})

test('creates a status comment and ignores a copied marker', async () => {
  const copied = { id: 91, body: `${STATUS_MARKER}\nnot the approval publisher`, user: accountUser('reviewer') }
  const { readApi, commentApi, commentCalls, comments } = pilotApis({ comments: [copied] })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  const created = commentCalls.find(call => call.path.endsWith('/issues/42/comments') && call.method === 'POST')
  assert.match(created.body.body, /0\/2 points/u)
  assert.match(created.body.body, /2 more approval points are required/u)
  assert.ok(!commentCalls.some(call => call.path.includes('/issues/comments/91')))
  assert.equal(comments.length, 2)
})

test('ignores an approval App comment whose marker is not the first line', async () => {
  const quoted = statusComment(`A maintainer posted this status earlier:\n\n${STATUS_MARKER}\n## Weighted approval: 1/2 points`, 92)
  const { readApi, commentApi, commentCalls, comments } = pilotApis({ comments: [quoted] })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  assert.ok(!commentCalls.some(call => call.path.includes('/issues/comments/92')))
  const created = commentCalls.find(call => call.path.endsWith('/issues/42/comments') && call.method === 'POST')
  assert.equal(created?.body.body.split('\n', 1)[0], STATUS_MARKER)
  assert.equal(comments.length, 2)
})

test('ignores marked comments from the Actions bot and the machine user', async () => {
  const { readApi, commentApi, commentCalls, comments } = pilotApis({
    reviews: [review('writer', 'APPROVED')],
    comments: [
      { id: 80, body: `${STATUS_MARKER}\nnot the approval publisher`, user: { ...ACTIONS_BOT }, created_at: '2026-09-15T00:00:00Z' },
      { id: 81, body: `${STATUS_MARKER}\nnot the approval publisher`, user: { ...PUBLISHER }, created_at: '2026-09-15T00:00:00Z' },
      statusComment(`${STATUS_MARKER}\nold status`, 90),
    ],
  })
  await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  assert.deepEqual(commentCalls.map(call => `${call.method} ${call.path}`), [
    'PATCH /repos/deepseek-harness/deepseek-harness/issues/comments/90',
  ])
  assert.ok(!commentCalls.some(call => call.path.endsWith('/issues/comments/80')))
  assert.ok(!commentCalls.some(call => call.path.endsWith('/issues/comments/81')))
  assert.equal(comments.length, 3)
})

test('rejects a status comment that another account created', async () => {
  for (const createdUser of [{ ...ACTIONS_BOT }, { ...PUBLISHER }, { id: 1, login: 'other-app[bot]' }, {}]) {
    const { readApi, commentApi, reviewCalls, commentCalls } = pilotApis({ createdUser })
    await assert.rejects(runApprovalCheck({
      event: pullRequestEvent(),
      policySource,
      getOwnership: noOwnership,
      readApi,
      commentApi,
      write: () => {},
    }), /was not created by the @dsh-weighted-approval\[bot\] App account/u)
    assert.deepEqual(reviewCalls, [])
    assert.equal(commentCalls.filter(call => call.method === 'POST').length, 1)
  }
})

test('dismisses its approval when the policy no longer holds', async () => {
  const { readApi, commentApi, reviewApi, reviewCalls, commentCalls } = pilotApis({
    reviews: [publisherReview('APPROVED', 77), review('writer', 'APPROVED')],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  assert.equal(result.points, 1)
  const dismissal = reviewCalls.find(call => call.path.endsWith('/reviews/77/dismissals'))
  assert.equal(dismissal?.method, 'PUT')
  assert.equal(dismissal.body.event, 'DISMISS')
  assert.ok(commentCalls.some(call => call.path.endsWith('/issues/42/comments') && call.method === 'POST'))
})

test('approves again after its previous approval was dismissed', async () => {
  const { readApi, reviewApi, reviewCalls } = pilotApis({
    reviews: [publisherReview('DISMISSED', 77), review('turtle2099', 'APPROVED')],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.state, 'success')
  assert.ok(reviewCalls.some(call => call.path.endsWith('/pulls/42/reviews') && call.method === 'POST'))
})

test('fails when the approval dismissal is not confirmed', async () => {
  const { readApi, commentApi, reviewApi, commentCalls, comments } = pilotApis({
    reviews: [publisherReview('APPROVED', 77)],
    comments: [statusComment()],
    dismissal: id => ({ id, state: 'APPROVED' }),
  })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi,
    write: () => {},
  }), /approval review dismissal was not confirmed/u)
  assert.deepEqual(commentCalls, [])
  assert.equal(comments.length, 1)
  assert.equal(comments[0].body, statusComment().body)
})

test('retracts its approval and removes the comment on a draft', async () => {
  const { readApi, commentApi, reviewApi, reviewCalls, commentCalls, comments } = pilotApis({
    reviews: [publisherReview('APPROVED', 77)],
    comments: [statusComment()],
  })
  await runApprovalCheck({
    event: pullRequestEvent({ draft: true }),
    policySource,
    readApi,
    commentApi,
    reviewApi,
    write: () => {},
  })
  assert.ok(reviewCalls.some(call => call.method === 'PUT' && call.path.endsWith('/reviews/77/dismissals')))
  assert.deepEqual(commentCalls.map(call => `${call.method} ${call.path}`), [
    'DELETE /repos/deepseek-harness/deepseek-harness/issues/comments/90',
  ])
  assert.equal(comments.length, 0)
})

test('fails when the approval review cannot be submitted and keeps the status comment', async () => {
  const { readApi, commentApi, reviewApi, commentCalls, comments } = pilotApis({
    reviews: [review('turtle2099', 'APPROVED')],
    comments: [statusComment()],
  })
  const failing = async (path, options) => {
    if (path.endsWith('/pulls/42/reviews') && options?.method === 'POST') throw new Error('review rejected')
    return reviewApi(path, options)
  }
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi: failing,
    write: () => {},
  }), /review rejected/u)
  assert.deepEqual(commentCalls, [])
  assert.equal(comments.length, 1)
})

test('requires the machine PAT before dismissing an existing approval', async () => {
  const { readApi, commentApi, commentCalls, comments } = pilotApis({
    reviews: [publisherReview('APPROVED', 77)],
    comments: [statusComment()],
  })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  }), /APPROVAL_TOKEN is not set/u)
  assert.deepEqual(commentCalls, [])
  assert.equal(comments.length, 1)
  assert.equal(comments[0].body, statusComment().body)
})

test('requires the machine PAT before submitting an approval', async () => {
  const { readApi, commentApi, commentCalls, comments } = pilotApis({
    reviews: [review('turtle2099', 'APPROVED')],
    comments: [statusComment()],
  })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  }), /APPROVAL_TOKEN is not set/u)
  assert.deepEqual(commentCalls, [])
  assert.equal(comments.length, 1)
})

test('requires the comment token before creating, updating, or deleting a status comment', async () => {
  const pending = pilotApis({ reviews: [review('writer', 'APPROVED')] })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi: pending.readApi,
    write: () => {},
  }), /COMMENT_TOKEN is not set or COMMENT_APP_SLUG does not identify the @dsh-weighted-approval\[bot\] App/u)
  assert.deepEqual(pending.commentCalls, [])

  const update = pilotApis({ reviews: [review('writer', 'APPROVED')], comments: [statusComment()] })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi: update.readApi,
    write: () => {},
  }), /COMMENT_TOKEN is not set/u)
  assert.deepEqual(update.commentCalls, [])
  assert.equal(update.comments.length, 1)

  const draft = pilotApis({ reviews: [publisherReview('APPROVED', 77)], comments: [statusComment()] })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent({ draft: true }),
    policySource,
    readApi: draft.readApi,
    reviewApi: draft.reviewApi,
    write: () => {},
  }), /COMMENT_TOKEN is not set/u)
  assert.ok(draft.reviewCalls.some(call => call.method === 'PUT' && call.path.endsWith('/reviews/77/dismissals')))
  assert.deepEqual(draft.commentCalls, [])
  assert.equal(draft.comments.length, 1)

  const success = pilotApis({ reviews: [review('turtle2099', 'APPROVED')], comments: [statusComment()] })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi: success.readApi,
    reviewApi: success.reviewApi,
    write: () => {},
  }), /COMMENT_TOKEN is not set/u)
  assert.ok(success.reviewCalls.some(call => call.method === 'POST' && call.path.endsWith('/pulls/42/reviews')))
  assert.deepEqual(success.commentCalls, [])
  assert.equal(success.comments.length, 1)
})

test('dismisses a stale approval before failing without the comment token', async () => {
  const { readApi, reviewApi, reviewCalls, commentCalls, comments } = pilotApis({
    reviews: [publisherReview('APPROVED', 77), review('writer', 'APPROVED')],
    comments: [statusComment('old status')],
  })
  await assert.rejects(runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    reviewApi,
    write: () => {},
  }), /COMMENT_TOKEN is not set/u)
  assert.ok(reviewCalls.some(call => call.path.endsWith('/reviews/77/dismissals') && call.method === 'PUT'))
  assert.deepEqual(commentCalls, [])
  assert.equal(comments.length, 1)
  assert.equal(comments[0].body, 'old status')
})

test('does not require the comment token when the published comment body is unchanged', async () => {
  const { readApi, commentApi, reviewApi, commentCalls, comments } = pilotApis({
    reviews: [review('writer', 'APPROVED')],
  })
  const options = {
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    reviewApi,
    write: () => {},
  }
  const first = await runApprovalCheck({ ...options, commentApi })
  assert.equal(first.state, 'pending')
  assert.deepEqual(commentCalls.map(call => call.method), ['POST'])
  commentCalls.length = 0

  const second = await runApprovalCheck(options)
  assert.equal(second.state, 'pending')
  assert.deepEqual(commentCalls, [])
  assert.equal(comments.length, 1)
})

test('does not require the comment token when the policy holds and no comment exists', async () => {
  const { readApi, reviewApi, reviewCalls, comments } = pilotApis({
    reviews: [review('turtle2099', 'APPROVED')],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.state, 'success')
  assert.ok(reviewCalls.some(call => call.method === 'POST' && call.path.endsWith('/pulls/42/reviews')))
  assert.equal(comments.length, 0)
})

test('does not construct the machine PAT for a pending evaluation without a marked approval', async () => {
  const { readApi, commentApi, reviewCalls } = pilotApis()
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  assert.deepEqual(reviewCalls, [])
})

test('does not check the machine identity when no review write is needed', async () => {
  const { readApi, commentApi, reviewApi, reviewCalls } = pilotApis({ identity: { ...ACTIONS_BOT } })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.state, 'pending')
  assert.deepEqual(reviewCalls, [])
})

test('reads ownership and merged history through the read-only API', async () => {
  let mergedApi
  let ownershipApi
  const result = await evaluateApproval({
    event: pullRequestEvent(),
    policySource,
    readApi: async path => {
      if (path.includes('/reviews?')) return [review('writer', 'APPROVED')]
      if (path.includes('/comments?')) return []
      return { permission: 'write' }
    },
    getMergedCount: async (_pull, used) => { mergedApi = used; return 0 },
    getOwnership: async (_pull, used) => { ownershipApi = used; return { totalLines: 0, reviewerLines: {} } },
  })
  assert.equal(typeof mergedApi, 'function')
  assert.equal(mergedApi, ownershipApi)
  assert.equal(result.state, 'pending')
})

test('uses the read token for reads and the machine PAT only for review writes', async () => {
  const { readApi, commentApi, reviewApi, readCalls, reviewCalls, commentCalls } = pilotApis({
    reviews: [review('turtle2099', 'APPROVED')],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    getOwnership: noOwnership,
    readApi,
    commentApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.state, 'success')
  assert.ok(readCalls.some(call => call.path.endsWith('/pulls/42')))
  assert.ok(readCalls.every(call => call.method === 'GET'))
  assert.ok(!reviewCalls.some(call => call.path.endsWith('/pulls/42')))
  assert.deepEqual(reviewCalls.map(call => `${call.method} ${call.path}`), [
    'GET /user',
    'POST /repos/deepseek-harness/deepseek-harness/pulls/42/reviews',
  ])
  assert.deepEqual(commentCalls, [])
})

test('records author credit in the published approval', async () => {
  const { readApi, reviewApi, reviewCalls } = pilotApis({ reviews: [review('writer', 'APPROVED')] })
  const result = await runWithHistory({
    event: pullRequestEvent(), policySource,
    getMergedCount: async () => 50,
    getOwnership: async () => ({ totalLines: 80, reviewerLines: { writer: 9 } }),
    readApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.state, 'success')
  const approval = reviewCalls.find(call => call.path.endsWith('/pulls/42/reviews') && call.method === 'POST')
  assert.match(approval.body.body, /Author credit: 0\.55 points\./u)
})

test('publishes without dismissing delegated human reviews or requesting reviewers', async () => {
  const comments = [comment('turtle1999', '/delegate @writer')]
  const reviews = [review('turtle1999', 'APPROVED', undefined, 10), review('writer', 'APPROVED')]
  const read = delegationApi({ comments, reviews })
  const readCalls = []
  const readApi = async (path, options = {}) => {
    const method = options.method ?? 'GET'
    readCalls.push({ path, method })
    assert.notEqual(path, '/user')
    assert.ok(!path.endsWith('/dismissals'))
    assert.ok(!path.endsWith('/requested_reviewers'))
    assert.ok(!(path.endsWith('/pulls/42/reviews') && method === 'POST'))
    return read(path, options)
  }
  const { commentApi, reviewApi, reviewCalls, commentCalls } = pilotApis()
  const result = await runWithHistory({
    event: pullRequestEvent(),
    policySource,
    getMergedCount: async () => 0,
    getOwnership: noOwnership,
    write: () => {},
    readApi,
    commentApi,
    reviewApi,
  })
  assert.equal(result.state, 'success')
  assert.equal(result.delegations.length, 1)
  assert.deepEqual(result.delegations[0].reviewIds, [10])
  assert.deepEqual(reviewCalls.map(call => `${call.method} ${call.path}`), [
    'GET /user',
    'POST /repos/deepseek-harness/deepseek-harness/pulls/42/reviews',
  ])
  assert.deepEqual(commentCalls, [])
  assert.ok(!readCalls.some(call => call.path.endsWith('/dismissals')))
  assert.ok(!readCalls.some(call => call.path.endsWith('/requested_reviewers')))
})

test('rejects a delegation author without an immutable account ID', async () => {
  await assert.rejects(evaluateDelegation({
    readApi: delegationApi({ comments: [{ user: {}, body: '/delegate @writer' }] }),
  }), /delegation author has no valid account ID/u)
})

test('manual dispatch resolves only a canonical number to the live PR', async () => {
  const event = { repository: pullRequestEvent().repository, inputs: { pull_number: '42' } }
  let calls = 0
  const resolved = await approvalEventFromWorkflowDispatch({ event, readApi: async path => {
    calls++
    assert.equal(path, '/repos/deepseek-harness/deepseek-harness/pulls/42')
    return pullRequestEvent().pull_request
  } })
  assert.equal(resolved.pull_request.number, 42)
  assert.equal(calls, 1)
  assert.equal(await approvalEventFromWorkflowDispatch({ event,
    readApi: async () => ({ ...pullRequestEvent().pull_request, state: 'closed' }) }), null)
  for (const inputs of [
    undefined,
    {},
    { pull_number: '0' },
    { pull_number: '00' },
    { pull_number: '-1' },
    { pull_number: '+1' },
    { pull_number: '01' },
    { pull_number: ' 1' },
    { pull_number: '1 ' },
    { pull_number: '1.0' },
    { pull_number: 42 },
    { pull_number: '9007199254740992' },
  ]) {
    await assert.rejects(approvalEventFromWorkflowDispatch({
      event: { repository: event.repository, inputs },
      readApi: async () => assert.fail('invalid dispatch must not call the API'),
    }), /workflow dispatch/u)
  }
})

const productTeamApi = (...logins) => async path => {
  assert.equal(path, '/orgs/deepseek-harness/teams/product-approvers/members?per_page=100&page=1')
  return logins.map((login, index) => ({ id: 3000 + index, login }))
}

test('holds approval and renders matched files in status comment when Product Approval is missing at 2/2 points', async () => {
  const files = Array.from({ length: 22 }, (_, i) => `packages/client/pkg-${String(i + 1).padStart(2, '0')}/src/index.ts`)
  const { readApi, commentApi, reviewApi, commentCalls, reviewCalls } = pilotApis({
    reviews: [review('imccyu', 'APPROVED'), publisherReview('APPROVED', 200)],
  })
  const output = []
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    productApprovalTeamSource: 'product-approvers',
    teamApi: productTeamApi('product-reviewer'),
    getOwnership: noOwnership,
    getApprovalScope: async () => ({ productFiles: files }),
    readApi,
    commentApi,
    reviewApi,
    write: line => output.push(line),
  })
  assert.equal(result.state, 'pending')
  assert.equal(result.points, 2)
  assert.ok(reviewCalls.some(call => call.method === 'PUT' && call.path.endsWith('/reviews/200/dismissals')))
  const body = commentCalls.find(call => call.path.endsWith('/issues/42/comments'))?.body.body
  assert.match(String(body), /## Weighted approval: 2\/2 points/u)
  assert.doesNotMatch(String(body), /more approval point/u)
  assert.match(String(body), /^## Product approval required\n\nProduct approval is required from a member of the `product-approvers` team or their delegate \(22 non-comment product files changed\):/mu)
  assert.match(String(body), /- `packages\/client\/pkg-01\/src\/index\.ts`/u)
  assert.match(String(body), /- `packages\/client\/pkg-20\/src\/index\.ts`/u)
  assert.doesNotMatch(String(body), /pkg-21/u)
  assert.match(String(body), /- …and 2 more files/u)
  assert.ok(output.some(line => line.includes('Product approval (product-approvers) required for files:')))

  // PR-controlled paths with backticks, mentions, or control chars are sanitized in the Markdown comment
  const injected = 'packages/client/a/src/` [click](https://example.invalid) @team\n\r\u0007file.ts'
  const sanitizedRun = pilotApis({ reviews: [review('imccyu', 'APPROVED')] })
  await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    productApprovalTeamSource: 'product-approvers',
    teamApi: productTeamApi('product-reviewer'),
    getOwnership: noOwnership,
    getApprovalScope: async () => ({ productFiles: [injected] }),
    readApi: sanitizedRun.readApi,
    commentApi: sanitizedRun.commentApi,
    reviewApi: sanitizedRun.reviewApi,
    write: () => {},
  })
  const sanitizedBody = sanitizedRun.commentCalls.find(call => call.path.endsWith('/issues/42/comments'))?.body.body
  assert.match(String(sanitizedBody), /- `packages\/client\/a\/src\/ \[click\]\(https:\/\/example\.invalid\) teamfile\.ts`\n/u)
  assert.doesNotMatch(String(sanitizedBody), /@team/u)
})

test('attributes both delegated team approvals and retracts when only the Product delegation is removed', async () => {
  const comments = [comment('tech-lead', '/delegate @writer'), comment('product-lead', '/delegate @writer', undefined, 2)]
  const reviews = [review('writer', 'APPROVED')]
  const apis = pilotApis({ comments, reviews, currentBase: 'master' })
  const editors = delegationApi({ comments })
  const run = () => runApprovalCheck({
    ...apis,
    event: pullRequestEvent({ base: 'master' }),
    policySource,
    productApprovalTeamSource: 'product-approvers',
    teamApi: async path => path.includes('/tech-approvers/') ? [accountUser('tech-lead')] : [accountUser('product-lead')],
    readApi: (path, options) => path === '/graphql' ? editors(path, options) : apis.readApi(path, options),
    getApprovalScope: async () => ({ productFiles: ['apps/desktop/src/main.ts'], techFiles: ['apps/desktop/src/main.ts'] }),
    write: () => {},
  })
  assert.equal((await run()).state, 'success')
  const body = apis.reviewCalls.find(call => call.method === 'POST').body.body
  assert.match(body, /^Tech approval: @tech-lead via @writer\.$/mu)
  assert.match(body, /^Product approval: @product-lead via @writer\.$/mu)

  reviews.push({ ...publisherReview(), body })
  comments.pop()
  const pending = await run()
  assert.equal(pending.points, 2)
  assert.equal(pending.state, 'pending')
  const dismissals = apis.reviewCalls.filter(call => call.method === 'PUT')
  assert.deepEqual(dismissals.map(call => call.path), ['/repos/deepseek-harness/deepseek-harness/pulls/42/reviews/200/dismissals'])
  assert.equal(dismissals[0].body.event, 'DISMISS')
  assert.match(comments.at(-1).body, /## Product approval required/u)
  assert.doesNotMatch(comments.at(-1).body, /## Tech approval required/u)
})

test('explains why a delegate’s earlier review earns points but cannot satisfy team approval', async () => {
  const comments = [comment('product-lead', '/delegate @writer'), comment('writer', '/delegate @other', undefined, 2)]
  const reviews = [review('writer', 'APPROVED'), review('turtle1999', 'APPROVED')]
  const { commentApi, commentCalls } = pilotApis()
  const output = []
  const result = await runApprovalCheck({
    event: pullRequestEvent(), policySource, commentApi, readApi: delegationApi({ comments, reviews }),
    productApprovalTeamSource: 'product-approvers', teamApi: productTeamApi('product-lead'),
    getApprovalScope: async () => ({ productFiles: ['apps/desktop/src/main.ts'] }),
    write: line => output.push(line),
  })
  assert.equal(result.state, 'pending')
  const reason = /@product-lead: 1(?: point)? \(points only because @writer delegated their review\)/u
  assert.match(output.join('\n'), reason)
  assert.match(commentCalls[0].body.body, reason)
  assert.match(commentCalls[0].body.body, /## Product approval required/u)
})

test('records direct Product Approver in the submitted approval review body', async () => {
  const { readApi, commentApi, reviewApi, reviewCalls } = pilotApis({
    reviews: [review('imccyu', 'APPROVED'), review('product-reviewer', 'APPROVED')],
  })
  const result = await runApprovalCheck({
    event: pullRequestEvent(),
    policySource,
    productApprovalTeamSource: 'product-approvers',
    teamApi: productTeamApi('product-reviewer'),
    getOwnership: noOwnership,
    getApprovalScope: async () => assert.fail('must skip diff lookup after direct Product Approver review'),
    readApi,
    commentApi,
    reviewApi,
    write: () => {},
  })
  assert.equal(result.state, 'success')
  const post = reviewCalls.find(call => call.method === 'POST' && call.path.endsWith('/pulls/42/reviews'))
  assert.match(String(post?.body.body), /Product approval: @product-reviewer\./u)
})

test('retracts a stale approval when product-scope inspection or team lookup fails', async () => {
  const { readApi, commentApi, reviewApi, reviewCalls } = pilotApis({
    reviews: [review('imccyu', 'APPROVED'), publisherReview('APPROVED', 200)],
  })
  await assert.rejects(
    runApprovalCheck({
      event: pullRequestEvent(),
      policySource,
      productApprovalTeamSource: 'product-approvers',
      teamApi: productTeamApi('product-reviewer'),
      getOwnership: noOwnership,
      getApprovalScope: async () => { throw new Error('git fetch failed') },
      readApi,
      commentApi,
      reviewApi,
      write: () => {},
    }),
    /git fetch failed/u,
  )
  assert.ok(reviewCalls.some(call => call.method === 'PUT' && call.path.endsWith('/reviews/200/dismissals')))

  const missingToken = pilotApis({
    reviews: [review('imccyu', 'APPROVED'), publisherReview('APPROVED', 201)],
  })
  await assert.rejects(
    runApprovalCheck({
      event: pullRequestEvent(),
      policySource,
      productApprovalTeamSource: 'product-approvers',
      getOwnership: noOwnership,
      getApprovalScope: async () => ({ productFiles: [] }),
      readApi: missingToken.readApi,
      commentApi: missingToken.commentApi,
      reviewApi: missingToken.reviewApi,
      write: () => {},
    }),
    /TEAM_READ_TOKEN is not set/u,
  )
  assert.ok(missingToken.reviewCalls.some(call => call.method === 'PUT' && call.path.endsWith('/reviews/201/dismissals')))
})
