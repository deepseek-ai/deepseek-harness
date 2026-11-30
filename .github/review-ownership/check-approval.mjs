#!/usr/bin/env node

import { appendFileSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { productionOwnership, LOGIN } from './blame-ownership.mjs'
import { FIXED_AUTHOR_POINTS, authorCreditPoints, countMergedAuthorPulls } from './author-weight.mjs'

const API_VERSION = '2026-03-10'
const MAX_PULL_REQUEST_RECORDS = 3_000
const PAGE_SIZE = 100
const STATUS_CONTEXT = 'weighted approval'
const CHECK_NAME = 'weighted approval decision'
const CHECK_RUN_MARKER = 'weighted-approval-decision'
export const PUBLISHER_LOGIN = 'deepseek-ai-harness'
export const PUBLISHER_USER_ID = 359_032_549
const WRITABLE_PERMISSIONS = new Set(['admin', 'write'])
const REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'])

class GitHubApiError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'GitHubApiError'
    this.status = status
  }
}

/**
 * Parse the approval score policy.
 * @param {string} source Approval policy JSON.
 * @returns {{requiredPoints: number, defaultPoints: number, reviewerPoints: Map<string, number>}} Validated policy.
 */
export function parseApprovalPolicy(source) {
  const value = JSON.parse(source)
  if (!isRecord(value)) throw new Error('approval policy must be an object')
  const fields = Object.keys(value).sort()
  if (fields.join(',') !== 'defaultPoints,requiredPoints,reviewerPoints') {
    throw new Error('approval policy must contain only defaultPoints, requiredPoints, and reviewerPoints')
  }
  const requiredPoints = positiveInteger(value.requiredPoints, 'requiredPoints')
  const defaultPoints = positiveInteger(value.defaultPoints, 'defaultPoints')
  if (!isRecord(value.reviewerPoints)) throw new Error('reviewerPoints must be an object')
  const reviewerPoints = new Map()
  for (const [login, pointsValue] of Object.entries(value.reviewerPoints)) {
    validateLogin(login, 'approval policy reviewer')
    const key = login.toLowerCase()
    if (reviewerPoints.has(key)) throw new Error(`duplicate approval policy reviewer @${login}`)
    reviewerPoints.set(key, positiveInteger(pointsValue, `reviewerPoints.${login}`))
  }
  return { requiredPoints, defaultPoints, reviewerPoints }
}

/**
 * Select each reviewer's current approval or change-request decision.
 * @param {unknown[]} reviews Pull-request review records in GitHub's chronological order.
 * @returns {Array<{login: string, state: 'APPROVED' | 'CHANGES_REQUESTED'}>} Effective review decisions.
 */
export function effectiveReviewDecisions(reviews) {
  const decisions = new Map()
  for (const review of reviews) {
    if (!isRecord(review)) throw new Error('pull-request review is not an object')
    if (review.user === null) continue
    if (!isRecord(review.user) || typeof review.user.login !== 'string') {
      throw new Error('pull-request review has no reviewer login')
    }
    accountId(review.user, 'pull-request reviewer')
    const login = validateLogin(review.user.login, 'pull-request reviewer')
    if (typeof review.state !== 'string' || !REVIEW_STATES.has(review.state.toUpperCase())) {
      throw new Error(`pull-request review by @${login} has an invalid state`)
    }
    const state = review.state.toUpperCase()
    const key = login.toLowerCase()
    if (state === 'DISMISSED') {
      decisions.delete(key)
    } else if (state === 'APPROVED' || state === 'CHANGES_REQUESTED') {
      decisions.set(key, { login, state })
    }
  }
  return [...decisions.values()]
}

/**
 * Create a repository-scoped GitHub JSON API caller.
 * @param {{token: string, apiUrl?: string, fetchImpl?: typeof fetch}} options API dependencies.
 * @returns {(path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>} API caller.
 */
