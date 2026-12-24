#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { productionOwnership, purgeWriteCredentials } from './blame-ownership.mjs'
import { countMergedAuthorPulls } from './author-weight.mjs'
import { approvalScope } from './product-approval.mjs'
import {
  APPROVAL_BOT_LOGIN, APPROVAL_BOT_USER_ID, approvalKeywords, approvalEventFromComment, approvalEventFromPullRequest, approvalEventFromWorkflowRun, createGitHubApi,
  displayedPoints, evaluateApproval, formatPoints, isPublisherAuthored, isRecord, listPullRequestReviews, listRecords,
  positiveInteger, pullRequestFromEvent, PUBLISHER_LOGIN, PUBLISHER_USER_ID, writeList,
} from './check-approval.mjs'

const STATUS_MARKER = '<!-- weighted-approval -->'
const CANONICAL_PULL_NUMBER = /^[1-9][0-9]*$/u
const MAX_DISPLAYED_FILES = 20

export { APPROVAL_BOT_LOGIN, APPROVAL_BOT_USER_ID } from './check-approval.mjs'

/**
 * Prove that the machine-user PAT belongs to the expected account before any review write.
 * @param {(path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>} api Review-write API caller.
 * @returns {Promise<{id: number, login: string}>} Pinned machine-user identity.
 */
export async function verifyPublisherIdentity(api) {
  const user = await api('/user')
  if (!isRecord(user) || user.id !== PUBLISHER_USER_ID
    || typeof user.login !== 'string' || user.login.toLowerCase() !== PUBLISHER_LOGIN) {
    throw new Error(`APPROVAL_TOKEN is not the @${PUBLISHER_LOGIN} machine user (User ID ${PUBLISHER_USER_ID})`)
  }
  return { id: PUBLISHER_USER_ID, login: PUBLISHER_LOGIN }
}

/**
 * Identify a status comment by its first line and the approval App's bot account.
 * @param {unknown} record Pull-request comment record.
 * @returns {boolean} Whether the record is a status comment this publisher maintains.
 */
export function isStatusComment(record) {
  return isRecord(record) && isRecord(record.user) && record.user.id === APPROVAL_BOT_USER_ID
    && typeof record.body === 'string' && record.body.split('\n', 1)[0] === STATUS_MARKER
}

/**
 * Identify a marked review authored by the machine user.
 * @param {unknown} record Pull-request review record.
 * @returns {boolean} Whether the review belongs to the approval publisher.
 */
export function isPublisherReview(record) {
  return isPublisherAuthored(record) && typeof record.body === 'string' && record.body.includes(STATUS_MARKER)
}

/**
 * Parse the review coverage result passed from the coverage job. A missing, malformed, or unsupported result becomes
 * null, so it cannot change the weighted decision and the status comment reports it as unavailable.
 * @param {string | undefined} source The action's single-line JSON output.
 * @returns {{schemaVersion: 1, complete: boolean, markdown: string} | null} Parsed result, or null when unavailable.
 */
export function parseReviewResult(source) {
  if (typeof source !== 'string' || source.trim() === '') return null
  let parsed
  try {
    parsed = JSON.parse(source)
  } catch {
    return null
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1 || typeof parsed.complete !== 'boolean'
    || typeof parsed.markdown !== 'string' || parsed.markdown.trim() === '') return null
  // The check strips mentions before producing this block; strip again so a future producer cannot notify reviewers.
  return { schemaVersion: 1, complete: parsed.complete, markdown: parsed.markdown.replace(/@/gu, '') }
}

/**
 * Evaluate a refreshed PR event and publish its outcome. Repository reads use the read-only App
 * installation token, approver team reads use the members-read App installation token,
 * status-comment mutations use the approval App's installation token, and review writes use the
 * machine-user PAT. A failed shared PR evaluation also removes the stale App comment when possible.
 * @param {{event: unknown, policySource: string, productApprovalTeamSource?: string, readApi: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, teamApi?: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, commentApi?: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, reviewApi?: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, reviewResultAuthor?: string, reviewResult?: {schemaVersion: 1, complete: boolean, markdown: string} | null, getOwnership?: typeof productionOwnership, getMergedCount?: typeof countMergedAuthorPulls, getApprovalScope?: typeof approvalScope, write?: (line: string) => void}} options Runtime inputs; readApi owns every repository read, teamApi owns organization team-member reads, commentApi owns creating, updating, and deleting the status comment, reviewApi is optional until an approval submit or dismissal, reviewResult is the advisory coverage for reviewResultAuthor (a matching login is required for shared PRs, optional on ordinary PRs), and each write client fails only when the phase that needs it starts.
 * @returns {Promise<Awaited<ReturnType<typeof evaluateApproval>>>} Evaluated approval decision.
 */
