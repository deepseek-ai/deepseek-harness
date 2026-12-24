import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { evaluateApproval } from './check-approval.mjs'

const policySource = readFileSync(new URL('approval-policy.json', import.meta.url), 'utf8')

// Variables both publishers must purge after reading them; the probe records the process's copy
// when the CLI exits.
const CREDENTIAL_PROBE_NAMES = ['READ_TOKEN', 'APPROVAL_TOKEN', 'COMMENT_TOKEN', 'DELEGATION_TOKEN', 'DECISION_TOKEN', 'LEGACY_WRITE_TOKEN']

/**
 * Write an import hook that records the credential variables its process inherits at exit.
 * @param {string} directory Temporary directory that receives the probe and its output file.
 * @returns {Promise<{nodeOptions: string, output: string}>} `NODE_OPTIONS` value and the output path.
 */
export async function credentialProbe(directory) {
  const module = join(directory, 'credential-probe.mjs')
  const output = join(directory, 'credential-probe.json')
  await writeFile(module, [
    "import { writeFileSync } from 'node:fs'",
    `const names = ${JSON.stringify(CREDENTIAL_PROBE_NAMES)}`,
    "process.on('exit', () => writeFileSync(process.env.DSH_CREDENTIAL_PROBE, JSON.stringify(Object.fromEntries(names.map(name => [name, process.env[name] ?? null])))))",
    '',
  ].join('\n'))
  return { nodeOptions: `--import ${pathToFileURL(module).href}`, output }
}

/**
 * Fail the fixture on any commit status or check-run request, including errors the CLI catches.
 * @param {Array<{method: string, path: string}>} requests Requests recorded by the CLI's HTTP fixture.
 * @returns {void}
 */
export function assertNoApprovalCheckRequests(requests) {
  const attempts = requests.filter(({ path }) => /\/(?:status(?:es)?|check-runs)(?:\/|$)/u.test(path))
  assert.deepEqual(attempts.map(({ method, path }) => `${method} ${path}`), [], 'unexpected commit status or check-run API requests')
}

export const HEAD_SHA = '1234567890abcdef1234567890abcdef12345678'
export const PUBLISHER = { id: 359_032_549, login: 'deepseek-ai-harness' }
/** Marker the pilot writes on its status comments and approving reviews. */
export const STATUS_MARKER = '<!-- weighted-approval -->'
/** Dedicated approval App bot account that authors the status comment with its installation token. */
export const APPROVAL_BOT = { id: 345_756_341, login: 'dsh-weighted-approval[bot]' }
/** Shared GitHub Actions bot account that must never own the status comment. */
export const ACTIONS_BOT = { id: 41_898_282, login: 'github-actions[bot]' }

/**
 * Build a status comment with the approval App bot identity.
 * @param {string} [body] Comment body; the default starts with the marker.
 * @param {number} [id] Comment ID.
 * @returns {object} Comment record.
 */
export const statusComment = (body = `${STATUS_MARKER}\nold status`, id = 90) => ({
  id, body, created_at: '2026-09-15T00:00:00Z', user: { ...APPROVAL_BOT },
})

/**
 * Build a parsed review coverage result.
 * @param {{complete?: boolean, markdown?: string}} [options] Result overrides.
 * @returns {{schemaVersion: 1, complete: boolean, markdown: string}} Review result.
 */
export const reviewResult = ({ complete = false, markdown = '### Review coverage\n\nReview needed: dev-a' } = {}) => ({
  schemaVersion: 1, complete, markdown,
})

const accountIds = new Map()

/**
 * Return the fixture account ID for a login.
 * @param {string} login GitHub login.
 * @returns {number} Pinned machine-user ID or a deterministic fixture ID.
 */
const accountId = login => {
  const key = login.toLowerCase()
  if (key === PUBLISHER.login) return PUBLISHER.id
  if (!accountIds.has(key)) accountIds.set(key, 1_000 + accountIds.size)
  return accountIds.get(key)
}

/**
 * Build a user record with the fixture account ID.
 * @param {string} login GitHub login.
 * @returns {{login: string, id: number}} User record.
 */
export const accountUser = login => ({ login, id: accountId(login) })