export function createGitHubApi({ token, apiUrl = 'https://api.github.com', fetchImpl = globalThis.fetch }) {
  if (typeof token !== 'string' || token.length === 0) throw new Error('GitHub API token is not set')
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable')
  const root = apiUrl.replace(/\/+$/u, '')
  return async (path, { method = 'GET', body } = {}) => {
    const response = await fetchImpl(`${root}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'deepseek-harness-weighted-approval',
        'X-GitHub-Api-Version': API_VERSION,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!response.ok) {
      const responseBody = await response.text()
      throw new GitHubApiError(
        `GitHub API ${method} ${path} returned ${response.status}: ${JSON.stringify(responseBody)}`,
        response.status,
      )
    }
    if (response.status === 204) return undefined
    return response.json()
  }
}

/**
 * Fetch every pull-request review or fail before scoring a partial list.
 * @param {(path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>} api GitHub API caller.
 * @param {string} repository Owner/name repository identifier.
 * @param {number} pullNumber Pull-request number.
 * @returns {Promise<unknown[]>} Complete review list within the supported limit.
 */
export async function listPullRequestReviews(api, repository, pullNumber) {
  return listRecords(api, `/repos/${repository}/pulls/${pullNumber}/reviews`, 'pull-request reviews')
}

async function listRecords(api, path, subject) {
  const records = []
  for (let page = 1; ; page++) {
    const response = await api(`${path}?per_page=${PAGE_SIZE}&page=${page}`)
    if (!Array.isArray(response)) throw new Error(`${subject} response is not an array`)
    records.push(...response)
    if (response.length < PAGE_SIZE) return records
    if (records.length >= MAX_PULL_REQUEST_RECORDS) {
      throw new Error(`${subject} exceed ${MAX_PULL_REQUEST_RECORDS} records`)
    }
  }
}

async function delegationCommands(api, comments) {
  const candidates = []
  for (const comment of comments) {
    if (!isRecord(comment)) throw new Error('pull-request comment is not an object')
    if (comment.user === null) continue
    if (typeof comment.body !== 'string') throw new Error('pull-request comment has no body')
    accountId(comment.user, 'delegation author')
    const match = /^\/delegate @([^\s]+)$/u.exec(comment.body.trim())
    if (!match || !LOGIN.test(match[1])) continue
    const login = validateLogin(comment.user?.login, 'delegation author')
    if (!Number.isSafeInteger(comment.id) || comment.id <= 0) throw new Error('delegation comment has no valid ID')
    if (!comment.node_id || !comment.user.node_id) throw new Error('delegation comment has no account or node ID')
    candidates.push({ comment, login, delegate: match[1], createdAt: timestamp(comment.created_at, 'delegation comment') })
  }
  const commands = []
  for (let offset = 0; offset < candidates.length; offset += PAGE_SIZE) {
    const batch = candidates.slice(offset, offset + PAGE_SIZE)
    const response = await api('/graphql', {
      method: 'POST',
      body: {
        query: `query($ids: [ID!]!) {
          nodes(ids: $ids) { ... on IssueComment {
            id body createdAt lastEditedAt
            author { ... on Node { id } }
            editor { ... on Node { id } }
          } }
        }`,
        variables: { ids: batch.map(({ comment }) => comment.node_id) },
      },
    })
    const nodes = response?.data?.nodes
    if (response?.errors?.length || !Array.isArray(nodes) || nodes.length !== batch.length) {
      throw new Error('delegation comment editor history is incomplete')
    }
    for (const [index, command] of batch.entries()) {
      const node = nodes[index]
      const { comment } = command
      if (node?.id !== comment.node_id || node.body !== comment.body || node.createdAt !== comment.created_at
        || node.author?.id !== comment.user.node_id || node.lastEditedAt === undefined) {
        throw new Error('delegation comment changed or editor history is incomplete')
      }
      // Other writers can edit a comment without changing its original author.
      if (node.lastEditedAt !== null && node.editor?.id !== node.author.id) continue
      commands.push(command)
    }
  }
  return commands
}

// Reviews must first pass effectiveReviewDecisions; commands retain creation order after edits.
function effectiveDelegations(commands, reviews, writers) {
  const delegations = new Map()
  for (const { login, delegate, comment, createdAt } of commands) {
    const key = login.toLowerCase()
    if (!writers.has(key) || !writers.has(delegate.toLowerCase())) continue
    if (key === delegate.toLowerCase()) delegations.delete(key)
    else delegations.set(key, { delegate: delegate.toLowerCase(), commentId: comment.id, createdAt })
  }
  for (const review of reviews) {
    if (review.user === null || review.state.toUpperCase() === 'PENDING') continue
    const login = review.user.login.toLowerCase()
    const delegation = delegations.get(login)
    if (delegation && timestamp(review.submitted_at, 'submitted review') >= delegation.createdAt) {
      delegations.delete(login)
    }
  }
  return delegations
}

function timestamp(value, subject) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(time)) throw new Error(`${subject} has no valid timestamp`)
  return time
}

/**
 * Evaluate approval points from current reviews and repository permissions.
 * @param {{event: unknown, policySource: string, readApi: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, getOwnership?: typeof productionOwnership, getMergedCount?: typeof countMergedAuthorPulls}} options Runtime inputs; readApi performs every repository read with the read-only installation token.
 * @returns {Promise<{pull: {repository: string, number: number, headSha: string}, state: 'pending' | 'success', description: string, points: number, authorCredit: {mergedCount: number | null, points: number} | null, requiredPoints: number, approvals: Array<{login: string, points: number, delegatedTo?: string, ownership?: {ownedLines: number, totalLines: number}}>, delegations: Array<{login: string, delegatedTo: string, commentId: number, reviewIds: number[], approved: boolean}>, blockers: string[], ignoredReviewers: string[]}>} Approval decision and status payload fields; approval login owns the points, delegatedTo supplies its decision, delegations contains eligible active commands and their superseded decision review IDs, null author credit means credit was not evaluated, and null mergedCount means fixed author points.
 */
export async function evaluateApproval({ event, policySource, readApi, getOwnership = productionOwnership, getMergedCount = countMergedAuthorPulls }) {
  const pull = pullRequestFromEvent(event)
  const policy = parseApprovalPolicy(policySource)
  if (pull.draft) {
    return approvalResult(pull, policy.requiredPoints, [], [], [], 'pending', 'draft pull request')
  }

  const reviews = await listPullRequestReviews(readApi, pull.repository, pull.number)
  // The publisher's own review records the decision, and an unmarked machine review is still the
  // publisher's. Counting it would let the machine account reach the threshold it evaluates.
  const reviewerReviews = reviews.filter(review => !isPublisherAuthored(review))
  const decisions = effectiveReviewDecisions(reviewerReviews)
    .filter(({ login }) => login.toLowerCase() !== pull.author.toLowerCase())
  const comments = await listRecords(readApi, `/repos/${pull.repository}/issues/${pull.number}/comments`, 'pull-request comments')
  // Delegation is a reviewer action; machine-authored commands and machine recipients are not eligible.
  const commands = await delegationCommands(readApi, comments.filter(comment => !isPublisherAuthored(comment)))
  const participants = new Map(decisions.map(({ login }) => [login.toLowerCase(), login]))
  for (const { login, delegate } of commands) {
    participants.set(login.toLowerCase(), participants.get(login.toLowerCase()) ?? login)
    participants.set(delegate.toLowerCase(), participants.get(delegate.toLowerCase()) ?? delegate)
  }
  participants.delete(pull.author.toLowerCase())
  participants.delete(PUBLISHER_LOGIN)
  const writers = new Set()
  const ignoredReviewers = []
  for (const [key, login] of participants) {
    const permission = await reviewerPermission(readApi, pull.repository, login)
    if (WRITABLE_PERMISSIONS.has(permission)) writers.add(key)
    else ignoredReviewers.push(login)
  }
  const delegations = effectiveDelegations(commands, reviewerReviews, writers)
  const approvals = []
  const activeDelegations = []
  const blockers = decisions.filter(({ login, state }) => writers.has(login.toLowerCase()) && state === 'CHANGES_REQUESTED')
    .map(({ login }) => login)
  const approved = new Set(decisions.filter(({ state }) => state === 'APPROVED').map(({ login }) => login.toLowerCase()))
  for (const key of writers) {
    const delegation = delegations.get(key)
    const target = delegation?.delegate
    const delegatedTo = writers.has(target) ? target : undefined
    if (delegatedTo) activeDelegations.push({
      login: participants.get(key), delegatedTo: participants.get(delegatedTo), commentId: delegation.commentId, approved: approved.has(delegatedTo),
      reviewIds: reviewerReviews.filter(review => review.user?.login.toLowerCase() === key
        && ['APPROVED', 'CHANGES_REQUESTED'].includes(review.state.toUpperCase()))
        .map(review => positiveInteger(review.id, 'delegated review ID')),
    })
    if (!approved.has(delegatedTo ?? key)) continue
    approvals.push({
      login: participants.get(key),
      points: policy.reviewerPoints.get(key) ?? policy.defaultPoints,
      ...(delegatedTo ? { delegatedTo: participants.get(delegatedTo) } : {}),
    })
  }
  let authorCredit = null
  const reviewerPoints = approvals.reduce((sum, approval) => sum + approval.points, 0)
  if (blockers.length === 0 && reviewerPoints < policy.requiredPoints) {
    const fixedPoints = FIXED_AUTHOR_POINTS.get(pull.author.toLowerCase())
    const mergedCount = fixedPoints === undefined ? await getMergedCount(pull, readApi) : null
    authorCredit = { mergedCount, points: fixedPoints ?? authorCreditPoints(mergedCount) }
  }
  const pointsBeforeOwnership = reviewerPoints + (authorCredit?.points ?? 0)
  if (blockers.length === 0 && pointsBeforeOwnership < policy.requiredPoints
    && approvals.some(approval => approval.points === policy.defaultPoints)) {
    const ownership = await getOwnership(pull, readApi)
    for (const approval of approvals) {
      if (approval.points !== policy.defaultPoints) continue
      const ownedLines = ownership.reviewerLines[approval.login.toLowerCase()] ?? 0
      approval.ownership = { ownedLines, totalLines: ownership.totalLines }
      if (ownership.totalLines > 0) approval.points = Math.min(policy.requiredPoints, policy.defaultPoints
        + (policy.requiredPoints - policy.defaultPoints) * 4 * ownedLines / ownership.totalLines)
    }
  }
  approvals.sort((left, right) => left.login.localeCompare(right.login, 'en'))
  blockers.sort((left, right) => left.localeCompare(right, 'en'))
  ignoredReviewers.sort((left, right) => left.localeCompare(right, 'en'))
  const points = approvals.reduce((total, approval) => {
    const next = total + approval.points
    if (!Number.isFinite(next) || next > Number.MAX_SAFE_INTEGER) throw new Error('approval points must be finite and at most Number.MAX_SAFE_INTEGER')
    return next
  }, authorCredit?.points ?? 0)
  if (blockers.length > 0) {
    return approvalResult(pull, policy.requiredPoints, approvals, blockers, ignoredReviewers, 'pending',
      `${blockers.length} blocking change request${blockers.length === 1 ? '' : 's'}`, authorCredit, activeDelegations)
  }
  // Tolerate floating-point addition error without rounding approval scores. A pending score that
  // rounds to the threshold is shown with the last representable point value instead.
  const state = points + 1e-12 >= policy.requiredPoints ? 'success' : 'pending'
  const shownPoints = state === 'pending' && formatPoints(points) >= policy.requiredPoints
    ? displayedPoints(points) : formatPoints(points)
  return approvalResult(
    pull,
    policy.requiredPoints,
    approvals,
    blockers,
    ignoredReviewers,
    state,
    `${shownPoints}/${policy.requiredPoints} approval points${authorCredit ? ` (author ${authorCredit.points})` : ''}`,
    authorCredit,
    activeDelegations,
  )
}

/**
 * Evaluate and publish the required commit status, publishing an error status when evaluation fails.
 * Every write uses the explicit client for its permission: the legacy installation token updates the
 * status and delegated reviews, and the checks-only installation token maintains the decision check
 * run. The check run is an advisory label; a missing or failed check credential is logged and never
 * changes the required status or uses another token.
 * @param {{event: unknown, policySource: string, readApi: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, writeApi: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, checkApi?: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, checkAppSlug?: string, runUrl: string, write?: (line: string) => void, getOwnership?: typeof productionOwnership, getMergedCount?: typeof countMergedAuthorPulls}} options Runtime inputs; readApi performs repository reads, writeApi writes the legacy status, dismissal, and review-request calls, and checkApi publishes the decision check run to runs owned by checkAppSlug when both are configured.
 * @returns {Promise<Awaited<ReturnType<typeof evaluateApproval>>>} Published approval decision.
 */
export async function runApprovalCheck({ event, policySource, readApi, writeApi, checkApi, checkAppSlug, runUrl, getOwnership = productionOwnership, getMergedCount = countMergedAuthorPulls, write = line => process.stdout.write(`${line}\n`) }) {
  const pull = pullRequestFromEvent(event)
  await publishStatus(writeApi, pull, 'pending', 'Evaluating approval points.', runUrl)
  let result
  let dismissedDelegation = false
  try {
    result = await evaluateApproval({ event, policySource, readApi, getOwnership, getMergedCount })
    for (const delegation of result.delegations) {
      for (const reviewId of delegation.reviewIds) {
        const dismissed = await writeApi(`/repos/${pull.repository}/pulls/${pull.number}/reviews/${reviewId}/dismissals`, {
          method: 'PUT',
          body: { message: `@${delegation.login} delegated approval to @${delegation.delegatedTo} via /delegate.`, event: 'DISMISS' },
        })
        if (!isRecord(dismissed) || dismissed.id !== reviewId || dismissed.state !== 'DISMISSED') {
          throw new Error('delegated review dismissal was not confirmed')
        }
        // Signal on the first confirmed dismissal; a later dismissal or re-evaluation failure
        // must not suppress the machine pilot's refresh.
        if (!dismissedDelegation) {
          dismissedDelegation = true
          if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'dismissed=true\n')
        }
        write(`Dismissed @${delegation.login}'s review ${reviewId} for delegation to @${delegation.delegatedTo}.`)
      }
    }
    if (result.delegations.some(({ reviewIds }) => reviewIds.length)) {
      result = await evaluateApproval({ event, policySource, readApi, getOwnership, getMergedCount })
    }
  } catch (error) {
    await publishStatus(writeApi, pull, 'error', 'Approval evaluation failed.', runUrl)
    await tryPublishCheck(checkApi, pull, 'failure', 'Approval evaluation failed.', runUrl, write, checkAppSlug)
    throw error
  }
  write(result.authorCredit
    ? `Author credit: ${result.authorCredit.points} (${result.authorCredit.mergedCount === null ? `fixed for @${pull.author}` : `${result.authorCredit.mergedCount} merged PRs`}).`
    : `Author credit: not evaluated (${pull.draft ? 'draft' : result.blockers.length ? 'blocking review' : 'reviewer points suffice'}).`)
  write(`Approval score: ${result.points}/${result.requiredPoints}.`)
  writeList(write, 'Counted approvals', result.approvals.map(({ login, points, ownership, delegatedTo }) =>
    `@${login}: ${points}${delegatedTo ? ` (delegated to @${delegatedTo})` : ''}${ownership ? ` (${ownership.ownedLines}/${ownership.totalLines} old production lines)` : ''}`))
  writeList(write, 'Blocking change requests', result.blockers.map(login => `@${login}`))
  writeList(write, 'Ignored reviewers without write access', result.ignoredReviewers.map(login => `@${login}`))
  await publishStatus(writeApi, pull, result.state, result.description, runUrl)
  await tryPublishCheck(checkApi, pull, result.state === 'success' ? 'success' : 'action_required', result.description, runUrl, write, checkAppSlug)
  write(`Published ${JSON.stringify(STATUS_CONTEXT)} status ${JSON.stringify(result.state)}.`)
  try {
    await requestDelegatedReviews(result, readApi, writeApi, write)
  } catch (error) {
    write(`Review request failed; approval score is unchanged and the next evaluation will retry: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`)
  }
  return result
}