export async function runApprovalCheck({ event, policySource, productApprovalTeamSource, readApi, teamApi, commentApi, reviewApi, reviewResultAuthor, reviewResult = null, getOwnership = productionOwnership, getMergedCount = countMergedAuthorPulls, getApprovalScope = approvalScope, write = line => process.stdout.write(`${line}\n`) }) {
  if (typeof readApi !== 'function') throw new Error('runApprovalCheck requires the read token API as readApi')
  const pull = pullRequestFromEvent(event)
  const reviewWrite = lazyReviewWrite(reviewApi)
  const commentWrite = lazyCommentWrite(commentApi)
  let result
  let reviews
  try {
    result = await evaluateApproval({ event, policySource, productApprovalTeamSource, readApi, teamApi, getOwnership, getMergedCount, getApprovalScope })
    if (pull.shared && !pull.draft) {
      reviews = await listPullRequestReviews(readApi, pull.repository, pull.number)
      const current = await requireEvaluatedPull(readApi, pull, event.pull_request)
      if (current.body !== event.pull_request.body) {
        throw new Error('The Operator declaration may have changed before approval publication')
      }
    }
  } catch (error) {
    return discardEvaluation({ error, readApi, reviewWrite, commentWrite, pull, reviews, write })
  }
  const coverageAuthor = reviewResultAuthor?.trim().toLowerCase()
  if ((pull.shared || coverageAuthor) && coverageAuthor !== result.pull.author.toLowerCase()) reviewResult = null
  if (result.authorCredit) {
    write(`Author credit: ${result.authorCredit.points} (@${result.pull.author}, ${result.authorCredit.mergedCount} merged PRs).`)
  } else if (pull.draft) {
    write('Author credit: not evaluated (draft).')
  } else if (result.blockers.length) {
    write('Author credit: not evaluated (blocking review).')
  } else {
    write('Author credit: not evaluated (reviewer points suffice).')
  }
  write(`Approval score: ${result.state === 'success' ? formatPoints(result.points) : displayedPoints(result.points)}/${result.requiredPoints}.`)
  writeList(write, 'Counted approvals', result.approvals.map(({ login, points, ownership, delegatedTo, pointsOnly }) =>
    `@${login}: ${result.state === 'success' ? formatPoints(points) : displayedPoints(points)}${delegatedTo ? ` (${delegationLabel(delegatedTo, pointsOnly)})` : ''}${ownership ? ` (${ownership.ownedLines}/${ownership.totalLines} old production lines)` : ''}`))
  writeList(write, 'Blocking change requests', result.blockers.map(login => `@${login}`))
  writeList(write, 'Ignored reviewers without write access', result.ignoredReviewers.map(login => `@${login}`))
  if (result.operatorApproved !== null) {
    write(`Operator approval: ${result.operatorApproved ? 'approved by' : 'required from'} @${result.pull.author}.`)
  }
  for (const [name, approval] of teamResults(result)) {
    if (pull.draft) write(`${name} approval: not evaluated (draft).`)
    else if (!approval) write(`${name} approval: disabled or outside branch scope.`)
    else if (approval.files.length) writeList(write, `${name} approval (${approval.team}) required for files`, approval.files.map(file => JSON.stringify(file)))
    else write(teamSummary(name, approval))
  }

  reviews ??= await listPullRequestReviews(readApi, pull.repository, pull.number)
  const approvalReviews = reviews.filter(isApprovalReview)
  if (pull.draft) {
    await retractApprovalReviews({ reviewWrite, pull, reviews: approvalReviews, write })
    await removeStatusComment({ commentWrite, readApi, pull, write })
  } else if (result.state === 'success') {
    if (!pull.shared) await requireEvaluatedPull(readApi, pull, event.pull_request)
    const body = approvalReviewBody(result)
    const latest = reviews.findLast(review => isPublisherAuthored(review) && typeof review.state === 'string'
      && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state.toUpperCase()))
    const alreadyApproved = isPublisherReview(latest) && latest.state.toUpperCase() === 'APPROVED'
      && ((!pull.shared && latest.commit_id === pull.headSha) || latest.body.trimEnd() === body.trimEnd())
    if (!alreadyApproved) {
      const submitted = await reviewWrite(`/repos/${pull.repository}/pulls/${pull.number}/reviews`, {
        method: 'POST',
        body: { event: 'APPROVE', commit_id: pull.headSha, body },
      })
      if (!isRecord(submitted) || submitted.commit_id !== pull.headSha
        || typeof submitted.state !== 'string' || submitted.state.toUpperCase() !== 'APPROVED'
        || !isRecord(submitted.user) || submitted.user.id !== PUBLISHER_USER_ID) {
        throw new Error('approval review was not recorded for the evaluated head and machine user')
      }
      write('Submitted the weighted approval review.')
    }
    // Keep pending review coverage visible after the approval; it is advisory and never changes the decision.
    if (reviewResult !== null && !reviewResult.complete) {
      await upsertStatusComment({ commentWrite, readApi, pull, result, reviewResult, write })
    } else {
      // Keep the pending comment until the approval is confirmed, so a failed review leaves the
      // previous, still-accurate status visible.
      await removeStatusComment({ commentWrite, readApi, pull, write })
    }
  } else {
    await retractApprovalReviews({ reviewWrite, pull, reviews: approvalReviews, write })
    await upsertStatusComment({ commentWrite, readApi, pull, result, reviewResult, write })
  }
  return result
}

