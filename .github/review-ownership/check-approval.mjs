#!/usr/bin/env node

import { appendFileSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { productionOwnership, LOGIN, purgeWriteCredentials } from './blame-ownership.mjs'
import { authorCreditPoints, countMergedAuthorPulls } from './author-weight.mjs'
import { compileApprovalGlobs, approvalScope } from './product-approval.mjs'

const API_VERSION = '2026-03-10'
const MAX_PULL_REQUEST_RECORDS = 3_000
const PAGE_SIZE = 100
const SHARED_LOGIN = 'turtle2099'
const SHARED_USER_ID = 324_794_412
export const PUBLISHER_LOGIN = 'deepseek-ai-harness'
export const PUBLISHER_USER_ID = 359_032_549
/** Dedicated comment App account, excluded from scoring and delegation. */
export const APPROVAL_BOT_USER_ID = 345_756_341
/** Login used to reject delegation to the App when a command has no recipient ID. */
export const APPROVAL_BOT_LOGIN = 'dsh-weighted-approval[bot]'
const WRITABLE_PERMISSIONS = new Set(['admin', 'write'])
const REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'])
const TEAM_SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/u

class GitHubApiError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'GitHubApiError'
    this.status = status
  }
}

/**
 * Parse the approval score policy and team approval path globs.
 * @param {string} source Approval policy JSON.
 * @returns {{requiredPoints: number, defaultPoints: number, reviewerPoints: Map<string, number>, productApprovalPaths: string[], techApprovalPaths: string[], techApprovalTeam: string}} Validated policy.
 */
export function parseApprovalPolicy(source) {
  const value = JSON.parse(source)
  if (!isRecord(value)) throw new Error('approval policy must be an object')
  const fields = Object.keys(value).sort()
  if (fields.join(',') !== 'defaultPoints,productApprovalPaths,requiredPoints,reviewerPoints,techApprovalPaths,techApprovalTeam') {
    throw new Error('approval policy must contain only defaultPoints, productApprovalPaths, requiredPoints, reviewerPoints, techApprovalPaths, and techApprovalTeam')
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
  compileApprovalGlobs(value.productApprovalPaths)
  compileApprovalGlobs(value.techApprovalPaths, 'techApprovalPaths')
  const techApprovalTeam = parseApprovalTeam(value.techApprovalTeam, 'techApprovalTeam')
  if (!techApprovalTeam) throw new Error('techApprovalTeam must name a GitHub team')
  return {
    requiredPoints, defaultPoints, reviewerPoints, techApprovalTeam,
    productApprovalPaths: value.productApprovalPaths, techApprovalPaths: value.techApprovalPaths,
  }
}

/**
 * Parse the GitHub team slug for one approval requirement.
 * @param {string | undefined} source Raw team slug.
 * @param {string} [variable] Setting to identify in configuration errors. Defaults to DSH_PRODUCT_APPROVAL_TEAM.
 * @returns {string | null} Validated GitHub team slug, or null when unset/blank.
 */
export function parseApprovalTeam(source, variable = 'DSH_PRODUCT_APPROVAL_TEAM') {
  if (source === undefined) return null
  if (typeof source !== 'string') throw new Error(`${variable} must be a string`)
  const trimmed = source.trim()
  if (trimmed === '') return null
  if (!TEAM_SLUG.test(trimmed)) {
    throw new Error(`${variable} must be a valid GitHub team slug, not ${JSON.stringify(source)}`)
  }
  return trimmed
}

/**
 * Fetch eligible approvers from a GitHub organization team.
 * @param {((path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>) | undefined} teamApi Organization-members read API caller.
 * @param {string} repository Owner/name repository identifier.
 * @param {string} teamSlug Validated organization team slug.
 * @returns {Promise<Map<string, string>>} Lowercase-keyed eligible team member logins.
 */
export async function listTeamApprovers(teamApi, repository, teamSlug) {
  const [owner] = repository.split('/')
  if (typeof teamApi !== 'function') {
    throw new Error(`TEAM_READ_TOKEN is not set; reading @${owner}/${teamSlug} members requires Organization Members (read) on the approval App`)
  }
  const members = await listRecords(
    teamApi,
    `/orgs/${encodeURIComponent(owner)}/teams/${encodeURIComponent(teamSlug)}/members`,
    `team @${owner}/${teamSlug} members`,
  )
  const membersByLogin = new Map()
  for (const member of members) {
    if (!isRecord(member)) throw new Error(`team @${owner}/${teamSlug} member is not an object`)
    accountId(member, 'team member')
    const login = validateLogin(member.login, 'team member')
    const key = login.toLowerCase()
    if (key === PUBLISHER_LOGIN || key === APPROVAL_BOT_LOGIN) continue
    membersByLogin.set(key, login)
  }
  if (membersByLogin.size === 0) {
    throw new Error(`team @${owner}/${teamSlug} has no eligible members`)
  }
  return membersByLogin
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
      // An edit can name a new recipient. It cannot authorize that account's earlier requests.
      const grantedAt = node.lastEditedAt === null ? command.createdAt : timestamp(node.lastEditedAt, 'delegation edit')
      commands.push({ ...command, grantedAt })
    }
  }
  return commands
}