/**
 * Revoke a previous success before dependency installation, or report its failure.
 * The pending status is written first, so a missing or failed decision token never prevents the
 * required status from leaving an earlier success. A check revoke that cannot complete is logged
 * after that status write and does not fail the phase.
 * @param {{event: unknown, writeApi: (path: string, options: object) => Promise<unknown>, checkApi?: (path: string, options: object) => Promise<unknown>, checkAppSlug?: string, runUrl: string, phase: string, write?: (line: string) => void}} options Publication inputs; writeApi writes the legacy status, checkApi publishes the decision check run, and checkAppSlug selects the runs it can update.
 * @returns {Promise<void>} Completion of the status write and the corresponding check-run write.
 */
export async function publishApprovalPhase({ event, writeApi, checkApi, checkAppSlug, runUrl, phase, write = line => process.stdout.write(`${line}\n`) }) {
  const pull = pullRequestFromEvent(event)
  if (phase === 'pending') {
    await publishStatus(writeApi, pull, 'pending', 'Preparing approval evaluation.', runUrl)
    if (!checkConfigured(checkApi, checkAppSlug)) {
      write('Decision check run not revoked; DECISION_TOKEN and DECISION_APP_SLUG are not both set. The required status is pending.')
      return
    }
    try {
      await revokeApproval(checkApi, pull, runUrl, checkAppSlug)
    } catch (error) {
      write(`Decision check run not revoked; the commit status is unchanged: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`)
    }
    return
  }
  if (phase === 'error') {
    await publishStatus(writeApi, pull, 'error', 'Approval setup or evaluation failed.', runUrl)
    return tryPublishCheck(checkApi, pull, 'failure', 'Approval setup or evaluation failed.', runUrl, write, checkAppSlug)
  }
  throw new Error('invalid approval setup phase')
}