/**
 * Resolve a manual refresh dispatch from its canonical pull-request number, ignoring payload state.
 * @param {{event: unknown, readApi: (path: string) => Promise<unknown>}} options Workflow-dispatch event and read API caller.
 * @returns {Promise<Record<string, unknown> | null>} Current PR event, or null for a closed PR.
 */
export async function approvalEventFromWorkflowDispatch({ event, readApi }) {
  if (!isRecord(event.inputs) || typeof event.inputs.pull_number !== 'string'
    || !/^[1-9][0-9]*$/u.test(event.inputs.pull_number)) {
    throw new Error('workflow dispatch has no valid pull-request number')
  }
  const number = Number(event.inputs.pull_number)
  if (!Number.isSafeInteger(number)) throw new Error('workflow dispatch pull-request number is not a safe integer')
  return approvalEventFromComment({
    event: { repository: event.repository, issue: { number, pull_request: {} } },
    api: readApi,
  })
}

/**
 * Resolve the canonical pull-request event for one workflow trigger.
 * @param {{event: unknown, readApi: (path: string) => Promise<unknown>}} options Raw event and read API caller.
 * @returns {Promise<Record<string, unknown> | null>} Current pull-request event, or null for a skipped target.
 */
export async function resolveApprovalEvent({ event, readApi }) {
  if (isRecord(event) && Object.hasOwn(event, 'inputs')) {
    return await approvalEventFromWorkflowDispatch({ event, readApi })
  }
  if (isRecord(event) && isRecord(event.issue)) {
    return await approvalEventFromComment({ event, api: readApi })
  }
  if (isRecord(event) && isRecord(event.workflow_run)) {
    return await approvalEventFromWorkflowRun({ event, api: readApi })
  }
  return await approvalEventFromPullRequest({ event, api: readApi })
}

function lazyReviewWrite(reviewApi) {
  let verified = false
  return async (path, options) => {
    if (typeof reviewApi !== 'function') {
      throw new Error('APPROVAL_TOKEN is not set; submitting or dismissing a machine review requires the machine-user PAT')
    }
    if (!verified) {
      await verifyPublisherIdentity(reviewApi)
      verified = true
    }
    return reviewApi(path, options)
  }
}

// The comment client is checked at the first mutation, so a retraction that must precede the
// comment update still runs when COMMENT_TOKEN is missing.
function lazyCommentWrite(commentApi) {
  return async (path, options) => {
    if (typeof commentApi !== 'function') {
      throw new Error(`COMMENT_TOKEN is not set or COMMENT_APP_SLUG does not identify the @${APPROVAL_BOT_LOGIN} App; cannot write the weighted approval comment`)
    }
    return commentApi(path, options)
  }
}

function isApprovalReview(review) {
  return isPublisherReview(review) && typeof review.state === 'string'
}