/**
 * Build a pull-request event for approval tests.
 * @param {{author?: string, draft?: boolean, title?: string, base?: string}} [options] Event overrides. The default base is outside the Tech ruleset.
 * @returns {object} Pull-request event.
 */
export const pullRequestEvent = ({ author = 'author', draft = false, title = 'Update the guide', base = 'stack-parent' } = {}) => ({
  repository: { full_name: 'deepseek-harness/deepseek-harness', default_branch: 'master' },
  pull_request: {
    number: 42,
    state: 'open',
    draft,
    title,
    base: { ref: base },
    user: { login: author, node_id: 'author-id' },
    head: { sha: HEAD_SHA },
  },
})

/**
 * Build a shared-account PR with its Operator declaration.
 * @param {object} [options] PR overrides including the raw description.
 * @returns {object} Pull-request event.
 */
export function operatorEvent({ body = 'Operator： @Turtle1999', ...options } = {}) {
  const event = pullRequestEvent(options)
  event.pull_request.user = { login: 'Turtle2099', id: 324_794_412, node_id: 'shared-id' }
  event.pull_request.body = body
  return event
}

/**
 * Build the account and PR returned by the Operator query.
 * @param {string} body Current description.
 * @param {string | null} [editorId] Node ID of the last editor, or null for an unedited PR.
 * @returns {object} GraphQL response.
 */
export function operatorResponse(body, editorId = null) {
  const editor = editorId === null ? null : { id: editorId }
  const lastEditedAt = editorId === null ? null : '2026-12-01T00:00:00Z'
  return { data: {
    user: { login: 'Turtle1999', id: 'operator-id' },
    repository: { pullRequest: { body, editor, lastEditedAt } },
  } }
}

/**
 * Build a conversation comment with stable identity fields.
 * @param {string} login Comment author login.
 * @param {string} body Comment body.
 * @param {string} [created_at] Creation timestamp.
 * @param {number} [id] Comment ID.
 * @returns {object} Comment record.
 */
export const comment = (login, body, created_at = '2026-09-15T00:00:00Z', id = 1) => ({
  user: { ...accountUser(login), node_id: `account:${login.toLowerCase()}` },
  body, created_at, id, node_id: `comment:${login}:${id}:${body}:${created_at}`,
})

/**
 * Build an API double for delegation scoring and pilot publication tests.
 * @param {{comments?: object[], reviews?: object[], permissions?: Record<string, string>}} [options] Fixture records.
 * @returns {(path: string, options?: {method?: string, body?: unknown}) => Promise<unknown>} API caller.
 */
export function delegationApi({ comments = [], reviews = [], permissions = {} } = {}) {
  return async (path, options = {}) => {
    if (path === '/user') return { ...PUBLISHER }
    if (path === '/graphql') return { data: { nodes: options.body.variables.ids.map(id => {
      const entry = comments.find(comment => comment.node_id === id)
      return { id, body: entry.body, createdAt: entry.created_at, author: { id: entry.user.node_id }, lastEditedAt: null, editor: null,
        ...entry.editorMetadata }
    }) } }
    if (path.includes('/comments?')) return comments
    if (path.includes('/reviews?')) return reviews
    const match = /\/collaborators\/([^/]+)\/permission$/u.exec(path)
    if (match) return { permission: permissions[decodeURIComponent(match[1]).toLowerCase()] ?? 'write' }
    if (path.endsWith('/issues/42/comments') && options.method === 'POST') return { id: 100 }
    if (path.includes('/issues/comments/')) return {}
    if (path.endsWith('/pulls/42')) return pullRequestEvent().pull_request
    if (path.endsWith('/pulls/42/reviews') && options.method === 'POST') {
      return { id: 200, state: 'APPROVED', commit_id: HEAD_SHA, user: accountUser(PUBLISHER.login) }
    }
    throw new Error(`unexpected API path ${path}`)
  }
}

/**
 * Evaluate approval through the shared scorer with delegation defaults.
 * @param {object} options Evaluation overrides.
 * @returns {Promise<object>} Approval result.
 */
export const evaluateDelegation = options => evaluateApproval({
  event: pullRequestEvent(), policySource,
  getMergedCount: async () => 0,
  getOwnership: async () => ({ totalLines: 0, reviewerLines: {} }),
  ...options,
  readApi: options.readApi ?? options.api,
})