/**
 * Resolve the reviewed pull request from a completed run of the review-event workflow file.
 * @param {{event: unknown, api: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>}} options Trusted workflow inputs.
 * @returns {Promise<Record<string, unknown> | null>} Event with a current pull request, or null after the PR closes or its head changes.
 */
export async function approvalEventFromWorkflowRun({ event, api }) {
  const repository = repositoryFromEvent(event)
  // GitHub can expand run-name into name; the file path identifies the source workflow.
  if (!isRecord(event.workflow_run)
    || event.workflow_run.path !== '.github/workflows/weighted-approval-review-event.yml'
    || event.workflow_run.event !== 'pull_request_review' || event.workflow_run.conclusion !== 'success') {
    throw new Error('event has no successful weighted approval review workflow run')
  }
  const expectedHeadSha = validateHeadSha(event.workflow_run.head_sha, 'workflow run')
  const pullNumber = parsePullNumber(event.workflow_run.display_title)
  if (!Array.isArray(event.workflow_run.pull_requests)) {
    throw new Error('workflow run has no pull_requests array')
  }
  if (event.workflow_run.pull_requests.length > 0
    && !event.workflow_run.pull_requests.some(pull => isRecord(pull) && pull.number === pullNumber)) {
    throw new Error(`workflow run is not associated with pull request #${pullNumber}`)
  }
  const pull = await api(`/repos/${repository}/pulls/${pullNumber}`)
  if (!isRecord(pull) || !isRecord(pull.head)) throw new Error(`pull request #${pullNumber} response is invalid`)
  if (!['open', 'closed'].includes(pull.state)) throw new Error('pull request has an invalid state')
  if (pull.state === 'closed' || pull.head.sha !== expectedHeadSha) return null
  return { ...event, pull_request: pull }
}