// Reviews must first pass effectiveReviewDecisions; commands retain creation order after edits.
function effectiveDelegations(commands, reviews, writers) {
  const delegations = new Map()
  for (const { login, delegate, comment, createdAt, grantedAt } of commands) {
    const key = login.toLowerCase()
    if (!writers.has(key) || !writers.has(delegate.toLowerCase())) continue
    if (key === delegate.toLowerCase()) delegations.delete(key)
    else delegations.set(key, { delegate: delegate.toLowerCase(), commentId: comment.id, createdAt, grantedAt })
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

const eligibleAuthor = record => !isPublisherAuthored(record) && record?.user?.id !== APPROVAL_BOT_USER_ID

async function readCommands(pull, readApi) {
  const comments = await listRecords(readApi, `/repos/${pull.repository}/issues/${pull.number}/comments`, 'pull-request comments')
  return delegationCommands(readApi, comments.filter(eligibleAuthor))
}

async function resolveReviewState(pull, readApi, reviews, commands) {
  const reviewerReviews = reviews.filter(eligibleAuthor)
  const decisions = effectiveReviewDecisions(reviewerReviews)
  const author = pull.author.toLowerCase()
  const authorApproved = decisions.some(({ login, state }) => state === 'APPROVED' && login.toLowerCase() === author)
  const participants = new Map(decisions.map(({ login }) => [login.toLowerCase(), login]))
  for (const { login, delegate } of commands) {
    participants.set(login.toLowerCase(), participants.get(login.toLowerCase()) ?? login)
    participants.set(delegate.toLowerCase(), participants.get(delegate.toLowerCase()) ?? delegate)
  }
  for (const login of pull.authors) participants.delete(login)
  participants.delete(PUBLISHER_LOGIN)
  participants.delete(APPROVAL_BOT_LOGIN)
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
  const teamReview = { approvals: [], delegations: [] }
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
    // Requesting the other team does not require approval. An outgoing delegation
    // supersedes the recipient's team role before GitHub dismisses their review.
    const forwarded = delegatedTo && delegations.has(delegatedTo)
    if (delegatedTo && !forwarded) teamReview.delegations.push({ member: key, delegate: delegatedTo, grantedAt: delegation.grantedAt })
    if (!approved.has(delegatedTo ?? key)) continue
    const approval = { login: participants.get(key) }
    if (delegatedTo) approval.delegatedTo = participants.get(delegatedTo)
    if (forwarded) approval.pointsOnly = true
    else teamReview.approvals.push({ ...approval })
    approvals.push(approval)
  }
  teamReview.approvals.sort((left, right) => left.login.localeCompare(right.login, 'en'))
  return { approvals, teamReview, delegations: activeDelegations, blockers, ignoredReviewers, authorApproved }
}

const PRODUCT_KEYWORD = '[no-product-changes]'
const TECH_KEYWORD = '[no-tech-changes]'

/**
 * Normalize both spellings to the plural form in a stable order, ignoring case and repetition.
 * @param {unknown} title Current or historical GitHub pull request title.
 * @returns {string[]} Team exemptions declared in the title.
 */
export function approvalKeywords(title) {
  if (typeof title !== 'string') throw new Error('pull request has no valid title')
  const normalized = title.toLowerCase()
    .replaceAll('[no-product-change]', PRODUCT_KEYWORD)
    .replaceAll('[no-tech-change]', TECH_KEYWORD)
  return [PRODUCT_KEYWORD, TECH_KEYWORD].filter(keyword => normalized.includes(keyword))
}

// Match the branches protected by GitHub's Tech and machine review rulesets.
function techReviewBranch(event) {
  const base = event.pull_request.base?.ref
  const defaultBranch = event.repository.default_branch
  if (typeof base !== 'string' || !base || typeof defaultBranch !== 'string' || !defaultBranch) {
    throw new Error('Tech approval requires the pull request base and repository default branch')
  }
  return base === defaultBranch || (/^release\/[^/]+$/u.test(base)
    && !base.endsWith('-to-master') && !base.startsWith('release/session-log-'))
}

// GitHub can clear a pending request after a comment-only review. A keyword in
// the original title has no rename event, so its request history starts at PR creation.
function requestsAfterKeyword(events, keyword, authors) {
  if (!keyword || !events) return []
  const start = events.findLastIndex(entry => {
    if (entry.event !== 'renamed') return false
    if (!approvalKeywords(entry.rename?.to).includes(keyword)) {
      throw new Error(`pull request title history disagrees with the current ${keyword} exemption`)
    }
    return !approvalKeywords(entry.rename?.from).includes(keyword)
  })
  return events.slice(start + 1).filter(entry => entry.event === 'review_requested'
    && entry.actor?.login && !authors.has(entry.actor.login.toLowerCase()))
}

/**
 * Each approver names the team member and, for delegated reviews, the account that approved for them.
 * requestedBy identifies the requester and requestedFor identifies the member they represented.
 * @typedef {{team: string, required: boolean | null, satisfied: boolean, approvers: Array<{login: string, delegatedTo?: string}>, files: string[], waivedBy?: string, requestedBy?: string, requestedFor?: string}} TeamApproval
 */

function crossTeamRequest(team, members, requests, otherMembers, delegations) {
  if (!requests.length) return
  const delegates = new Map()
  for (const grant of delegations) {
    if (!otherMembers.has(grant.member)) continue
    const earlier = delegates.get(grant.delegate)
    if (!earlier || grant.grantedAt < earlier.grantedAt) delegates.set(grant.delegate, grant)
  }
  for (const entry of requests) {
    if (entry.requested_team?.slug?.toLowerCase() !== team.toLowerCase()
      && !members.has(entry.requested_reviewer?.login?.toLowerCase())) continue
    const actor = entry.actor.login.toLowerCase()
    if (otherMembers.has(actor)) return { requestedBy: otherMembers.get(actor) }
    const grant = delegates.get(actor)
    if (grant && timestamp(entry.created_at, 'review request') >= grant.grantedAt) {
      return { requestedBy: entry.actor.login, requestedFor: otherMembers.get(grant.member) }
    }
  }
}

function teamDecision(team, members, teamReview, waiver, requests, otherMembers) {
  if (!team) return null
  const request = crossTeamRequest(team, members, requests, otherMembers, teamReview.delegations)
  if (waiver && !request) {
    return { team, required: false, satisfied: true, approvers: [], files: [], waivedBy: waiver }
  }
  const approvers = teamReview.approvals.filter(({ login }) => members.has(login.toLowerCase()))
  if (request) {
    return { team, required: true, satisfied: approvers.length > 0, approvers, files: [], ...request }
  }
  if (approvers.length > 0) return { team, required: null, satisfied: true, approvers, files: [] }
  // Only an unwaived team without an approval needs the diff.
  return undefined
}

function decisionFromFiles(team, files, subject) {
  if (!Array.isArray(files) || files.some(file => typeof file !== 'string' || file.length === 0)) {
    throw new Error(`${subject} approval scope must return a files array of non-empty paths`)
  }
  const matches = [...new Set(files)].sort((left, right) => left.localeCompare(right, 'en'))
  return { team, required: matches.length > 0, satisfied: matches.length === 0, approvers: [], files: matches }
}

async function evaluateTeams({ event, pull, policy, productTeam, teamReview, readApi, teamApi, getApprovalScope }) {
  const keywords = approvalKeywords(event.pull_request.title)
  const techTeam = techReviewBranch(event) ? policy.techApprovalTeam : null
  const productWaiver = keywords.find(keyword => keyword === PRODUCT_KEYWORD)
  const techWaiver = keywords.find(keyword => keyword === TECH_KEYWORD)
  let events
  if (keywords.length && productTeam && techTeam) {
    events = await listRecords(readApi, `/repos/${pull.repository}/issues/${pull.number}/events`, 'pull-request events')
  }
  const productRequests = requestsAfterKeyword(events, productWaiver, pull.authors)
  const techRequests = requestsAfterKeyword(events, techWaiver, pull.authors)
  const checkRequests = productRequests.length || techRequests.length
  const productMembers = productTeam && (!productWaiver || checkRequests)
    ? await listTeamApprovers(teamApi, pull.repository, productTeam) : null
  const techMembers = techTeam && (!techWaiver || checkRequests)
    ? await listTeamApprovers(teamApi, pull.repository, techTeam) : null
  let productApproval = teamDecision(productTeam, productMembers, teamReview, productWaiver, productRequests, techMembers)
  let techApproval = teamDecision(techTeam, techMembers, teamReview, techWaiver, techRequests, productMembers)
  if (productApproval === undefined || techApproval === undefined) {
    const scope = await getApprovalScope(pull, readApi, {
      productPatterns: productApproval === undefined ? policy.productApprovalPaths : undefined,
      techPatterns: techApproval === undefined ? policy.techApprovalPaths : undefined,
    })
    if (productApproval === undefined) productApproval = decisionFromFiles(productTeam, scope?.productFiles, 'product')
    if (techApproval === undefined) techApproval = decisionFromFiles(techTeam, scope?.techFiles, 'tech')
  }
  return { productApproval, techApproval }
}

/**
 * Evaluate approval points and team requirements from a refreshed PR. A ready shared PR requires
 * a verified Operator and that Operator's effective approval, which earns no points. The Operator
 * earns author credit and neither account can act as a reviewer.
 * @param {{event: unknown, policySource: string, productApprovalTeamSource?: string, readApi: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, teamApi?: (path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>, getOwnership?: typeof productionOwnership, getMergedCount?: typeof countMergedAuthorPulls, getApprovalScope?: typeof approvalScope}} options Current PR event, policy and data sources. readApi uses the read-only installation token for every repository read. teamApi requires Organization Members (read) to list approvers.
 * @returns {Promise<{pull: {repository: string, number: number, headSha: string, author: string, shared: boolean}, state: 'pending' | 'success', points: number, authorCredit: {mergedCount: number, points: number} | null, requiredPoints: number, approvals: Array<{login: string, points: number, delegatedTo?: string, pointsOnly?: true, ownership?: {ownedLines: number, totalLines: number}}>, delegations: Array<{login: string, delegatedTo: string, commentId: number, reviewIds: number[], approved: boolean}>, blockers: string[], ignoredReviewers: string[], productApproval: TeamApproval | null, techApproval: TeamApproval | null, operatorApproved: boolean | null}>} Approval decision with the effective author and whether the shared account opened the PR. Each approval login owns the points and delegatedTo supplies its decision. pointsOnly marks a recipient’s earlier review while their own delegation is active. Delegations include superseded review IDs. Null author credit means credit was not evaluated. A null team result means the team is disabled or out of scope. operatorApproved is null on drafts and on PRs that the shared account did not open.
 */
export async function evaluateApproval({
  event,
  policySource,
  productApprovalTeamSource,
  readApi,
  teamApi,
  getOwnership = productionOwnership,
  getMergedCount = countMergedAuthorPulls,
  getApprovalScope = approvalScope,
}) {
  const pull = await resolveApprovalPull(event, readApi)
  const policy = parseApprovalPolicy(policySource)
  const productTeam = parseApprovalTeam(productApprovalTeamSource)
  if (pull.draft) {
    return approvalResult(pull, policy.requiredPoints, [], [], [], 'pending')
  }

  const reviews = await listPullRequestReviews(readApi, pull.repository, pull.number)
  const commands = await readCommands(pull, readApi)
  const {
    approvals,
    teamReview,
    delegations: activeDelegations,
    blockers,
    ignoredReviewers,
    authorApproved,
  } = await resolveReviewState(pull, readApi, reviews, commands)
  const operatorApproved = pull.shared ? authorApproved : null
  for (const approval of approvals) approval.points = policy.reviewerPoints.get(approval.login.toLowerCase()) ?? policy.defaultPoints
  let authorCredit = null
  const reviewerPoints = approvals.reduce((sum, approval) => sum + approval.points, 0)
  if (blockers.length === 0 && reviewerPoints < policy.requiredPoints) {
    const mergedCount = await getMergedCount(pull, readApi)
    authorCredit = { mergedCount, points: authorCreditPoints(mergedCount) }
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
  const { productApproval, techApproval } = await evaluateTeams({
    event, pull, policy, productTeam, teamReview, readApi, teamApi, getApprovalScope,
  })
  // Tolerate floating-point addition error without rounding approval scores.
  const teamsSatisfied = [productApproval, techApproval].every(approval => approval === null || approval.satisfied)
  const state = blockers.length === 0 && points + 1e-12 >= policy.requiredPoints && teamsSatisfied && operatorApproved !== false
    ? 'success' : 'pending'
  return approvalResult(
    pull,
    policy.requiredPoints,
    approvals,
    blockers,
    ignoredReviewers,
    state,
    authorCredit,
    activeDelegations,
    productApproval,
    techApproval,
    operatorApproved,
  )
}

async function readActiveDelegations(event, pull, readApi) {
  if (pull.draft) return []
  const commands = await readCommands(pull, readApi)
  if (!commands.length) return []
  const reviews = await listPullRequestReviews(readApi, pull.repository, pull.number)
  const { delegations } = await resolveReviewState(pull, readApi, reviews, commands)
  if (delegations.length && pull.shared) {
    const current = await approvalEventFromPullRequest({ event, api: readApi })
    if (!current || current.pull_request.draft || current.pull_request.body !== event.pull_request.body) {
      throw new Error('The shared PR changed during delegation reconciliation')
    }
  }
  return delegations
}

/**
 * Dismiss superseded decisions and request outstanding delegated reviews. Neither the opener
 * nor the verified Operator can delegate or receive points. The first confirmed
 * dismissal sets the workflow output even if a later dismissal or refresh fails.
 * @param {{event: unknown, readApi: ReturnType<typeof createGitHubApi>, writeApi: ReturnType<typeof createGitHubApi>, write?: (line: string) => void}} options Refreshed PR event, repository read client and delegation write client.
 * @returns {Promise<void>} Completion of delegation reconciliation.
 */
export async function reconcileDelegations({ event, readApi, writeApi, write = line => process.stdout.write(`${line}\n`) }) {
  const pull = await resolveApprovalPull(event, readApi)
  let delegations = await readActiveDelegations(event, pull, readApi)
  let dismissedDelegation = false
  for (const delegation of delegations) {
    for (const reviewId of delegation.reviewIds) {
      const dismissed = await writeApi(`/repos/${pull.repository}/pulls/${pull.number}/reviews/${reviewId}/dismissals`, {
        method: 'PUT',
        body: { message: `@${delegation.login} delegated approval to @${delegation.delegatedTo} via /delegate.`, event: 'DISMISS' },
      })
      if (!isRecord(dismissed) || dismissed.id !== reviewId || dismissed.state !== 'DISMISSED') {
        throw new Error('delegated review dismissal was not confirmed')
      }
      if (!dismissedDelegation) {
        dismissedDelegation = true
        if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'dismissed=true\n')
      }
      write(`Dismissed @${delegation.login}'s review ${reviewId} for delegation to @${delegation.delegatedTo}.`)
    }
  }
  if (dismissedDelegation) delegations = await readActiveDelegations(event, pull, readApi)
  try {
    await requestDelegatedReviews(pull, delegations, readApi, writeApi, write)
  } catch (error) {
    write(`Review request failed; the next reconciliation will retry: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`)
  }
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
 * Refresh a pull-request event before publication or delegation reconciliation; closed PRs and stale heads are skipped.
 * @param {{event: unknown, api: (path: string) => Promise<unknown>}} options Pull-request event and API caller.
 * @returns {Promise<Record<string, unknown> | null>} Live event, or null for a closed PR or superseded head.
 */
export async function approvalEventFromPullRequest({ event, api }) {
  const expected = pullRequestFromEvent(event)
  const resolved = await approvalEventFromComment({ event: { ...event, issue: { number: expected.number, pull_request: {} } }, api })
  if (resolved === null || resolved.pull_request.head.sha !== expected.headSha) return null
  return { ...event, pull_request: resolved.pull_request }
}

async function requestDelegatedReviews(pull, delegations, readApi, writeApi, write) {
  const recipients = new Map(delegations.filter(({ approved }) => !approved)
    .map(({ delegatedTo }) => [delegatedTo.toLowerCase(), delegatedTo]))
  if (!recipients.size) return
  const path = `/repos/${pull.repository}/pulls/${pull.number}/requested_reviewers`
  const requested = await readApi(path)
  if (!isRecord(requested) || !Array.isArray(requested.users)) throw new Error('requested reviewers response has no users array')
  for (const user of requested.users) recipients.delete(validateLogin(user?.login, 'requested reviewer').toLowerCase())
  if (!recipients.size) return
  await writeApi(path, { method: 'POST', body: { reviewers: [...recipients.values()] } })
  write(`Requested delegated reviews from ${[...recipients.values()].map(login => `@${login}`).join(', ')}.`)
}

function approvalResult(pull, requiredPoints, approvals, blockers, ignoredReviewers, state, authorCredit = null, delegations = [], productApproval = null, techApproval = null, operatorApproved = null) {
  return {
    pull: { repository: pull.repository, number: pull.number, headSha: pull.headSha, author: pull.author, shared: pull.shared },
    state,
    points: approvals.reduce((total, approval) => total + approval.points, authorCredit?.points ?? 0),
    authorCredit,
    requiredPoints,
    approvals,
    delegations,
    blockers,
    ignoredReviewers,
    productApproval,
    techApproval,
    operatorApproved,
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

// The first code fence or HTML block ends the header. Later examples cannot declare an Operator.
function operatorLogin(body) {
  const lines = typeof body === 'string' ? body.split(/\r\n?|\n/u) : []
  let leading = true
  let declaration
  let inComment = false
  for (const line of lines) {
    if (!line.trim()) continue
    // The repository template starts with a standalone HTML comment.
    if (inComment || (leading && /^ {0,3}<!--/u.test(line))) {
      const end = line.indexOf('-->')
      inComment = end === -1
      if (!inComment && line.slice(end + 3).trim()) break
      continue
    }
    leading = false
    if (/<!--|^\s*(?:```|~~~|<)/u.test(line)) break
    if (!/^\s*operator\s*[:：]/iu.test(line)) continue
    if (declaration) throw new Error('Duplicate Operator declarations. Keep only one plain Operator line in the PR header.')
    declaration = line
  }
  if (!declaration) {
    if (typeof body === 'string' && /operator\s*[:：]/iu.test(body)) {
      throw new Error('Move the Operator line to the plain PR header, before code fences and HTML blocks.')
    }
    throw new Error('Missing Operator. A turtle2099 PR requires exactly one line with Operator: @login or Operator： @login.')
  }
  const match = /^ {0,3}operator[ \t]*[:：][ \t]*@([a-z0-9-]+)[ \t]*$/iu.exec(declaration)
  if (!match || !LOGIN.test(match[1])) throw new Error('Invalid Operator format. Use Operator: @login or Operator： @login on its own line.')
  const login = match[1].toLowerCase()
  if (login === SHARED_LOGIN || login === PUBLISHER_LOGIN) {
    throw new Error('The Operator must be a different account from the shared bot and the approval publisher')
  }
  return login
}

function verifyOperatorDescription(current, body, openerId, login) {
  if (typeof current?.body !== 'string' || current.lastEditedAt === undefined || current.editor === undefined) {
    throw new Error('GitHub did not return the PR description and edit metadata. Retry Operator verification.')
  }
  if (current.body !== body) throw new Error('The PR description changed during Operator verification. Retry with the current description.')
  if (current.lastEditedAt === null) return
  if (typeof current.lastEditedAt !== 'string' || !current.lastEditedAt || !current.editor?.id) {
    throw new Error('GitHub did not identify the latest PR edit. Ask turtle2099 to confirm the Operator by saving the description.')
  }
  if (current.editor.id === openerId) return
  // Revisions are newest first. An unidentified editor could be a more recent bot edit.
  const edits = current.userContentEdits?.nodes
  const unavailable = 'GitHub did not return the PR edit history needed to verify the Operator. Ask turtle2099 to save the description.'
  if (!Array.isArray(edits)) throw new Error(unavailable)
  for (const edit of edits) {
    if (!edit?.editor?.id) throw new Error(unavailable)
    if (edit.editor.id !== openerId) continue
    if (typeof edit.diff !== 'string') throw new Error(unavailable)
    let confirmed
    try {
      confirmed = operatorLogin(edit.diff)
    } catch (error) {
      throw new Error('The latest turtle2099 revision has no valid Operator. Ask the bot to save a valid declaration.', { cause: error })
    }
    if (confirmed !== login) throw new Error('The Operator differs from the latest turtle2099 revision. Ask the bot to confirm the change.')
    return
  }
  throw new Error('No turtle2099 revision in the last ten edits. Ask the bot to confirm the Operator by saving the description.')
}

/**
 * Resolve a ready shared PR's Operator from the verified description. Drafts keep the
 * opener so that a missing declaration cannot prevent retraction.
 * @param {unknown} event Refreshed pull-request event.
 * @param {ReturnType<typeof createGitHubApi>} readApi Read-only GitHub client.
 * @returns {Promise<ReturnType<typeof pullRequestFromEvent> & {authors: Set<string>}>} The effective author's login (author) and GitHub node ID (authorId), the shared account flag and the lowercase logins excluded from review (authors).
 */
export async function resolveApprovalPull(event, readApi) {
  const pull = pullRequestFromEvent(event)
  const opener = pull.author.toLowerCase()
  const authors = new Set([opener])
  if (pull.draft || !pull.shared) return { ...pull, authors }
  if (opener !== SHARED_LOGIN || event.pull_request.user.id !== SHARED_USER_ID) {
    throw new Error('The shared PR account no longer matches turtle2099')
  }
  const login = operatorLogin(event.pull_request.body)
  const [owner, name] = pull.repository.split('/')
  // Other writers can edit the description. Verify the current text and editor together with the account.
  const request = {
    method: 'POST',
    body: {
      query: `query($owner: String!, $name: String!, $number: Int!, $login: String!) {
        user(login: $login) { id login }
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            body lastEditedAt editor { ... on Node { id } }
            userContentEdits(first: 10) { nodes { diff editor { ... on Node { id } } } }
          }
        }
      }`,
      variables: { owner, name, number: pull.number, login },
    },
  }
  const lookupError = 'GitHub could not complete the Operator query. Check the login and PR read access, then retry.'
  let response
  try {
    response = await readApi('/graphql', request)
  } catch (error) {
    throw new Error(lookupError, { cause: error })
  }
  if (response?.errors?.length) throw new Error(lookupError)
  const user = response?.data?.user
  if (typeof user?.id !== 'string' || !user.id || user.id === pull.authorId
    || typeof user.login !== 'string' || !LOGIN.test(user.login) || user.login.toLowerCase() !== login) {
    throw new Error('GitHub could not verify the Operator account. Check the declared login and use a different account from turtle2099.')
  }
  verifyOperatorDescription(response.data.repository?.pullRequest, event.pull_request.body, pull.authorId, login)
  authors.add(login)
  return { ...pull, author: user.login, authorId: user.id, authors }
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
    shared: author.toLowerCase() === SHARED_LOGIN || pull.user.id === SHARED_USER_ID,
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

async function main() {
  if (process.argv.length !== 2) throw new Error('delegation reconciliation takes no arguments')
  const eventPath = process.env.GITHUB_EVENT_PATH
  if (!eventPath) throw new Error('GITHUB_EVENT_PATH is not set')
  const readToken = process.env.READ_TOKEN
  if (!readToken) throw new Error('READ_TOKEN is not set')
  const writeToken = process.env.DELEGATION_TOKEN
  if (!writeToken) throw new Error('DELEGATION_TOKEN is not set')
  const apiUrl = process.env.GITHUB_API_URL
  let event = JSON.parse(readFileSync(eventPath, 'utf8'))
  const readApi = createGitHubApi({ token: readToken, apiUrl })
  const writeApi = createGitHubApi({ token: writeToken, apiUrl })
  purgeWriteCredentials()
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
  await reconcileDelegations({ event, readApi, writeApi })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`delegation reconciliation failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

export { displayedPoints, formatPoints, isRecord, listRecords, positiveInteger, pullRequestFromEvent, writeList }