async function requireEvaluatedPull(readApi, pull, evaluated) {
  const current = await readApi(`/repos/${pull.repository}/pulls/${pull.number}`)
  if (!isRecord(current) || current.state !== 'open' || current.draft !== false
    || !isRecord(current.head) || current.head.sha !== pull.headSha) {
    throw new Error('pull request closed, became a draft, or changed head before approval publication')
  }
  if (current.base?.ref !== evaluated.base?.ref || approvalKeywords(current.title).join() !== approvalKeywords(evaluated.title).join()) {
    throw new Error('pull request changed base branch or title keywords before approval publication')
  }
  return current
}

async function retractApprovalReviews({ reviewWrite, pull, reviews, write }) {
  for (const review of reviews) {
    if (review.state.toUpperCase() !== 'APPROVED') continue
    const reviewId = positiveInteger(review.id, 'approval review ID')
    const dismissed = await reviewWrite(`/repos/${pull.repository}/pulls/${pull.number}/reviews/${reviewId}/dismissals`, {
      method: 'PUT',
      body: { message: 'Weighted approval no longer holds.', event: 'DISMISS' },
    })
    if (!isRecord(dismissed) || dismissed.id !== reviewId || dismissed.state !== 'DISMISSED') {
      throw new Error('approval review dismissal was not confirmed')
    }
    write(`Dismissed the weighted approval review ${reviewId}.`)
  }
}