/**
 * Resolve a PR conversation comment to the current pull request; ordinary issues are skipped.
 * @param {{event: unknown, api: (path: string) => Promise<unknown>}} options Comment event and API caller.
 * @returns {Promise<Record<string, unknown> | null>} Current PR event, or null for an issue or closed PR.
 */
export async function approvalEventFromComment({ event, api }) {
  const repository = repositoryFromEvent(event)
  if (!isRecord(event.issue)) throw new Error('comment event has no issue')
  if (!isRecord(event.issue.pull_request)) return null
  const number = event.issue.number
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error('comment event has no valid pull-request number')
  const pull = await api(`/repos/${repository}/pulls/${number}`)
  if (!isRecord(pull) || pull.number !== number || !['open', 'closed'].includes(pull.state)) {
    throw new Error('comment pull-request response is invalid')
  }
  if (pull.state === 'closed') return null
  const resolved = { ...event, pull_request: pull }
  pullRequestFromEvent(resolved)
  return resolved
}

/**
 * Refresh a pull-request event before any status write; closed PRs and stale heads are skipped.
 * @param {{event: unknown, api: (path: string) => Promise<unknown>}} options Pull-request event and API caller.
 * @returns {Promise<Record<string, unknown> | null>} Live event, or null for a closed PR or superseded head.
 */
export async function approvalEventFromPullRequest({ event, api }) {
  const expected = pullRequestFromEvent(event)
  const resolved = await approvalEventFromComment({ event: { ...event, issue: { number: expected.number, pull_request: {} } }, api })
  if (resolved === null || resolved.pull_request.head.sha !== expected.headSha) return null
  return { ...event, pull_request: resolved.pull_request }
}

async function requestDelegatedReviews(result, readApi, writeApi, write) {
  const recipients = new Map(result.delegations.filter(({ approved }) => !approved)
    .map(({ delegatedTo }) => [delegatedTo.toLowerCase(), delegatedTo]))
  if (!recipients.size) return
  const path = `/repos/${result.pull.repository}/pulls/${result.pull.number}/requested_reviewers`
  const requested = await readApi(path)
  if (!isRecord(requested) || !Array.isArray(requested.users)) throw new Error('requested reviewers response has no users array')
  for (const user of requested.users) recipients.delete(validateLogin(user?.login, 'requested reviewer').toLowerCase())
  if (!recipients.size) return
  await writeApi(path, { method: 'POST', body: { reviewers: [...recipients.values()] } })
  write(`Requested delegated reviews from ${[...recipients.values()].map(login => `@${login}`).join(', ')}.`)
}

function approvalResult(pull, requiredPoints, approvals, blockers, ignoredReviewers, state, detail, authorCredit = null, delegations = []) {
  return {
    pull: { repository: pull.repository, number: pull.number, headSha: pull.headSha },
    state,
    description: `${detail}.`,
    points: approvals.reduce((total, approval) => total + approval.points, authorCredit?.points ?? 0),
    authorCredit,
    requiredPoints,
    approvals,
    delegations,
    blockers,
    ignoredReviewers,
  }
}

async function reviewerPermission(api, repository, login) {
  let response
  try {
    response = await api(`/repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`)
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) return 'none'
    throw error
  }
  if (!isRecord(response) || typeof response.permission !== 'string') {
    throw new Error(`collaborator permission response for @${login} has no permission`)
  }
  return response.permission.toLowerCase()
}

function checkConfigured(checkApi, checkAppSlug) {
  return typeof checkApi === 'function' && typeof checkAppSlug === 'string' && checkAppSlug.length > 0
}

// The required gate is the commit status; this check run reports the same decision as a conclusion
// label and is not required. Missing or failed check credentials are logged and never change the
// status, and no other token is used for the check.
async function tryPublishCheck(checkApi, pull, conclusion, title, runUrl, write, appSlug) {
  if (!checkConfigured(checkApi, appSlug)) {
    write('Decision check run not published; DECISION_TOKEN and DECISION_APP_SLUG are not both set. The commit status is unchanged.')
    return
  }
  try {
    await publishCheck(checkApi, pull, conclusion, title, runUrl, appSlug)
  } catch (error) {
    write(`Decision check run not published; the commit status is unchanged: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`)
  }
}