async function discardEvaluation({ error, readApi, reviewWrite, commentWrite, pull, reviews, write }) {
  const failures = []
  try {
    const current = reviews ?? await listPullRequestReviews(readApi, pull.repository, pull.number)
    await retractApprovalReviews({ reviewWrite, pull, reviews: current.filter(isApprovalReview), write })
  } catch (retractionError) {
    failures.push(`retracting the previous weighted approval also failed: ${errorMessage(retractionError)}`)
  }
  if (pull.shared) {
    try {
      await removeStatusComment({ commentWrite, readApi, pull, write })
    } catch (commentError) {
      failures.push(`removing the shared PR status comment also failed: ${errorMessage(commentError)}`)
    }
  }
  if (failures.length) throw new Error([errorMessage(error), ...failures].join('; '), { cause: error })
  throw error
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

async function upsertStatusComment({ commentWrite, readApi, pull, result, reviewResult, write }) {
  const comments = await listRecords(readApi, `/repos/${pull.repository}/issues/${pull.number}/comments`, 'pull-request comments')
  const existing = comments.find(isStatusComment)
  const body = statusCommentBody(result, reviewResult)
  if (!existing) {
    const created = await commentWrite(`/repos/${pull.repository}/issues/${pull.number}/comments`, { method: 'POST', body: { body } })
    if (!isRecord(created) || !isRecord(created.user) || created.user.id !== APPROVAL_BOT_USER_ID) {
      throw new Error(`the status comment was not created by the @${APPROVAL_BOT_LOGIN} App account; COMMENT_TOKEN must be that App's installation token`)
    }
    write('Created the weighted approval comment.')
    return
  }
  const commentId = positiveInteger(existing.id, 'approval comment ID')
  if (existing.body === body) return
  await commentWrite(`/repos/${pull.repository}/issues/comments/${commentId}`, { method: 'PATCH', body: { body } })
  write(`Updated the weighted approval comment ${commentId}.`)
}

async function removeStatusComment({ commentWrite, readApi, pull, write }) {
  const comments = await listRecords(readApi, `/repos/${pull.repository}/issues/${pull.number}/comments`, 'pull-request comments')
  for (const comment of comments.filter(isStatusComment)) {
    const commentId = positiveInteger(comment.id, 'approval comment ID')
    await commentWrite(`/repos/${pull.repository}/issues/comments/${commentId}`, { method: 'DELETE' })
    write(`Deleted the weighted approval comment ${commentId}.`)
  }
}

function statusCommentBody(result, reviewResult) {
  const lines = [
    STATUS_MARKER,
    `## Weighted approval: ${displayedPoints(result.points)}/${result.requiredPoints} points`,
    '',
    ...scoreBreakdown(result),
  ]
  const remaining = remainingPoints(result.points, result.requiredPoints)
  if (remaining > 0) lines.push('', `${remaining} more approval ${remaining === 1 ? 'point is' : 'points are'} required.`)
  const waiting = result.delegations.filter(({ approved }) => !approved)
  if (waiting.length > 0) {
    lines.push('', 'Delegated reviews awaited:')
    for (const delegation of waiting) lines.push(`- @${delegation.delegatedTo} for @${delegation.login}`)
  }
  if (result.ignoredReviewers.length > 0) {
    lines.push('', `Reviews without write access are not counted: ${result.ignoredReviewers.map(login => `@${login}`).join(', ')}.`)
  }
  for (const [name, approval] of teamResults(result)) {
    if (approval?.waivedBy) lines.push('', teamSummary(name, approval))
  }
  if (result.operatorApproved === false) {
    lines.push('', '## Operator approval required', '',
      `@${result.pull.author} must approve this pull request. The approval confirms the Operator declaration and adds no points.`)
  }
  if (result.blockers.length > 0) {
    lines.push('', '## Blocking change requests', '')
    for (const login of result.blockers) lines.push(`- @${login}`)
  }
  for (const [name, approval] of teamResults(result)) {
    if (!approval || approval.satisfied) continue
    lines.push('', `## ${name} approval required`, '')
    if (approval.requestedBy) {
      lines.push(teamSummary(name, approval))
      continue
    }
    const count = approval.files.length
    const kind = name === 'Product' ? 'non-comment product' : 'technical'
    const noun = count === 1 ? 'file' : 'files'
    lines.push(`${name} approval is required from a member of the \`${approval.team}\` team or their delegate (${count} ${kind} ${noun} changed):`)
    for (const file of approval.files.slice(0, MAX_DISPLAYED_FILES)) {
      lines.push(`- \`${sanitizeDisplayPath(file)}\``)
    }
    const overflow = count - MAX_DISPLAYED_FILES
    if (overflow > 0) lines.push(`- …and ${overflow} more ${overflow === 1 ? 'file' : 'files'}`)
  }
  lines.push('', '## (Optional) Review coverage', '', reviewResult === null
    ? 'Unavailable: this evaluation did not produce a review result.'
    : reviewResult.markdown.replace(/@/gu, '').trim().replace(/^### Review coverage(?:\r?\n|$)/u, '').trimStart())
  lines.push('', 'The review coverage is advisory; it does not block the weighted approval.')
  if (result.state === 'success') {
    lines.push('', 'The weighted approval policy is satisfied. This comment is updated on each evaluation and removed when the review coverage is complete or unavailable.')
  } else {
    lines.push('', 'This comment is updated on each evaluation and removed when the weighted policy holds and the review coverage is complete or unavailable.')
  }
  return `${lines.join('\n')}\n`
}

function approvalReviewBody(result) {
  const lines = [
    STATUS_MARKER,
    `Weighted approval satisfied: ${formatPoints(result.points)}/${result.requiredPoints} points.`,
    '',
    ...scoreBreakdown(result),
  ]
  for (const [name, approval] of teamResults(result)) {
    if (approval) lines.push('', teamSummary(name, approval))
  }
  return `${lines.join('\n')}\n`
}

function teamResults(result) {
  return [['Tech', result.techApproval], ['Product', result.productApproval]]
}

function teamSummary(name, approval) {
  if (approval.waivedBy) return `${name} approval waived by \`${approval.waivedBy}\`.`
  if (approval.approvers.length) {
    const approvers = approval.approvers.map(({ login, delegatedTo }) => {
      if (delegatedTo) return `@${login} via @${delegatedTo}`
      return `@${login}`
    })
    return `${name} approval: ${approvers.join(', ')}.`
  }
  if (approval.requestedBy) {
    const onBehalf = approval.requestedFor ? ` on behalf of @${approval.requestedFor}` : ''
    return `@${approval.requestedBy} requested approval${onBehalf} from a member of the \`${approval.team}\` team or their delegate.`
  }
  return `${name} approval: not required.`
}

function sanitizeDisplayPath(file) {
  // Strip backticks, mention triggers, and ASCII control characters so PR-controlled file paths
  // cannot break Markdown code spans or mention accounts in the bot status comment.
  let out = ''
  for (const ch of file) {
    const code = ch.charCodeAt(0)
    if (ch === '`' || ch === '@' || code < 0x20 || code === 0x7f) continue
    out += ch
  }
  return out
}

function scoreBreakdown(result) {
  const lines = ['Counted approvals:', ...countedApprovalLines(result)]
  if (result.pull.shared) lines.push('', `Operator: @${result.pull.author}`)
  if (result.authorCredit) lines.push('', `Author credit: ${pointLabel(result.authorCredit.points)}.`)
  return lines
}

function delegationLabel(delegatedTo, pointsOnly) {
  if (pointsOnly) return `points only because @${delegatedTo} delegated their review`
  return `delegated to @${delegatedTo}`
}

function countedApprovalLines(result) {
  if (result.approvals.length === 0) return ['- (none)']
  return result.approvals.map(({ login, points, delegatedTo, pointsOnly, ownership }) => {
    const details = [
      delegatedTo ? delegationLabel(delegatedTo, pointsOnly) : undefined,
      ownership && ownership.totalLines > 0 ? `${ownership.ownedLines}/${ownership.totalLines} changed production lines` : undefined,
    ].filter(detail => detail !== undefined)
    return `- @${login}: ${pointLabel(points)}${details.length > 0 ? ` (${details.join('; ')})` : ''}`
  })
}

function pointLabel(points) {
  const formatted = displayedPoints(points)
  return `${formatted} ${formatted === 1 ? 'point' : 'points'}`
}

function remainingPoints(points, required) {
  return Number((Math.ceil((required - points) * 1000) / 1000).toFixed(3))
}

// The workflow job filter is a separate layer; the entrypoint refuses to publish for any pull
// request the configured scope does not select even if that filter stops applying.
function requireReviewScope(scope, pullNumber) {
  if (scope === undefined || scope === '') {
    throw new Error('DSH_APPROVAL_REVIEW_SCOPE is not set; refusing to publish a machine review')
  }
  if (scope === 'all') return
  const number = Number(scope)
  if (!CANONICAL_PULL_NUMBER.test(scope) || !Number.isSafeInteger(number)) {
    throw new Error(`DSH_APPROVAL_REVIEW_SCOPE must be 'all' or a canonical pull-request number, not ${JSON.stringify(scope)}`)
  }
  if (number !== pullNumber) {
    throw new Error(`DSH_APPROVAL_REVIEW_SCOPE selects pull request #${number}, not #${pullNumber}`)
  }
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH
  if (!eventPath) throw new Error('GITHUB_EVENT_PATH is not set')
  let event = JSON.parse(readFileSync(eventPath, 'utf8'))
  const policySource = readFileSync(new URL('approval-policy.json', import.meta.url), 'utf8')
  const apiUrl = process.env.GITHUB_API_URL
  // READ_TOKEN is a dedicated read-only App installation token. The native publisher never reads
  // GITHUB_TOKEN or falls back to it. Comment mutations use the approval App's installation token,
  // and review writes use the machine-user PAT. The write credentials leave the environment before
  // evaluation, and shared ownership strips every credential from its child processes.
  const readToken = process.env.READ_TOKEN
  if (!readToken) {
    throw new Error('READ_TOKEN is not set; the native publisher requires a read-only App installation token with contents: read and pull-requests: read')
  }
  const readApi = createGitHubApi({ token: readToken, apiUrl })
  const teamReadToken = process.env.TEAM_READ_TOKEN
  const teamApi = teamReadToken ? createGitHubApi({ token: teamReadToken, apiUrl }) : undefined
  delete process.env.TEAM_READ_TOKEN
  const reviewToken = process.env.APPROVAL_TOKEN
  const commentToken = process.env.COMMENT_TOKEN
  const reviewApi = reviewToken ? createGitHubApi({ token: reviewToken, apiUrl }) : undefined
  // Both outputs come from the same pinned installation-token mint. Do not construct a client for a foreign App.
  const commentApi = commentToken && process.env.COMMENT_APP_SLUG === 'dsh-weighted-approval'
    ? createGitHubApi({ token: commentToken, apiUrl }) : undefined
  purgeWriteCredentials()
  event = await resolveApprovalEvent({ event, readApi })
  if (event === null) {
    process.stdout.write('Skipped an issue, closed pull request, or superseded pull-request head.\n')
    return
  }
  requireReviewScope(process.env.DSH_APPROVAL_REVIEW_SCOPE, pullRequestFromEvent(event).number)
  const reviewResult = process.env.REVIEW_RESULT_HEAD_SHA === pullRequestFromEvent(event).headSha
    ? parseReviewResult(process.env.REVIEW_RESULT_JSON)
    : null
  await runApprovalCheck({
    event,
    policySource,
    productApprovalTeamSource: process.env.DSH_PRODUCT_APPROVAL_TEAM,
    readApi,
    teamApi,
    commentApi,
    reviewApi,
    reviewResultAuthor: process.env.REVIEW_RESULT_AUTHOR,
    reviewResult,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`weighted approval failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