async function publishCheck(checkApi, pull, conclusion, title, runUrl, appSlug) {
  requireHttpsRunUrl(runUrl)
  const body = { status: 'completed', conclusion, details_url: runUrl, output: { title, summary: `${title} [Workflow run](${runUrl})` } }
  const runs = await decisionRuns(checkApi, pull, appSlug)
  if (runs.length === 0) {
    await checkApi(`/repos/${pull.repository}/check-runs`, {
      method: 'POST',
      body: { name: CHECK_NAME, head_sha: pull.headSha, external_id: CHECK_RUN_MARKER, ...body },
    })
    return
  }
  for (const run of runs) {
    if (!Number.isSafeInteger(run.id)) throw new Error('check run has no valid id')
    await checkApi(`/repos/${pull.repository}/check-runs/${run.id}`, { method: 'PATCH', body })
  }
}

// A head without a decision starts in progress; a published success becomes action_required, so an
// interrupted evaluation cannot leave a success that its current inputs no longer support.
async function revokeApproval(checkApi, pull, runUrl, appSlug) {
  requireHttpsRunUrl(runUrl)
  const title = 'Preparing approval evaluation.'
  const output = { title, summary: `${title} [Workflow run](${runUrl})` }
  const runs = await decisionRuns(checkApi, pull, appSlug)
  if (runs.length === 0) {
    await checkApi(`/repos/${pull.repository}/check-runs`, {
      method: 'POST',
      body: { name: CHECK_NAME, head_sha: pull.headSha, external_id: CHECK_RUN_MARKER, status: 'in_progress', details_url: runUrl, output },
    })
    return
  }
  for (const run of runs) {
    if (!Number.isSafeInteger(run.id)) throw new Error('check run has no valid id')
    // The label is not a gate; only a published success has to stop claiming the policy holds.
    if (run.conclusion !== 'success') continue
    await checkApi(`/repos/${pull.repository}/check-runs/${run.id}`, {
      method: 'PATCH',
      body: { status: 'completed', conclusion: 'action_required', details_url: runUrl, output },
    })
  }
}

// A completed check run never returns to in_progress: GitHub answers 200 and leaves it completed.
async function decisionRuns(checkApi, pull, appSlug) {
  const listed = await checkApi(`/repos/${pull.repository}/commits/${pull.headSha}/check-runs?check_name=${encodeURIComponent(CHECK_NAME)}&filter=all&per_page=100`)
  if (!isRecord(listed) || !Array.isArray(listed.check_runs) || listed.total_count !== listed.check_runs.length) {
    throw new Error('check-run list response is invalid or incomplete')
  }
  // The checks-only installation token can update only the runs its own App created, so the pinned
  // slug selects the decision runs this token owns and excludes every other integration.
  return listed.check_runs.filter(run => isRecord(run) && isRecord(run.app) && run.app.slug === appSlug)
}

function requireHttpsRunUrl(runUrl) {
  if (!/^https:\/\/[^\s]+$/u.test(runUrl)) throw new Error('workflow run URL must use HTTPS')
}

async function publishStatus(api, pull, state, description, runUrl) {
  if (!/^https:\/\/[^\s]+$/u.test(runUrl)) throw new Error('workflow run URL must use HTTPS')
  if (description.length > 140) throw new Error('commit status description exceeds 140 characters')
  await api(`/repos/${pull.repository}/statuses/${pull.headSha}`, {
    method: 'POST',
    body: {
      state,
      context: STATUS_CONTEXT,
      description,
      target_url: runUrl,
    },
  })
}

function pullRequestFromEvent(event) {
  const repository = repositoryFromEvent(event)
  if (!isRecord(event.pull_request) || !isRecord(event.pull_request.user)
    || !isRecord(event.pull_request.head)) {
    throw new Error('event has no pull_request')
  }
  const pull = event.pull_request
  if (!Number.isSafeInteger(pull.number) || pull.number <= 0) throw new Error('pull request has no valid number')
  if (typeof pull.draft !== 'boolean') throw new Error('pull request has no draft flag')
  const author = validateLogin(pull.user.login, 'pull-request author')
  // REST node_id and GraphQL id identify the same global account node.
  if (typeof pull.user.node_id !== 'string' || !pull.user.node_id) throw new Error('pull request has no author account ID')
  const headSha = validateHeadSha(pull.head.sha, 'pull request')
  return {
    repository,
    number: pull.number,
    draft: pull.draft,
    author,
    authorId: pull.user.node_id,
    headSha,
  }
}

function repositoryFromEvent(event) {
  if (!isRecord(event) || !isRecord(event.repository) || typeof event.repository.full_name !== 'string'
    || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(event.repository.full_name)) {
    throw new Error('event has no valid repository.full_name')
  }
  return event.repository.full_name
}

function validateHeadSha(value, subject) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/u.test(value)) {
    throw new Error(`${subject} has no valid head SHA`)
  }
  return value
}

function parsePullNumber(source) {
  if (typeof source !== 'string') throw new Error('review event has no valid run title')
  const match = /^weighted-approval-review-event:([1-9][0-9]*)$/u.exec(source)
  if (!match) throw new Error('review event has no valid run title')
  const pullNumber = Number(match[1])
  if (!Number.isSafeInteger(pullNumber)) throw new Error('review event pull request number is not a safe integer')
  return pullNumber
}

function positiveInteger(value, field) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${field} must be a positive integer`)
  return value
}

function validateLogin(value, subject) {
  if (typeof value !== 'string' || !LOGIN.test(value)) throw new Error(`${subject} has an invalid login`)
  return value
}

function writeList(write, title, entries) {
  write(`${title}:`)
  if (entries.length === 0) write('- (none)')
  else for (const entry of entries) write(`- ${entry}`)
}

function accountId(user, subject) {
  if (!isRecord(user) || !Number.isSafeInteger(user.id) || user.id <= 0) {
    throw new Error(`${subject} has no valid account ID`)
  }
  return user.id
}

export function isPublisherAuthored(record) {
  return isRecord(record) && isRecord(record.user) && record.user.id === PUBLISHER_USER_ID
}

function formatPoints(points) {
  return Number(points.toFixed(3))
}

function displayedPoints(points) {
  return Number((Math.floor(points * 1000) / 1000).toFixed(3))
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Capture the legacy write and decision installation tokens and remove them from the process
 * environment, so evaluation and its child processes cannot inherit a credential that writes. The
 * constructed API clients retain their token values.
 * @param {NodeJS.ProcessEnv} [environment] Process environment to read and clear.
 * @returns {{writeToken: string | undefined, decisionToken: string | undefined}} Captured write-scoped tokens.
 */
export function withdrawLegacyWriteCredentials(environment = process.env) {
  const writeToken = environment.LEGACY_WRITE_TOKEN
  const decisionToken = environment.DECISION_TOKEN
  delete environment.LEGACY_WRITE_TOKEN
  delete environment.DECISION_TOKEN
  return { writeToken, decisionToken }
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH
  if (!eventPath) throw new Error('GITHUB_EVENT_PATH is not set')
  // Each installation token is read from its own variable. The job token is never a fallback for
  // repository reads, legacy writes, or the decision check.
  const readToken = process.env.READ_TOKEN
  if (!readToken) throw new Error('READ_TOKEN is not set')
  const writeToken = process.env.LEGACY_WRITE_TOKEN
  if (!writeToken) throw new Error('LEGACY_WRITE_TOKEN is not set')
  const decisionToken = process.env.DECISION_TOKEN
  const decisionAppSlug = process.env.DECISION_APP_SLUG
  const apiUrl = process.env.GITHUB_API_URL
  let event = JSON.parse(readFileSync(eventPath, 'utf8'))
  const policySource = readFileSync(new URL('approval-policy.json', import.meta.url), 'utf8')
  const readApi = createGitHubApi({ token: readToken, apiUrl })
  const writeApi = createGitHubApi({ token: writeToken, apiUrl })
  const checkApi = decisionToken ? createGitHubApi({ token: decisionToken, apiUrl }) : undefined
  withdrawLegacyWriteCredentials()
  if (isRecord(event) && isRecord(event.issue)) {
    event = await approvalEventFromComment({ event, api: readApi })
  } else if (isRecord(event) && isRecord(event.workflow_run)) {
    event = await approvalEventFromWorkflowRun({ event, api: readApi })
  } else {
    event = await approvalEventFromPullRequest({ event, api: readApi })
  }
  if (event === null) {
    process.stdout.write('Skipped an issue, closed pull request, or superseded pull-request head.\n')
    return
  }
  const phase = process.argv[2]
  const runUrl = process.env.GITHUB_RUN_URL ?? ''
  if (phase) {
    await publishApprovalPhase({ event, writeApi, checkApi, checkAppSlug: decisionAppSlug, runUrl, phase })
    if (phase === 'pending' && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'active=true\n')
    return
  }
  await runApprovalCheck({ event, policySource, readApi, writeApi, checkApi, checkAppSlug: decisionAppSlug, runUrl })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`weighted approval failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

export { displayedPoints, formatPoints, isRecord, listRecords, positiveInteger, pullRequestFromEvent, writeList }
