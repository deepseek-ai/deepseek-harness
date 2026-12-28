/** Worktree Sessions and the change request panel through the real optional bundle, a Git checkout, and a scripted GitHub CLI. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type {} from '@deepseek-ai/dsh-experimental-forge-session'
import { type SessionEvent } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { initialShortcutConfig, type DesktopShortcutInput, type ShortcutRevision } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import { abbreviateHomePath } from '@deepseek-ai/dsh-util-workspace-path'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import {
  captureStableAria, compareOrRefreshGolden, fixtureUserPrompts, launchWebScaffold, readPersistedEvents, watchConsole,
  webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import {
  connectFreshWorkspaceZh, dismissSessionPanel, hideSessionPanel, saveFailureShot, sessionPanelToggle, showSessionPanel,
  writeComposerDraft, ZH_BROWSER_LOCALE,
} from './support.ts'

declare global {
  interface Window {
    forgeKeyboard: { readonly revision: ShortcutRevision; deliver(input: DesktopShortcutInput): void }
  }
}

const BUNDLE = fileURLToPath(new URL('../../../packages/experimental/forge-bundle', import.meta.url))
/** A plugin that uses the forge extension API: a Host lens, line annotations, and every forge slot. */
const EXTENSION = fileURLToPath(new URL('./fixtures/plugins/fixture-forge-extension', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v4.jsonl', import.meta.url))
const EXPECTED = fileURLToPath(new URL('./expected/forge-panel', import.meta.url))
const MODE = webSnapshotMode()
const PULL = 'https://github.com/octo/demo/pull/7'
/** A draft change request that the double lets the panel mark ready and merge. */
const DRAFT = 'https://github.com/octo/demo/pull/9'
/** Message sent after the worktree is removed, which waits until the worktree is restored. */
const FOLLOW_UP = 'Summarize the failed check'
/** Reply to {@link FOLLOW_UP}, a model call appended after the borrowed scenario's single one. */
const FOLLOW_UP_REPLY = 'RESTORED'
const run = promisify(execFile)

/**
 * GitHub CLI double: signed in to github.com, with octo/demo allowing every
 * merge method and the viewer's usual one squash. GraphQL serves pull request
 * 7 with one failed and one passed check run, one unresolved thread, and a
 * required review, and pull request 9, an approved draft whose checks passed.
 * `gh pr ready 9` and the REST merge of pull request 9 change what later
 * queries report, through `state.json`, which can also move the head of pull
 * request 9. The compare API serves `compare.json`, keyed by `base...head`, and
 * otherwise, between a pull request's recorded base and its head, prints
 * `pr-N.diff`, or, when `pr-N.refused` exists, fails with that JSON error body
 * and the matching diagnostic as GitHub's HTTP 406 refusal. The raw contents API
 * serves `contents.json`, keyed by `path@commit`, and the commit listing of pull
 * request 7 serves `commits.json`, oldest first. The review thread read serves
 * `threads.json` as its one page of threads, with the viewer `lin`, who may write
 * to the repository and did not open either pull request, or no threads without it. `overview.json` replaces fields
 * of pull request 7, such as its checks and reviewers, and the viewer's
 * permission. Viewed marks start from `viewed.json`, keyed by path; reading
 * them fails while `viewed.unreadable` exists. Every GraphQL request arrives as
 * JSON on stdin. Mutations change what later reads report through `state.json`: replies,
 * which join the pending review whenever one exists, resolution, comment edits and
 * deletions, the pending review of `lin` with its new threads, which a
 * submission publishes, viewed marks, which fail while `viewed.refused` exists,
 * review requests, and branch updates. Each mutation is appended to
 * `mutations.jsonl`, each REST rerun to `reruns.jsonl`, every GraphQL request to `requests.jsonl`, and the arguments
 * of every invocation to `calls.jsonl`.
 */
const GH = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const args = process.argv.slice(2)
const here = dirname(fileURLToPath(import.meta.url))
appendFileSync(join(here, 'calls.jsonl'), JSON.stringify(args) + '\\n')
const statePath = join(here, 'state.json')
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { ready: false, mergedAt: null }
const save = () => { writeFileSync(statePath, JSON.stringify(state)) }
if (args[0] === 'pr' && args[1] === 'view' && args[2] === '7') {
  const fields = args[args.indexOf('--json') + 1]
  const url = 'https://github.com/octo/demo/pull/7'
  process.stdout.write(fields !== 'url' ? JSON.stringify({ number: 7, title: 'Add the pull request panel' })
    : args.includes('--jq') ? url + '\\n' : JSON.stringify({ url }))
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'ready' && args[2] === '9') {
  state.ready = true
  save()
  process.stderr.write('Pull request octo/demo#9 is marked as "ready for review"\\n')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'ready' && args[2] === '--undo' && args[3] === '9') {
  state.ready = false
  save()
  process.exit(0)
}
if (args[0] === 'pr' && (args[1] === 'close' || args[1] === 'reopen') && args[2] === '9') {
  state.closedAt = args[1] === 'close' ? new Date().toISOString() : null
  save()
  process.exit(0)
}
if (args[0] === 'api' && args[5] === 'repos/octo/demo/pulls/9/merge') {
  state.mergedAt = new Date().toISOString()
  save()
  process.stdout.write(JSON.stringify({ sha: 'c'.repeat(40), merged: true, message: 'Pull Request successfully merged' }))
  process.exit(0)
}
if (args[0] === 'api' && args[3] === 'repos/octo/demo/pulls/7') {
  process.stdout.write(JSON.stringify({ head: { sha: 'a'.repeat(40) }, state: 'open' }))
  process.exit(0)
}
if (args[0] === 'api' && args[4] === 'POST' && ['repos/octo/demo/pulls/7/comments', 'repos/octo/demo/pulls/7/reviews'].includes(args[5])) {
  const body = JSON.parse(readFileSync(0, 'utf8'))
  appendFileSync(join(here, 'reviews.jsonl'), JSON.stringify({ endpoint: args[5], body }) + '\\n')
  process.stdout.write(JSON.stringify({ html_url: 'https://github.com/octo/demo/pull/7#pullrequestreview-1' }))
  process.exit(0)
}
const BASE = 'e'.repeat(40)
const heads = () => ({ 7: 'a'.repeat(40), 9: state.head ?? 'b'.repeat(40) })
// Every branch of the fixture forks at the base commit itself.
if (args[0] === 'api' && args.includes('.merge_base_commit.sha')) {
  process.stdout.write(BASE + '\\n')
  process.exit(0)
}
if (args[0] === 'api' && args.includes('Accept: application/vnd.github.diff')) {
  const [, range] = args.at(-1).split('/compare/')
  const chosen = existsSync(join(here, 'compare.json')) ? JSON.parse(readFileSync(join(here, 'compare.json'), 'utf8'))[range] : undefined
  if (chosen !== undefined) {
    process.stdout.write(chosen)
    process.exit(0)
  }
  const [base, head] = range.split('...')
  const number = Object.entries(heads()).find(([, oid]) => oid === head)?.[0]
  if (base !== BASE || number === undefined) {
    process.stderr.write('gh: Not Found (HTTP 404)\\n')
    process.exit(1)
  }
  const refused = join(here, 'pr-' + number + '.refused')
  if (existsSync(refused)) {
    const message = readFileSync(refused, 'utf8')
    process.stdout.write(JSON.stringify({ message, errors: [{ resource: 'PullRequest', field: 'diff', code: 'too_large' }], status: '406' }))
    process.stderr.write('gh: ' + message + ' (HTTP 406)\\n')
    process.exit(1)
  }
  await new Promise(resolve => process.stdout.write(readFileSync(join(here, 'pr-' + number + '.diff'), 'utf8'), resolve))
  process.exit(0)
}
if (args[0] === 'api' && args[3] === '-H' && args[4] === 'Accept: application/vnd.github.raw+json') {
  const [resource, query] = args[5].split('?')
  const path = decodeURIComponent(resource.slice('repos/octo/demo/contents/'.length))
  const text = JSON.parse(readFileSync(join(here, 'contents.json'), 'utf8'))[path + '@' + query.slice('ref='.length)]
  if (text === undefined) {
    process.stderr.write('gh: Not Found (HTTP 404)\\n')
    process.exit(1)
  }
  process.stdout.write(text)
  process.exit(0)
}
if (args[0] === 'api' && args[3] === '--method' && args[4] === 'POST' && args[5] === 'repos/octo/demo/issues/7/comments') {
  const { body } = JSON.parse(readFileSync(0, 'utf8'))
  state.comments = [...state.comments ?? [], { body, at: new Date().toISOString() }]
  save()
  process.stdout.write(JSON.stringify({ id: 1000 + state.comments.length, html_url: 'https://github.com/octo/demo/pull/7#issuecomment-1' }))
  process.exit(0)
}
if (args[0] === 'api' && args[3] === '--method' && args[4] === 'POST' && args[5].startsWith('repos/octo/demo/actions/')) {
  appendFileSync(join(here, 'reruns.jsonl'), args[5] + '\\n')
  state.reruns = [...state.reruns ?? [], args[5]]
  save()
  process.exit(0)
}
if (args[0] === 'auth' && args[1] === 'status') {
  process.stdout.write('github.com\\n  Logged in to github.com account octo\\n')
  process.exit(0)
}
const review = () => ({ pending: null, published: [], replies: {}, resolved: {}, bodies: {}, deleted: [], ...state.review })
/** The signed-in reviewer, who did not open the pull requests. */
const VIEWER = 'lin'
/** One review comment node by \`login\`, which the viewer may change when it is the viewer's own. */
const commentNode = (id, body, login, pending) => ({ id, state: pending ? 'PENDING' : 'SUBMITTED', createdAt: '2026-10-09T01:00:00Z',
  url: pending ? null : 'https://github.com/octo/demo/pull/7#discussion_' + id, body,
  viewerCanUpdate: login === VIEWER, viewerCanDelete: login === VIEWER, author: { __typename: 'User', login, avatarUrl: null } })
const request = args[0] === 'api' && args[1] === 'graphql' ? JSON.parse(readFileSync(0, 'utf8')) : undefined
if (request !== undefined) appendFileSync(join(here, 'requests.jsonl'), JSON.stringify(request) + '\\n')
if (request?.query.startsWith('mutation')) {
  const { query, variables } = request
  const field = query.match(/\\{\\s*(\\w+)\\(input:/)[1]
  appendFileSync(join(here, 'mutations.jsonl'), JSON.stringify({ field, variables }) + '\\n')
  const current = review()
  const draft = thread => ({ id: 'new-' + (current.published.length + (current.pending?.threads.length ?? 0) + 1),
    path: thread.path, side: thread.side, line: thread.line, startLine: thread.startLine ?? null, body: thread.body })
  let payload
  if (field === 'markFileAsViewed' || field === 'unmarkFileAsViewed') {
    if (existsSync(join(here, 'viewed.refused'))) {
      process.stdout.write(JSON.stringify({ data: null, errors: [{ type: 'FORBIDDEN', message: readFileSync(join(here, 'viewed.refused'), 'utf8') }] }))
      process.exit(0)
    }
    state.viewed = { ...state.viewed, [variables.path]: field === 'unmarkFileAsViewed' ? 'UNVIEWED' : 'VIEWED' }
    payload = { clientMutationId: null }
  } else if (field === 'requestReviews') {
    // The reviewer lookup names each user \`user-<login>\`.
    state.requested = [...new Set([...state.requested ?? [], ...(variables.input.userIds ?? []).map(id => id.slice('user-'.length))])]
    payload = { clientMutationId: null }
  } else if (field === 'updatePullRequestBranch') {
    if (variables.input.expectedHeadOid !== 'a'.repeat(40)) {
      process.stdout.write(JSON.stringify({ data: null, errors: [{ type: 'UNPROCESSABLE', message: 'expected head sha did not match current head ref' }] }))
      process.exit(0)
    }
    state.updated = variables.input.updateMethod
    payload = { clientMutationId: null }
  } else if (field === 'enablePullRequestAutoMerge' || field === 'disablePullRequestAutoMerge') {
    // The automatic merge of pull request 7, which later status reads report.
    state.autoMerge = field === 'enablePullRequestAutoMerge' ? variables.input.mergeMethod : null
    payload = { clientMutationId: null }
  } else if (field === 'addPullRequestReview') {
    current.pending = { id: 'review-1', commit: variables.commit, threads: [] }
    for (const thread of variables.threads ?? []) current.pending.threads.push(draft(thread))
    payload = { pullRequestReview: { id: 'review-1' } }
  } else if (field === 'addPullRequestReviewThread') {
    current.pending.threads.push(draft(variables))
    payload = { thread: { id: current.pending.threads.at(-1).id } }
  } else if (field === 'addPullRequestReviewThreadReply') {
    const replies = current.replies[variables.thread] ??= []
    // As on GitHub, a reply joins the pending review whenever one exists.
    replies.push({ id: variables.thread + '-reply-' + replies.length, body: variables.body, pending: variables.review !== null || current.pending !== null })
    payload = { comment: { id: replies.at(-1).id } }
  } else if (field === 'resolveReviewThread' || field === 'unresolveReviewThread') {
    current.resolved[variables.thread] = field === 'resolveReviewThread'
    payload = { thread: { id: variables.thread } }
  } else if (field === 'updatePullRequestReviewComment') {
    current.bodies[variables.comment] = variables.body
    payload = { pullRequestReviewComment: { id: variables.comment } }
  } else if (field === 'deletePullRequestReviewComment') {
    current.deleted.push(variables.comment)
    payload = { clientMutationId: null }
  } else if (field === 'submitPullRequestReview' || field === 'deletePullRequestReview') {
    if (field === 'submitPullRequestReview') current.published.push(...current.pending.threads)
    for (const replies of Object.values(current.replies)) {
      for (const reply of replies) if (reply.pending && field === 'deletePullRequestReview') current.deleted.push(reply.id)
      for (const reply of replies) reply.pending = false
    }
    current.pending = null
    payload = { pullRequestReview: { id: variables.review } }
  }
  state.review = current
  save()
  process.stdout.write(JSON.stringify({ data: { [field]: payload } }))
  process.exit(0)
}
if (request !== undefined) {
  const { query, variables } = request
  const check = (name, conclusion, completedAt, databaseId = 101) => ({
    __typename: 'CheckRun', id: 'check-' + databaseId, name, status: 'COMPLETED', conclusion, databaseId,
    detailsUrl: 'https://github.com/octo/demo/actions/runs/1', startedAt: '2026-10-09T00:00:00Z', completedAt,
    checkSuite: { app: { id: 'github-actions' }, workflowRun: { databaseId: 1, event: 'pull_request', workflow: { id: 'ci', name: 'CI' } } },
  })
  const overview = existsSync(join(here, 'overview.json')) ? JSON.parse(readFileSync(join(here, 'overview.json'), 'utf8')) : {}
  const none = { totalCount: 0, nodes: [] }
  if (query.includes('bodyHTML')) {
    process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: {
      body: 'Adds the panel.', bodyHTML: '<p>Adds the panel.</p>', createdAt: '2026-10-08T00:00:00Z', labels: none,
    } } } }))
    process.exit(0)
  }
  if (query.includes('timelineItems(')) {
    const account = login => ({ __typename: 'User', login, avatarUrl: null })
    const commit = (oid, messageHeadline) => ({ __typename: 'PullRequestCommit',
      commit: { oid: oid.repeat(40), messageHeadline, committedDate: '2026-10-08T01:00:00Z', author: { user: account('octo') } } })
    const comment = (body, createdAt, login) => ({ __typename: 'IssueComment', createdAt, body, author: account(login),
      url: 'https://github.com/octo/demo/pull/7#issuecomment-1' })
    process.stdout.write(JSON.stringify({ data: { repository: { isArchived: false, viewerPermission: 'WRITE', pullRequest: {
      locked: false, merged: false, timelineItems: { pageInfo: { hasPreviousPage: false }, nodes: [
        commit('1', 'Add the panel'), commit('2', 'Fix the build'),
        { __typename: 'ReviewRequestedEvent', createdAt: '2026-10-08T02:00:00Z', actor: account('octo'), requestedReviewer: { login: 'mona' } },
        { __typename: 'PullRequestReview', createdAt: '2026-10-08T03:00:00Z', submittedAt: '2026-10-08T03:00:00Z', body: '', state: 'APPROVED',
          url: 'https://github.com/octo/demo/pull/7#pullrequestreview-1', author: account('mona'), comments: { totalCount: 0 } },
        comment('Looks **good** to me.', '2026-10-08T04:00:00Z', 'mona'),
        ...(state.comments ?? []).map(posted => comment(posted.body, posted.at, 'octocat')),
      ] },
    } } } }))
    process.exit(0)
  }
  if (query.includes('search(type: ISSUE')) {
    // The review page's lists and their count, which only a case that writes lists.json shows.
    if (!existsSync(join(here, 'lists.json'))) {
      process.stderr.write('no lists fixture\\n')
      process.exit(1)
    }
    const lists = JSON.parse(readFileSync(join(here, 'lists.json'), 'utf8'))
    if (query.includes('review: search(')) {
      process.stdout.write(JSON.stringify({ data: { review: { issueCount: lists['review-requested'].length },
        authored: { issueCount: lists.authored.length }, involved: { issueCount: lists.involved.length } } }))
      process.exit(0)
    }
    const q = variables.q
    const filter = q.includes('involves:@me') ? 'involved' : q.includes('review-requested:@me') ? 'review-requested' : 'authored'
    // A state other than open lists the numbers the fixture names under it; a pull request above 50 is by \`turtle\`,
    // a smaller number is created earlier, and a search for one author keeps that author's.
    const state = q.includes('is:merged') ? 'merged' : q.includes('is:closed') ? 'closed' : 'open'
    const by = number => number > 50 ? 'turtle' : 'octo'
    const wanted = / author:([\\w-]+)/.exec(q)?.[1]
    const numbers = (state === 'open' ? lists[filter] : lists[state]?.[filter] ?? []).filter(number => wanted === undefined || by(number) === wanted)
    if (q.includes('sort:created-')) numbers.sort((left, right) => q.includes('sort:created-asc') ? left - right : right - left)
    const row = number => ({ __typename: 'PullRequest', number, title: 'Pull request ' + number, url: 'https://github.com/octo/demo/pull/' + number, isDraft: false,
      updatedAt: new Date(Date.now() - 5 * 60000).toISOString(), createdAt: new Date(Date.UTC(2026, 0, number)).toISOString(),
      headRefOid: 'a'.repeat(40), reviewDecision: null,
      repository: { name: 'demo', owner: { login: 'octo' } }, author: { __typename: 'User', login: by(number), avatarUrl: null },
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] }, viewerLatestReview: null,
      viewerLatestReviewRequest: filter === 'review-requested' ? { requestedReviewer: { __typename: 'User' } } : null })
    process.stdout.write(JSON.stringify({ data: { viewer: { login: VIEWER }, search: { issueCount: numbers.length, nodes: numbers.map(row) } } }))
    process.exit(0)
  }
  const requested = (state.requested ?? []).map(login => ({ asCodeOwner: false, requestedReviewer: { __typename: 'User', login, avatarUrl: null } }))
  const requests = overview.reviewRequests ?? none
  const reviewing = { totalCount: requests.totalCount + requested.length, nodes: [...requests.nodes, ...requested] }
  // Merged wins over closed, as on GitHub, where a merged pull request is never reported as closed.
  const closed9 = (state.closedAt ?? null) === null ? 'OPEN' : 'CLOSED'
  const state9 = state.mergedAt === null ? closed9 : 'MERGED'
  const pulls = {
    7: {
      id: 'pull-7', number: 7, url: 'https://github.com/octo/demo/pull/7', title: 'Add the pull request panel', state: 'OPEN', isDraft: false,
      viewerCanUpdate: false, viewerCanClose: false, viewerCanReopen: false,
      updatedAt: '2026-10-09T00:00:00Z', closedAt: null, author: { login: 'octo' }, headRefName: 'feat', headRefOid: 'a'.repeat(40), baseRefOid: BASE,
      baseRefName: 'main', additions: 128, deletions: 14, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED',
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ isResolved: false }] },
      commits: { nodes: [{ commit: { statusCheckRollup: { id: 'rollup-7', state: overview.checksState ?? 'FAILURE', contexts: overview.checks ?? {
        pageInfo: { hasNextPage: true, endCursor: 'checks-100' },
        nodes: Array.from({ length: 100 }, (_, i) => check('lint', 'FAILURE', '2026-10-08T00:00:42Z', i + 1)),
      } } } }] },
      viewerCanUpdateBranch: (overview.viewerCanUpdateBranch ?? false) && state.updated === undefined, canBeRebased: overview.canBeRebased ?? false,
      viewerCanEnableAutoMerge: (overview.autoMergeAllowed ?? false) && (state.autoMerge ?? null) === null,
      viewerCanDisableAutoMerge: (state.autoMerge ?? null) !== null, isMergeQueueEnabled: false,
      autoMergeRequest: (state.autoMerge ?? null) === null ? null : { mergeMethod: state.autoMerge, enabledBy: { login: VIEWER } },
      reviewRequests: reviewing, latestReviews: overview.latestReviews ?? none, latestOpinionatedReviews: overview.latestOpinionatedReviews ?? none,
      closingIssuesReferences: overview.closingIssues ?? none,
      ...overview.mergeable === undefined ? {} : { mergeable: overview.mergeable },
      ...overview.reviewDecision === undefined ? {} : { reviewDecision: overview.reviewDecision },
    },
    9: {
      id: 'pull-9', number: 9, url: 'https://github.com/octo/demo/pull/9', title: 'Add the merge button', state: state9,
      isDraft: !state.ready, updatedAt: '2026-10-09T00:00:00Z', closedAt: state.mergedAt ?? state.closedAt ?? null, author: { login: 'octo' },
      viewerCanUpdate: true, viewerCanClose: true, viewerCanReopen: true,
      headRefName: 'feat/merge', headRefOid: heads()[9], baseRefName: 'main', baseRefOid: BASE, additions: 30, deletions: 2, mergeable: 'MERGEABLE',
      mergeStateStatus: state.ready ? 'CLEAN' : 'BLOCKED', reviewDecision: 'APPROVED',
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      commits: { nodes: [{ commit: { statusCheckRollup: { id: 'rollup-9', state: 'SUCCESS', contexts: {
        pageInfo: { hasNextPage: false, endCursor: null }, nodes: [check('lint', 'SUCCESS', '2026-10-09T00:00:42Z')],
      } } } }] },
      viewerCanUpdateBranch: false, canBeRebased: true, reviewRequests: none, latestReviews: none, latestOpinionatedReviews: none,
      viewerCanEnableAutoMerge: false, viewerCanDisableAutoMerge: false, isMergeQueueEnabled: false, autoMergeRequest: null,
      closingIssuesReferences: none,
    },
  }
  if (query.includes('commits(first: $first')) {
    const commits = existsSync(join(here, 'commits.json')) ? JSON.parse(readFileSync(join(here, 'commits.json'), 'utf8')) : []
    process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: { headRefOid: 'a'.repeat(40), commits: {
      totalCount: commits.length, pageInfo: { hasNextPage: false, endCursor: null },
      nodes: commits.map(commit => ({ commit: {
        oid: commit.sha, messageHeadline: commit.title, authoredDate: '2026-10-08T00:00:00Z',
        author: { name: 'Octo', user: { login: 'octo' } }, parents: { nodes: [{ oid: commit.parent }] },
      } })),
    } } } } }))
    process.exit(0)
  }
  const number = Number(variables.number)
  if (query.includes('files(first: $first')) {
    if (existsSync(join(here, 'viewed.unreadable'))) {
      process.stdout.write(JSON.stringify({ data: null, errors: [{ message: readFileSync(join(here, 'viewed.unreadable'), 'utf8') }] }))
      process.exit(0)
    }
    const paths = readFileSync(join(here, 'pr-' + number + '.diff'), 'utf8').split('\\n')
      .filter(line => line.startsWith('diff --git ')).map(line => line.split(' b/').at(-1))
    const marks = { ...existsSync(join(here, 'viewed.json')) ? JSON.parse(readFileSync(join(here, 'viewed.json'), 'utf8')) : {}, ...state.viewed }
    process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: { headRefOid: pulls[number].headRefOid, files: {
      totalCount: paths.length, pageInfo: { hasNextPage: false, endCursor: null },
      nodes: paths.map(path => ({ path, viewerViewedState: marks[path] ?? 'UNVIEWED' })),
    } } } } }))
    process.exit(0)
  }
  if (query.includes('user(login: $u0)')) {
    const users = Object.fromEntries(Object.entries(variables).flatMap(([name, login]) => /^u\\d+$/.test(name) ? [[name, { id: 'user-' + login }]] : []))
    process.stdout.write(JSON.stringify({ data: users }))
    process.exit(0)
  }
  if (query.includes('assignableUsers')) {
    const people = [['mona', 'Mona Lisa'], ['hubot', null], ['lin-reviewer', 'Lin']].map(([login, name]) => ({ login, name, avatarUrl: null }))
    const { search } = variables
    process.stdout.write(JSON.stringify({ data: { repository: {
      assignableUsers: { nodes: people.filter(person => person.login.includes(search)) },
      pullRequest: { author: { login: 'octo' }, suggestedReviewers: [{ reviewer: people[2] }] },
    } } }))
    process.exit(0)
  }
  if (query.includes('viewer { login }')) {
    const current = review()
    const page = nodes => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes })
    const written = (thread, pending) => ({
      id: thread.id, isOutdated: false, isResolved: false, path: thread.path, diffSide: thread.side, startDiffSide: thread.startLine === null ? null : thread.side,
      line: thread.line, startLine: thread.startLine, originalLine: thread.line, originalStartLine: thread.startLine, subjectType: 'LINE',
      viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: false,
      root: { nodes: [{ diffHunk: '@@ -1,5 +1,5 @@', commit: { oid: pulls[number].headRefOid }, originalCommit: { oid: pulls[number].headRefOid } }] },
      comments: page([commentNode(thread.id + '-0', thread.body, VIEWER, pending)]),
    })
    const stored = existsSync(join(here, 'threads.json')) ? JSON.parse(readFileSync(join(here, 'threads.json'), 'utf8')) : []
    const threads = [...stored, ...current.published.map(thread => written(thread, false)),
      ...(current.pending?.threads ?? []).map(thread => written(thread, true))].map((thread) => {
      const replies = (current.replies[thread.id] ?? []).map(reply => commentNode(reply.id, reply.body, VIEWER, reply.pending))
      const comments = [...thread.comments.nodes, ...replies].filter(comment => !current.deleted.includes(comment.id))
        .map(comment => ({ ...comment, body: current.bodies[comment.id] ?? comment.body }))
      return { ...thread, isResolved: current.resolved[thread.id] ?? thread.isResolved, comments: page(comments) }
    }).filter(thread => thread.comments.nodes.length > 0)
    const pendingComments = threads.flatMap(thread => thread.comments.nodes).filter(comment => comment.state === 'PENDING').length
    process.stdout.write(JSON.stringify({ data: { viewer: { login: VIEWER }, repository: { isArchived: false, viewerPermission: 'WRITE',
      pullRequest: { id: 'pull-' + number, headRefOid: pulls[number].headRefOid, locked: false, viewerDidAuthor: false,
        reviews: { nodes: current.pending === null ? [] : [{ id: current.pending.id, viewerDidAuthor: true, comments: { totalCount: pendingComments } }] },
        reviewThreads: page(threads) } } } }))
    process.exit(0)
  }
  if (query.includes('reviews(states: PENDING')) {
    const pending = review().pending
    // Every thread and comment the double serves belongs to the pull request it was read from.
    const target = 'target' in variables ? { target: { pullRequest: { id: 'pull-' + number } } } : {}
    process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: { id: 'pull-' + number, headRefOid: pulls[number].headRefOid,
      reviews: { nodes: pending === null ? [] : [{ id: pending.id, viewerDidAuthor: true }] } } }, ...target } }))
    process.exit(0)
  }
  if (query.includes('pullRequest(number: $number)')) {
    process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: {
      id: 'pull-' + number, headRefOid: pulls[number].headRefOid, baseRefOid: BASE,
    } } } }))
    process.exit(0)
  }
  if (query.includes('node(id: $id)')) {
    process.stdout.write(JSON.stringify({ data: { node: { contexts: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [check('lint', 'SUCCESS', '2026-10-09T00:00:42Z'), check('test', 'FAILURE', '2026-10-09T00:02:07Z')],
    } } } }))
    process.exit(0)
  }
  const settings = {
    squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true, viewerPermission: overview.viewerPermission ?? 'WRITE',
    viewerDefaultMergeMethod: 'SQUASH',
  }
  const data = {}
  let repository
  for (const match of query.matchAll(/(r\\d+): repository\\(|(p\\d+): pullRequest\\(number: (\\d+)\\)/g)) {
    if (match[1] !== undefined) data[repository = match[1]] = { ...settings }
    else data[repository][match[2]] = pulls[Number(match[3])] ?? null
  }
  process.stdout.write(JSON.stringify({ data }))
  process.exit(0)
}
process.stderr.write('unexpected gh invocation\\n')
process.exit(1)
`

/** Head commit of pull request 7 in the GitHub CLI double. */
const HEAD7 = 'a'.repeat(40)

/** Patch of pull request 9: one line added to each of 301 files, more than the pull request diff endpoint accepts. */
const PR9_DIFF = Array.from({ length: 301 }, (_, index) => [
  `diff --git a/merge/m${index}.ts b/merge/m${index}.ts`, 'index 1111111..2222222 100644', `--- a/merge/m${index}.ts`, `+++ b/merge/m${index}.ts`,
  '@@ -1 +1,2 @@', ' export {}', `+export const m${index} = ${index}`, '',
].join('\n')).join('')

/** Message of the double's HTTP 406 refusal, which it sends in the error body format GitHub uses for a diff over its size limit. */
const PR9_REFUSAL = 'Sorry, the diff exceeded the size limit.'

/** Line `n` of `src/panel.ts` before (`old`) or after (`new`) pull request 7, which changes lines 2 and 15 of its 20. */
function panelLine(n: number, side: 'old' | 'new'): string {
  if (n === 2) return side === 'old' ? 'export const n2 = 2' : 'export const n2 = \'two\''
  if (n === 7) return 'export const n7 = "Long unchanged context stays wrapped while switching between Sessions and reviewing the same file"'
  if (n === 15) return side === 'old' ? 'export const n15 = 15' : 'export const n15 = \'fifteen\''
  return `export const n${n} = ${n}`
}

/** Patch of pull request 7 as `gh pr diff` prints it: two hunks of `src/panel.ts` and the new `docs/panel.md`. */
const PR7_DIFF = [
  'diff --git a/src/panel.ts b/src/panel.ts',
  'index 1111111..2222222 100644',
  '--- a/src/panel.ts',
  '+++ b/src/panel.ts',
  '@@ -1,5 +1,5 @@',
  ` ${panelLine(1, 'new')}`, `-${panelLine(2, 'old')}`, `+${panelLine(2, 'new')}`,
  ...[3, 4, 5].map(n => ` ${panelLine(n, 'new')}`),
  '@@ -12,7 +12,7 @@',
  ...[12, 13, 14].map(n => ` ${panelLine(n, 'new')}`), `-${panelLine(15, 'old')}`, `+${panelLine(15, 'new')}`,
  ...[16, 17, 18].map(n => ` ${panelLine(n, 'new')}`),
  'diff --git a/docs/panel.md b/docs/panel.md',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/docs/panel.md',
  '@@ -0,0 +1,2 @@',
  '+# Panel',
  '+Shows the change requests of a Session.',
  '',
].join('\n')

/** A patch section that adds `lines` as the new file `path`. */
function addedSection(path: string, lines: readonly string[]): string[] {
  return [`diff --git a/${path} b/${path}`, 'new file mode 100644', 'index 0000000..4444444', '--- /dev/null', `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`)]
}

/** Commits of pull request 7 in the review fixture, oldest first; the last is its head. */
const REVIEW_COMMITS = [
  { sha: '1'.repeat(40), parent: 'f'.repeat(40), title: 'Add the pull request panel' },
  { sha: '2'.repeat(40), parent: '1'.repeat(40), title: 'Test the panel and translate it' },
  { sha: HEAD7, parent: '2'.repeat(40), title: 'Publish the panel schema' },
] as const

/** New files of each review fixture commit after the first, which changes `src/panel.ts` and adds `docs/panel.md`. */
const REVIEW_SECTIONS = {
  test: [
    ...addedSection('src/panel.spec.ts', ['it(\'shows the panel\', () => {})']),
    ...addedSection('locale/zh.json', ['{ "title": "面板" }']),
  ],
  schema: [
    ...addedSection('package.json', ['{ "name": "demo" }']),
    ...addedSection('docs/schema.json', ['{ "type": "object" }']),
  ],
}

/**
 * Pull request 7 with review layers: `src/panel.ts` and `docs/panel.md` are implementation, `package.json` is
 * interface, and the spec, the locale dictionary, which `.gitattributes` places in the test layer, and
 * `docs/schema.json`, which it marks generated, are tests.
 */
const REVIEW_DIFF = [PR7_DIFF.trimEnd(), ...REVIEW_SECTIONS.test, ...REVIEW_SECTIONS.schema, ''].join('\n')

/** Write the review fixture of pull request 7: its patch, commits, commit ranges, and root `.gitattributes`. */
async function writeReviewFixture(root: string): Promise<void> {
  await writeFile(join(root, 'pr-7.diff'), REVIEW_DIFF)
  await writeFile(join(root, 'commits.json'), JSON.stringify(REVIEW_COMMITS))
  await writeFile(join(root, 'compare.json'), JSON.stringify({
    [`${'1'.repeat(40)}...${'2'.repeat(40)}`]: [...REVIEW_SECTIONS.test, ''].join('\n'),
    [`${'1'.repeat(40)}...${HEAD7}`]: [...REVIEW_SECTIONS.test, ...REVIEW_SECTIONS.schema, ''].join('\n'),
  }))
  const contents = JSON.parse(await readFile(join(root, 'contents.json'), 'utf8')) as Record<string, string>
  for (const commit of ['2'.repeat(40), HEAD7]) {
    contents[`.gitattributes@${commit}`] = 'docs/schema.json linguist-generated\nlocale/*.json dsh-review-layer=test\n'
  }
  await writeFile(join(root, 'contents.json'), JSON.stringify(contents))
}

/** Environment that keeps a fixture's Git commands away from the host configuration and prompts. */
const ISOLATED_GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } as const

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, env: { ...process.env, ...ISOLATED_GIT_ENV } })
  return stdout.trim()
}

/**
 * Make a commit whose date the branch listings can order, as `git commit` with a fixed committer date.
 * Branch menus list branches by commit date, so two fixture commits made within one second would tie and
 * fall back to the ref name, and the same fixture would order them differently from run to run.
 * @param cwd - checkout to commit in.
 * @param date - ISO 8601 committer and author date.
 * @param args - `git commit` arguments.
 * @returns the commit output.
 */
async function commitAt(cwd: string, date: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, {
    cwd,
    env: { ...process.env, ...ISOLATED_GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  })
  return stdout.trim()
}

/**
 * An ISO 8601 date a number of seconds after `base`.
 * @param base - ISO 8601 date.
 * @param seconds - seconds to add.
 * @returns the later date.
 */
function after(base: string, seconds: number): string {
  return new Date(Date.parse(base) + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** A Web scaffold with the bundle, a GitHub checkout of `main` and `release`, and the New Session screen of that workspace. */
interface PanelLaunch {
  readonly scaffold: WebScaffold
  readonly page: Page
  /** Temporary directory of the GitHub CLI double and its call log. */
  readonly root: string
  /** The Session's workspace, a main checkout. */
  readonly project: string
  readonly tripwire: ReturnType<typeof watchConsole>
}

/** A list of the Code review page. */
type ReviewListName = 'review-requested' | 'authored' | 'involved'

/** One GraphQL request the `gh` double received on standard input. */
interface GhRequest {
  readonly query: string
  readonly variables: Readonly<Record<string, unknown>>
}

/** The GraphQL requests the `gh` double beside `root` received so far, oldest first. */
async function ghRequests(root: string): Promise<GhRequest[]> {
  const lines = (await readFile(join(root, 'requests.jsonl'), 'utf8')).split('\n').filter(line => line.length > 0)
  return lines.map(line => JSON.parse(line) as GhRequest)
}

/**
 * A GitLab CLI double for the review page's lists on gitlab.com: user `lin` is asked to review merge request 12 of the
 * nested-group project `group/sub/app`, updated three minutes before each read, and has no other merge request. Its
 * JSON status report is the file `sign-ins.json` beside it; without that file it refuses the report as a glab older
 * than 1.122.0 does.
 */
const GLAB = `#!/usr/bin/env node
import { readFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'auth') {
  let report
  try {
    report = readFileSync(new URL('./sign-ins.json', import.meta.url), 'utf8')
  } catch {
    process.stderr.write('Unknown flag: --output.\\n')
    process.exit(1)
  }
  process.stdout.write(report)
  process.exit(1)
}
if (args[0] === 'api' && args[1] === 'graphql') {
  const { query, variables } = JSON.parse(readFileSync(0, 'utf8'))
  const row = { iid: '12', title: 'Fix the gateway timeout', webUrl: 'https://gitlab.com/group/sub/app/-/merge_requests/12', draft: false,
    updatedAt: new Date(Date.now() - 3 * 60000).toISOString(), createdAt: '2026-01-12T00:00:00Z', diffHeadSha: 'c'.repeat(40), approved: false,
    author: { username: 'mona', avatarUrl: null, bot: false }, project: { fullPath: 'group/sub/app' }, headPipeline: { status: 'SUCCESS' },
    reviewers: { nodes: [{ username: 'lin', mergeRequestInteraction: { reviewState: 'UNREVIEWED' } }] } }
  const page = nodes => ({ count: nodes.length, nodes })
  // The merge request is open and by \`mona\`.
  const asked = variables.state === 'opened' && (variables.author == null || variables.author === 'mona')
  const listed = asked && (variables.project === null || variables.project === 'group/sub/app') ? [row] : []
  const user = query.includes('awaited:') ? { awaited: { count: 1 }, authored: { count: 0 }, reviewed: { count: 0 }, assigned: { count: 0 } }
    : query.includes('reviewed:') ? { reviewed: page([]), assigned: page([]) }
      : query.includes('list: reviewRequestedMergeRequests') ? { list: page(listed) }
        : query.includes('list: authoredMergeRequests') ? { list: page([]) } : {}
  process.stdout.write(JSON.stringify({ data: { currentUser: { username: 'lin', ...user } } }))
  process.exit(0)
}
if (args[0] === 'api') {
  process.stdout.write(JSON.stringify({ username: 'lin' }))
  process.exit(0)
}
process.stderr.write('unexpected glab call\\n')
process.exit(1)
`

/**
 * Launch the bundle against a GitHub checkout of `main` and `release` and open the New Session screen of that workspace.
 * @param failureShot - name of the screenshot saved when the test fails.
 * @param scenario - normal conversation, a restoration follow-up, or a numbered PR lookup through `bash` or a PTC program.
 * @param options - desktop transport, checkout branch, browser input, sandbox runner availability, diff output limit,
 * whether the extension fixture plugin loads, the pull requests each review page list of github.com holds, whether
 * the GitLab provider runs {@link GLAB} instead of the machine's GitLab CLI, and the hosts that double is signed in to.
 * @returns the scaffold, page, and checkout.
 */
async function launchPanel(failureShot: string, scenario: 'normal' | 'follow-up' | 'reference' | 'ptc-reference' = 'normal',
  options: {
    desktop?: 'darwin' | 'win32'
    branch?: string
    hasTouch?: boolean
    missingSandbox?: boolean
    maxDiffBytes?: number
    extension?: boolean
    /** The open pull requests of each review list, and the merged and closed ones of the lists that have any. */
    lists?: Readonly<Record<ReviewListName, readonly number[]>> & Readonly<Partial<Record<'merged' | 'closed', Readonly<Partial<Record<ReviewListName, readonly number[]>>>>>>
    /**
     * Serve gitlab.com from the GitLab CLI double; `missing` configures a command that does not exist. Without it the
     * machine's GitLab CLI runs over an empty configuration directory, where it is signed in to no host.
     */
    glab?: boolean | 'missing'
    /** Hosts the GitLab CLI double reports as signed in; without it the double prints no status report. */
    signedIn?: readonly string[]
  } = {}): Promise<PanelLaunch> {
  const { desktop } = options
  const resources: { scaffold?: WebScaffold; browser?: Browser } = {}
  const root = await mkdtemp(join(tmpdir(), 'dsh-forge-panel-'))
  // The GitLab provider reads the sign-ins of its CLI when it starts; the machine's CLI gets an empty configuration
  // directory, so a launch serves the same hosts on every machine.
  const glabConfig = process.env.GLAB_CONFIG_DIR
  process.env.GLAB_CONFIG_DIR = join(root, 'glab-config')
  onTestFinished(async () => {
    if (glabConfig === undefined) Reflect.deleteProperty(process.env, 'GLAB_CONFIG_DIR')
    else process.env.GLAB_CONFIG_DIR = glabConfig
    const failures: unknown[] = []
    await resources.browser?.close().catch((error: unknown) => failures.push(error))
    await resources.scaffold?.close().catch((error: unknown) => failures.push(error))
    await rm(root, { recursive: true, force: true }).catch((error: unknown) => failures.push(error))
    if (failures.length > 0) throw new AggregateError(failures, 'Forge panel teardown failed')
  })
  const gh = join(root, 'gh')
  await writeFile(gh, GH)
  await chmod(gh, 0o755)
  if (options.lists !== undefined) await writeFile(join(root, 'lists.json'), JSON.stringify(options.lists))
  const glab = join(root, 'glab')
  if (options.glab === true) {
    await writeFile(glab, GLAB)
    await chmod(glab, 0o755)
  }
  if (options.signedIn !== undefined) {
    await writeFile(join(root, 'sign-ins.json'), JSON.stringify({ hosts: [
      { host: 'gitlab.com', state: 'error', token_source: 'none' },
      ...options.signedIn.map(host => ({ host, state: 'success', user: 'lin', token_source: 'keyring' })),
    ] }))
  }
  await writeFile(join(root, 'pr-7.diff'), PR7_DIFF)
  await writeFile(join(root, 'pr-9.diff'), PR9_DIFF)
  const panelText = `${Array.from({ length: 20 }, (_, index) => panelLine(index + 1, 'new')).join('\n')}\n`
  await writeFile(join(root, 'contents.json'), JSON.stringify({ [`src/panel.ts@${HEAD7}`]: panelText }))
  const overlay = join(root, 'forge.patch.yml')
  await writeFile(overlay, `- id: forge-github\n  config: ${JSON.stringify({ ghCommand: gh })}\n`
    + (options.glab === undefined || options.glab === false ? '' : `- id: forge-gitlab\n  config: ${JSON.stringify({ glabCommand: glab })}\n`)
    + (options.maxDiffBytes === undefined ? '' : `- id: forge-panel\n  config: ${JSON.stringify({ maxDiffBytes: options.maxDiffBytes })}\n`)
    + (options.missingSandbox ? `- id: sandbox\n  config: ${JSON.stringify({ runnerCommand: [join(root, 'missing-sandbox')], runnerFailureSignatures: ['sandbox startup failed'] })}\n` : ''))
  const override = join(root, 'replay.override.json')
  // The borrowed scenario records one model call, so index 1 appends the reply to the follow-up.
  if (scenario === 'follow-up') await writeFile(override, JSON.stringify({ patches: [{ at: 1, entry: { kind: 'chunks', chunks: textReply(FOLLOW_UP_REPLY) } }] }))
  const reference = scenario === 'reference' || scenario === 'ptc-reference'
  if (reference) {
    const command = `PATH=${JSON.stringify(`.fixture-bin:${process.env.PATH ?? ''}`)} gh pr view 7 --repo octo/demo --json number,title 2>&1 | head -200`
    const bash = { command, description: 'View PR metadata' }
    const call = { type: 'tool-call', id: 'view-pr', ...scenario === 'reference'
      ? { name: 'bash', arguments: JSON.stringify(bash) }
      : { name: 'run_code', arguments: JSON.stringify({ code: `await tools.bash(${JSON.stringify(bash)})`, description: 'View PR metadata' }) } }
    await writeFile(override, JSON.stringify({ patches: [
      { at: 0, entry: { kind: 'chunks', chunks: [
        { type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'block-end', index: 0, block: call },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ] } },
      { at: 1, entry: { kind: 'chunks', chunks: textReply('Viewed PR 7.') } },
    ] }))
  }
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: BUNDLE, enabled: true }, ...options.extension === true ? [{ dir: EXTENSION, enabled: true }] : []] },
    extraOverlayPath: overlay,
    replayFixture: FIXTURE,
    ...scenario !== 'normal' ? { replayOverride: override } : {},
    // The worktree notice, worktree records, and bindings are asserted separately from the borrowed conversation.
    compareReplaySession: false,
  })
  resources.scaffold = scaffold

  const project = join(scaffold.workspaceCwd, 'workspace')
  await mkdir(project, { recursive: true })
  await git(project, 'init', '--quiet', '--initial-branch=main')
  await git(project, 'config', 'user.name', 'Forge Panel')
  await git(project, 'config', 'user.email', 'forge-panel@example.test')
  await git(project, 'config', 'commit.gpgsign', 'false')
  await writeFile(join(project, 'README.md'), 'demo\n')
  await git(project, 'add', 'README.md')
  await git(project, 'commit', '--quiet', '-m', 'init')
  await git(project, 'remote', 'add', 'origin', 'https://github.com/octo/demo.git')
  await git(project, 'branch', 'release')
  await git(project, 'commit', '--quiet', '--allow-empty', '-m', 'main only')
  if (options.branch !== undefined) await git(project, 'checkout', '--quiet', '-b', options.branch)
  if (reference) {
    // The model's confined command must own the CLI double's writable call log.
    const modelBin = join(project, '.fixture-bin')
    await mkdir(modelBin)
    await writeFile(join(modelBin, 'gh'), GH)
    await chmod(join(modelBin, 'gh'), 0o755)
  }

  const browser = await chromium.launch()
  resources.browser = browser
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE, timezoneId: 'Asia/Shanghai',
    hasTouch: options.hasTouch ?? false })
  if (desktop !== undefined) {
    // Only Electron's keyboard transport is substituted; the product registry and menus remain real.
    await page.addInitScript(({ device, config }) => {
      const mark = () => { document.documentElement.dataset.platform = device }
      if (document.documentElement === null) window.addEventListener('DOMContentLoaded', mark)
      else mark()
      const listeners = new Set<(input: DesktopShortcutInput) => void>()
      Object.assign(window, {
        forgeKeyboard: { revision: config.revision,
          deliver: (input: DesktopShortcutInput) => { for (const listener of listeners) listener(input) } },
        dshDesktop: { protocolVersion: 1,
          shortcuts: { get: async () => config, subscribe: () => () => {}, recording: async () => {}, edit: async () => { throw new Error('Unused preference edit') } },
          keyboard: {
            subscribe: (listener: (input: DesktopShortcutInput) => void) => {
              listeners.add(listener)
              return () => { listeners.delete(listener) }
            },
            closeWindow: async () => {},
          },
        },
      })
    }, { device: desktop, config: { ...initialShortcutConfig(), status: 'ready' as const } })
  }
  const tripwire = watchConsole(page)
  onTestFailed(async () => { await saveFailureShot(page, failureShot) })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  if (scenario === 'ptc-reference') {
    const [agent] = scaffold.ctx.agents.list()
    if (agent === undefined) throw new Error('The connected workspace has no blank Session')
    await scaffold.ctx.agentPresets.select(agent, 'ptc')
  }
  return { scaffold, page, root, project, tripwire }
}

/** Stream chunks of a model reply that is one text block. */
function textReply(text: string): unknown[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 50, outputTokens: 2, cacheReadTokens: 0, reasoningTokens: 0 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/**
 * Launch the panel and choose the worktree option of the fresh Session from `release`.
 * @param failureShot - name of the screenshot saved when the test fails.
 * @param followUp - whether the replay answers a second model call.
 * @returns the scaffold, page, and checkout.
 */
async function requestReleaseWorktree(failureShot: string, followUp = false): Promise<PanelLaunch> {
  const launched = await launchPanel(failureShot, followUp ? 'follow-up' : 'normal')
  const { page } = launched
  const option = page.locator('[data-forge-worktree]')
  await option.waitFor({ timeout: 20_000 })
  await option.getByRole('checkbox', { name: '新建工作树', exact: true }).check()
  await option.getByRole('button', { name: '基于 main', exact: true }).click()
  await page.getByRole('menuitem', { name: 'release', exact: true }).click()
  await option.getByRole('button', { name: '基于 release', exact: true }).waitFor()
  return launched
}

/**
 * Send the first prompt of the borrowed scenario.
 * @returns the prompt and the turn's settlement, which resolves to the Session id.
 */
async function sendPrompt(page: Page, scaffold: WebScaffold): Promise<{ readonly prompt: string; readonly settled: Promise<SessionId> }> {
  const [prompt] = fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))
  if (prompt === undefined) throw new Error('The borrowed scenario requires a user prompt')
  const settled = scaffold.whenTurnSettled()
  const composer = page.locator('[data-composer-input]').first()
  await writeComposerDraft(page, composer, prompt)
  await composer.press('Enter')
  return { prompt, settled }
}

/**
 * Choose an item from the More menu of a change request card.
 * @param page - the page under test.
 * @param change - the card.
 * @param name - the card's name in the menu button, such as `#7`.
 * @param item - the item to choose.
 */
async function chooseCardAction(page: Page, change: Locator, name: string, item: string): Promise<void> {
  await change.getByRole('button', { name: `${name} 的操作`, exact: true }).click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

/**
 * A Session panel row as the panel's row rules lay it out: its height, how far
 * the centers of its icon and menu columns sit from its start and end edges
 * (null for a part that takes no room), and the part a press reaches at its
 * start edge and on its trailing part.
 */
function panelRowLayout(row: Locator) {
  return row.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const rectOf = (part: string): DOMRect | null => {
      const rect = element.querySelector(`[data-row-part="${part}"]`)?.getBoundingClientRect()
      return rect === undefined || rect.width === 0 ? null : rect
    }
    const partAt = (x: number, y: number): string | null =>
      document.elementFromPoint(x, y)?.closest('[data-row-part]')?.getAttribute('data-row-part') ?? null
    const [icon, trailing, menu] = [rectOf('icon'), rectOf('trailing'), rectOf('menu')]
    return {
      marked: element.hasAttribute('data-session-panel-row'),
      height: box.height,
      iconCenter: icon === null ? null : icon.left + icon.width / 2 - box.left,
      menuCenter: menu === null ? null : box.right - (menu.left + menu.width / 2),
      startPress: partAt(box.left + 2, box.top + 2),
      trailingPress: trailing === null ? null : partAt(trailing.left + trailing.width / 2, trailing.top + trailing.height / 2),
    }
  })
}

function worktreeRecords(events: readonly SessionEvent[]): unknown[] {
  return events.flatMap((event) => {
    const record = pluginRecordOf(event)
    if (record?.type === 'plugin:worktree/request') return [record.data]
    if (record?.type === 'plugin:worktree/created') return [{ created: record.data }]
    return []
  })
}

it.skipIf(MODE === 'record')('reads local Git with full access when the sandbox runner cannot start', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-permissions', 'normal', { missingSandbox: true })
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await writeFile(join(project, 'README.md'), 'demo\nchanged\n')
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  const panel = await showSessionPanel(page)
  const failed = panel.locator('[data-forge-checkout][data-failed]')
  await failed.getByText('无法读取 Git 信息', { exact: true }).waitFor({ timeout: 20_000 })
  // The failure's reason shows from the info button, also on a press as touch screens need; another press hides it.
  const reason = failed.getByRole('button', { name: '查看原因', exact: true })
  await reason.click()
  await expect.poll(async () => (await page.getByRole('tooltip').textContent())?.trim().length ?? 0).toBeGreaterThan(0)
  await reason.click()
  await expect.poll(() => page.getByRole('tooltip').count()).toBe(0)

  const permission = page.locator('button[aria-label^="访问模式"]').first()
  await permission.click()
  await page.getByRole('menuitem', { name: '完全权限', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: '确认启用完全权限？' })
  await confirmation.getByRole('checkbox', { name: '我已了解风险，并愿意继续' }).check()
  await confirmation.getByRole('button', { name: '启用完全权限' }).click()
  await showSessionPanel(page)
  const local = page.locator('[data-forge-local]')
  await local.getByRole('button', { name: '本地变更 · 1 个文件，新增 1 行，删除 0 行', exact: true }).waitFor({ timeout: 20_000 })
  await compareOrRefreshGolden(join(EXPECTED, 'full-access.expected.md'), await captureStableAria(page, '[data-forge-local]', scaffold.workspaceCwd), MODE)
  // The panel lays the row out by its marks: one 28px line with the icon and the More button on the panel columns.
  // The body is the row's button, so a press at the row's edge reaches it, while the diff size stays above it.
  expect(await panelRowLayout(local)).toEqual({ marked: true, height: 28, iconCenter: 14, menuCenter: 14, startPress: 'body', trailingPress: 'trailing' })
  // This composition registers no directory menu entries: the checkout row's menu takes no room, and its body is not a button.
  expect(await panelRowLayout(panel.locator('[data-forge-checkout]')))
    .toEqual({ marked: true, height: 28, iconCenter: 14, menuCenter: null, startPress: null, trailingPress: 'trailing' })
  await local.getByRole('button', { name: '本地变更 · 1 个文件，新增 1 行，删除 0 行', exact: true }).click()
  await page.locator('[data-forge-diff-file="README.md"]').getByText('changed', { exact: true }).waitFor()

  await permission.click()
  await page.getByRole('menuitem', { name: '工作区内修改', exact: true }).click()
  await showSessionPanel(page)
  await failed.getByText('无法读取 Git 信息', { exact: true }).waitFor({ timeout: 20_000 })
  await expect.poll(async () => (await readPersistedEvents(scaffold, sessionId))
    .filter(event => event.type === 'sandbox/mode').map(event => event.data.mode).slice(-2))
    .toEqual(['danger-full-access', 'workspace-write'])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('reports incomplete filter configuration and retries after it is corrected', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-filter-config', 'normal', { maxDiffBytes: 512 })
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await writeFile(join(project, 'README.md'), 'demo\nchanged\n')
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  await showSessionPanel(page)
  const openChanges = page.locator('[data-forge-local]').getByRole('button', { name: '本地变更 · 1 个文件，新增 1 行，删除 0 行', exact: true })
  await openChanges.waitFor({ timeout: 20_000 })
  const key = `filter.${'long'.repeat(200)}.clean`
  await git(project, 'config', key, 'cat')
  await openChanges.click()
  const changes = page.locator('[data-forge-changes="local"]')
  await changes.getByText('无法完整读取 Git 过滤器配置，尚未执行比较。请检查 Git 配置和读取上限后重试', { exact: true }).waitFor()
  await compareOrRefreshGolden(join(EXPECTED, 'filter-config-failed.expected.md'),
    await captureStableAria(page, '[data-forge-changes="local"]', scaffold.workspaceCwd), MODE)

  await git(project, 'config', '--unset', key)
  await changes.getByRole('button', { name: '重试', exact: true }).click()
  await changes.locator('[data-forge-diff-file="README.md"]').getByText('changed', { exact: true }).waitFor()
  expect(await changes.getByRole('status').count()).toBe(0)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('lists the change requests of a GitHub and a GitLab host on the Code review page and narrows them to one host or project', async () => {
  const { scaffold, page, tripwire } = await launchPanel('web-e2e-forge-review-lists', 'normal', {
    glab: true, lists: { 'review-requested': [7], 'authored': [], 'involved': [] },
  })
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  const entry = page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '代码评审', exact: true })
  // The navigation entry counts the requests of both hosts.
  await page.getByRole('button', { name: '代码评审', exact: true, description: '2 个变更请求等你评审' }).waitFor()
  await entry.click()
  const list = page.locator('[data-forge-review-list]')
  const requested = list.locator('[data-forge-review-section="review-requested"]')
  const items = requested.locator('[data-forge-review-item]')
  const shown = async (): Promise<(string | null)[]> => await items.evaluateAll(rows => rows.map(row => row.textContent))
  const MERGE = 'https://gitlab.com/group/sub/app/-/merge_requests/12'

  // Both hosts' change requests show together, most recently updated first, each on a card without a closing issue.
  await list.locator(`[data-forge-review-item="${MERGE}"]`).waitFor()
  await list.locator(`[data-forge-review-item="${PULL}"]`).waitFor()
  await expect.poll(shown).toEqual([
    expect.stringMatching(/^Fix the gateway timeoutapp#12·mona\d+分钟$/), expect.stringMatching(/^Pull request 7demo#7·octo\d+分钟$/),
  ])
  expect(await requested.getByRole('button', { name: /待我评审/ }).textContent()).toBe('待我评审2')
  expect(await list.locator('[data-forge-review-failure]').count()).toBe(0)

  // The repository submenu offers each host with its repositories below it; a host narrows the lists on the page.
  await list.getByRole('button', { name: '筛选', exact: true }).click()
  await page.getByRole('menuitem', { name: /^仓库/ }).click()
  const offered = page.getByRole('menu').last().getByRole('menuitem')
  await expect.poll(async () => await offered.allTextContents()).toEqual(['全部仓库', 'github.com', 'octo/demo', 'gitlab.com', 'group/sub/app'])
  await offered.filter({ hasText: 'gitlab.com' }).click()
  // One repository is left in the lists, so its name leaves the card.
  await expect.poll(shown).toEqual([expect.stringMatching(/^Fix the gateway timeout#12·mona\d+分钟$/)])
  expect(await requested.getByRole('button', { name: /待我评审/ }).textContent()).toBe('待我评审1')

  // A project in a nested group is one choice, read on its own host only: GitHub is not asked for it, so no host fails.
  await list.getByRole('button', { name: '筛选', exact: true }).click()
  expect(await page.getByRole('menuitem', { name: /^仓库/ }).textContent()).toBe('仓库gitlab.com')
  await page.getByRole('menuitem', { name: /^仓库/ }).click()
  await page.getByRole('menu').last().getByRole('menuitem', { name: 'group/sub/app', exact: true }).click()
  await expect.poll(shown).toEqual([expect.stringMatching(/^Fix the gateway timeout#12·mona\d+分钟$/)])
  expect(await list.locator('[data-forge-review-item]').count()).toBe(1)
  expect(await list.locator('[data-forge-review-failure]').count()).toBe(0)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('lists merged and closed change requests, orders them, narrows them to one author, and names a missing command-line tool', async () => {
  const { scaffold, page, tripwire } = await launchPanel('web-e2e-forge-review-states', 'normal', {
    glab: 'missing', lists: { 'review-requested': [7], 'authored': [], 'involved': [], 'merged': { 'review-requested': [61, 3] }, 'closed': { 'review-requested': [5] } },
  })
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '代码评审', exact: true }).click()
  const list = page.locator('[data-forge-review-list]')
  const requested = list.locator('[data-forge-review-section="review-requested"]')
  const rows = async (): Promise<(string | null)[][]> => await requested.locator('[data-forge-review-item]').evaluateAll(items =>
    items.map(item => [/#\d+/.exec(item.textContent)?.[0] ?? null, item.querySelector('[data-forge-glyph]')?.getAttribute('data-forge-glyph') ?? null]))
  await expect.poll(rows).toEqual([['#7', 'open']])

  // The provider whose command-line tool does not exist names the tool to install instead of the start failure.
  const notice = list.locator('[data-forge-review-failure="gitlab.com"]')
  expect(await notice.locator('span').first().textContent()).toBe('未找到 glab 命令。请先安装 GitLab CLI 并登录。')

  // A state joins the lists at a click that keeps the menu open; its change requests draw their own glyph.
  const filter = list.getByRole('button', { name: '筛选', exact: true })
  await filter.click()
  await page.getByRole('menuitem', { name: '已合并', exact: true }).click()
  await page.getByRole('menuitem', { name: '关闭', exact: true }).click()
  expect(await filter.getAttribute('aria-expanded')).toBe('true')
  await expect.poll(async () => (await rows()).map(row => row.join(' ')).sort()).toEqual(['#3 merged', '#5 closed', '#61 merged', '#7 open'])
  expect(await requested.getByRole('button', { name: /待我评审/ }).textContent()).toBe('待我评审4')

  // The oldest first, as each host returns them and the page merges them.
  await page.getByRole('menuitem', { name: /^排序/ }).click()
  await page.getByRole('menu').last().getByRole('menuitem', { name: '最早创建', exact: true }).click()
  await expect.poll(async () => (await rows()).map(row => row[0])).toEqual(['#3', '#5', '#7', '#61'])

  // One author, read by the host: the author menu offers the authors the lists named.
  await filter.click()
  expect(await page.getByRole('menuitem', { name: /^排序/ }).textContent()).toBe('排序最早创建')
  await page.getByRole('menuitem', { name: /^作者/ }).click()
  const authors = page.getByRole('menu').last().getByRole('menuitem')
  await expect.poll(async () => await authors.allTextContents()).toEqual(['全部作者', 'octo', 'turtle'])
  await authors.filter({ hasText: 'turtle' }).click()
  await expect.poll(rows).toEqual([['#61', 'merged']])
  expect(await requested.getByRole('button', { name: /待我评审/ }).textContent()).toBe('待我评审1')
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('shows the activity of a pull request on the Code review page and adds a comment to it', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-activity', 'normal', {
    lists: { 'review-requested': [7], 'authored': [], 'involved': [] },
  })
  await writeReviewFixture(root)
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '代码评审', exact: true }).click()
  await page.locator(`[data-forge-review-item="${PULL}"]`).click()
  const detail = page.locator(`[data-forge-review-detail="${PULL}"]`)
  const activity = detail.getByRole('region', { name: '动态', exact: true })

  // Commits fold into one line; the review request, the approval, and the comment follow in the code host's order.
  const lines = async (): Promise<string[]> => await activity.locator('[data-forge-review-line]')
    .evaluateAll(rows => rows.map(row => (row.textContent ?? '').replace(/\d+ ?(天|个月|年)前.*$/, '')))
  await expect.poll(lines).toEqual(['2 次提交', 'octo 请求 mona 评审', 'mona 批准了这些更改'])
  const comments = activity.locator('[data-forge-review-comment]')
  await expect.poll(async () => await comments.count()).toBe(1)
  expect(await comments.first().locator('strong').textContent()).toBe('good')
  // A comment's text has the ink of its author's name, not the dimmer ink of its time.
  const ink = async (selector: string): Promise<string> =>
    await comments.first().locator(selector).first().evaluate(element => getComputedStyle(element).color)
  expect(await ink('[data-markdown-variant="compact"] p')).toBe(await ink('b'))
  expect(await ink('[data-markdown-variant="compact"] strong')).toBe(await ink('b'))
  await activity.getByRole('button', { name: '2 次提交', exact: true }).click()
  await expect.poll(lines).toEqual(['2 次提交', 'Add the panel', 'Fix the build', 'octo 请求 mona 评审', 'mona 批准了这些更改'])

  // A comment goes to the pull request's conversation in one request and then shows at the end of the activity.
  const field = activity.getByRole('textbox', { name: '留下评论', exact: true })
  const send = activity.getByRole('button', { name: '评论', exact: true })
  expect(await send.isDisabled()).toBe(true)
  await field.fill('Thanks for the fix')
  await send.click()
  await expect.poll(async () => await comments.count()).toBe(2)
  expect(await comments.last().textContent()).toContain('Thanks for the fix')
  expect(await field.inputValue()).toBe('')
  const calls = (await readFile(join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
  expect(calls.filter(call => call[4] === 'POST'))
    .toEqual([['api', '--hostname', 'github.com', '--method', 'POST', 'repos/octo/demo/issues/7/comments', '--input', '-']])

  // A commit's line opens the changes tab with that commit chosen, which shows the commit's files alone.
  await activity.getByRole('button', { name: 'Fix the build, 在变更中查看', exact: true }).click()
  await expect.poll(async () => await detail.getByRole('tab', { name: /^变更/ }).getAttribute('aria-selected')).toBe('true')
  const view = detail.locator('[data-forge-changes="change"]')
  await view.getByRole('button', { name: '查看的提交：2222222', exact: true }).waitFor()
  await expect.poll(() => shownPaths(view), { timeout: 20_000 }).toEqual(['locale/zh.json', 'src/panel.spec.ts'])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('names the page where its list does not show and clears the macOS window controls on the Code review page', async () => {
  const { scaffold, page, tripwire } = await launchPanel('web-e2e-forge-review-chrome', 'normal', {
    lists: { 'review-requested': [7], 'authored': [], 'involved': [] },
  })
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '代码评审', exact: true }).click()
  await page.locator(`[data-forge-review-item="${PULL}"]`).click()
  const detail = page.locator(`[data-forge-review-detail="${PULL}"]`)
  await detail.getByRole('heading', { level: 1, name: 'Add the pull request panel' }).waitFor()
  const heading = page.locator('[data-forge-review-list]').getByRole('heading', { level: 2, name: '代码评审', exact: true })
  const box = async (target: Locator): Promise<{ x: number; y: number; width: number; height: number }> => {
    const found = await target.boundingBox()
    if (found === null) throw new Error('the control is not drawn')
    return found
  }
  const middle = async (target: Locator): Promise<number> => { const { y, height } = await box(target); return y + height / 2 }

  // While the list shows, its heading names the page and the toggle is the list mark alone; hidden, the toggle names
  // the page, and its accessible name is that drawn name followed by its action.
  const hide = detail.getByRole('button', { name: '隐藏列表', exact: true })
  expect(await hide.locator('[data-forge-list-panel]').count()).toBe(1)
  expect(await hide.getByText('代码评审', { exact: true }).count()).toBe(0)
  await hide.click()
  const show = detail.getByRole('button', { name: '代码评审 显示列表', exact: true })
  expect(await show.getByText('代码评审', { exact: true }).isVisible()).toBe(true)
  expect(await heading.isVisible()).toBe(false)

  // The desktop shell marks the root, and the frame reads the mark as it draws. With the sidebar folded it keeps its
  // two controls beside the window's traffic lights, over the page's top-left corner: the detail bar starts after them.
  await page.evaluate(() => { document.documentElement.dataset.platform = 'darwin' })
  await page.locator('[data-sidebar-toggle]').click()
  const seat = page.locator('[data-shell-leading]')
  await seat.waitFor()
  const band = await box(seat)
  const clearance = Number.parseFloat(await page.locator('[data-sidebar-collapsed]')
    .evaluate(frame => getComputedStyle(frame).getPropertyValue('--dsh-frame-leading-clearance')))
  expect(clearance).toBeGreaterThanOrEqual(band.x + band.width)
  // The sidebar folds over a moment; the bar's first control comes to rest where the band ends.
  await expect.poll(async () => (await box(show)).x).toBe(clearance)
  expect(await middle(show)).toBe(await middle(seat))

  // With the list shown, its column starts below the band's row, and both top rows stay on the line of the controls.
  await show.click()
  expect((await box(heading)).y).toBeGreaterThanOrEqual(band.y + band.height)
  expect(await middle(hide)).toBe(await middle(seat))
  const refresh = page.locator('[data-forge-review-list]').getByRole('button', { name: '刷新', exact: true })
  expect(await middle(refresh)).toBe(await middle(seat) + 48)

  // Once the sidebar shows again nothing covers the corner, and the list column starts at the top.
  await page.locator('[data-sidebar-opener]').click()
  await seat.waitFor({ state: 'detached' })
  await expect.poll(async () => await middle(refresh)).toBe(25)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('keeps the link actions in the detail header, folds them when it is narrow, and turns the automatic merge on and off', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-header', 'normal', {
    lists: { 'review-requested': [7], 'authored': [], 'involved': [] },
  })
  // Pull request 7 is blocked by its checks and its review; the repository lets the viewer turn the automatic merge on.
  await writeFile(join(root, 'overview.json'), JSON.stringify({ viewerPermission: 'WRITE', autoMergeAllowed: true }))
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '代码评审', exact: true }).click()
  await page.locator(`[data-forge-review-item="${PULL}"]`).click()
  const detail = page.locator(`[data-forge-review-detail="${PULL}"]`)
  await detail.getByRole('heading', { level: 1, name: 'Add the pull request panel' }).waitFor()

  // The three link actions show as buttons, the first with the code host's name; the menu that folds them is hidden.
  const links = detail.locator('[data-forge-review-actions]')
  const more = detail.getByRole('button', { name: '更多操作', exact: true })
  expect(await links.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))
    .toEqual(['在 GitHub 中打开', '复制链接', '刷新'])
  expect(await more.isVisible()).toBe(false)

  // The status column's two action lines span their blocks like a check's line, so each highlights across its block.
  const lineWidth = async (line: string): Promise<number | undefined> => (await detail.locator(line).first().boundingBox())?.width
  await detail.locator('[data-forge-review-request]').waitFor()
  const checkLine = await lineWidth('[data-forge-check-item]')
  expect(checkLine).toBeGreaterThan(200)
  expect(await lineWidth('[data-forge-review-rerun]')).toBe(checkLine)
  expect(await lineWidth('[data-forge-review-request]')).toBe(checkLine)

  // The automatic merge: on for the head the page shows, then the state with its cancellation.
  await detail.getByRole('button', { name: '自动合并', exact: true }).click()
  await page.getByRole('menu').getByText('满足合并条件后，将 #7 合并到 main', { exact: true }).waitFor()
  await page.getByRole('menuitem', { name: '启用自动合并', exact: true }).click()
  const enabled = detail.getByRole('button', { name: '已启用自动合并', exact: true })
  await enabled.waitFor()
  await enabled.click()
  await page.getByRole('menu').getByText(/由 lin 启用/).waitFor()
  await page.getByRole('menuitem', { name: '取消自动合并', exact: true }).click()
  await detail.getByRole('button', { name: '自动合并', exact: true }).waitFor()
  const mutations = (await readFile(join(root, 'mutations.jsonl'), 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  expect(mutations).toEqual([
    { field: 'enablePullRequestAutoMerge', variables: { input: { pullRequestId: 'pull-7', mergeMethod: 'SQUASH', expectedHeadOid: HEAD7 } } },
    { field: 'disablePullRequestAutoMerge', variables: { input: { pullRequestId: 'pull-7' } } },
  ])

  // A narrow detail folds the three link actions into the menu and keeps the merge action beside it on one row.
  await page.setViewportSize({ width: 700, height: 900 })
  await more.waitFor()
  expect(await links.isVisible()).toBe(false)
  // The sidebar leaves the page a frame after the window narrows; until then the detail is narrower and its bar has two rows.
  await expect.poll(async () => (await detail.locator('header > div').first().boundingBox())?.height).toBe(32)
  await more.click()
  expect(await page.getByRole('menu').getByRole('menuitem').allTextContents()).toEqual(['在 GitHub 中打开', '复制变更请求链接', '刷新'])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('folds the detail header of a phone-sized Code review page once the changes scroll, and by its button, and never beside the list', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-fold', 'normal', {
    lists: { 'review-requested': [7], 'authored': [], 'involved': [] },
  })
  // The merge action takes a second bar row at phone width.
  await writeFile(join(root, 'overview.json'), JSON.stringify({ viewerPermission: 'WRITE', autoMergeAllowed: true }))
  // 120 changed lines, so the file list scrolls in either window.
  await writeFile(join(root, 'pr-7.diff'), ['diff --git a/src/long.ts b/src/long.ts', 'index 1111111..2222222 100644',
    '--- a/src/long.ts', '+++ b/src/long.ts', '@@ -1,120 +1,120 @@',
    ...Array.from({ length: 120 }, (_, index) => `-export const value${index} = ${index}\n+export const value${index} = ${index + 1}`), ''].join('\n'))
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '代码评审', exact: true }).click()
  await page.locator(`[data-forge-review-item="${PULL}"]`).click()
  const detail = page.locator(`[data-forge-review-detail="${PULL}"]`)
  const title = detail.getByRole('heading', { level: 1, name: 'Add the pull request panel' })
  await title.waitFor()
  const fold = detail.locator('[data-forge-review-header-fold]')
  const merge = detail.getByRole('button', { name: '自动合并', exact: true })
  const files = detail.locator('[data-forge-changes-scroll]')
  const headerHeight = async (): Promise<number | undefined> => (await detail.locator('header').boundingBox())?.height
  const scrollFiles = async (top: number): Promise<void> => {
    await files.evaluate((list, value) => { list.scrollTop = value }, top)
    // Scroll events are delivered in a rendering update before its animation frames. Wait for that update so the next
    // call is a new scroll event instead of coalescing with this position into one reference.
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })
    }))
  }
  await detail.getByRole('tab', { name: /^变更/ }).click()
  await detail.locator('[data-forge-diff-file="src/long.ts"]').waitFor()

  // Beside the list the header has no fold button, and scrolled changes leave it as it is.
  const wide = await headerHeight()
  expect(await fold.isVisible()).toBe(false)
  await scrollFiles(300)
  await expect.poll(async () => await files.evaluate(list => list.scrollTop)).toBe(300)
  expect(await title.isVisible()).toBe(true)
  expect(await merge.isVisible()).toBe(true)
  expect(await headerHeight()).toBe(wide)

  // One column at phone size: the scrolled changes show under the bar's first row and the tabs alone.
  await page.setViewportSize({ width: 390, height: 700 })
  await fold.waitFor()
  await expect.poll(async () => await title.isVisible()).toBe(false)
  expect(await merge.isVisible()).toBe(false)
  expect(await fold.getAttribute('aria-label')).toBe('展开标题')
  expect(await fold.getAttribute('aria-expanded')).toBe('false')
  await expect.poll(headerHeight).toBeLessThan(100)
  const folded = await headerHeight()
  expect(await detail.getByRole('tab', { name: /^变更/ }).isVisible()).toBe(true)
  // A bar this narrow draws Back to list as its icon, without the page's name.
  expect(await detail.getByRole('button', { name: '返回列表', exact: true }).isVisible()).toBe(true)

  // Scrolling within the list keeps it folded; back at the top the title, the author line, and the merge action return.
  await scrollFiles(120)
  await expect.poll(async () => await files.evaluate(list => list.scrollTop)).toBe(120)
  expect(await title.isVisible()).toBe(false)
  await scrollFiles(0)
  await expect.poll(async () => await title.isVisible()).toBe(true)
  expect(await merge.isVisible()).toBe(true)
  expect(await fold.getAttribute('aria-label')).toBe('收起标题')
  // The second bar row, one title line, and the author line are back: 40px, 40px, and at least 20px.
  await expect.poll(headerHeight).toBeGreaterThan((folded ?? 0) + 90)

  // The button folds a header at its top and unfolds it again; a short scroll does not fold it, a longer one does.
  await fold.click()
  await expect.poll(async () => await title.isVisible()).toBe(false)
  await expect.poll(headerHeight).toBe(folded)
  await fold.click()
  await expect.poll(async () => await title.isVisible()).toBe(true)
  await scrollFiles(40)
  await expect.poll(async () => await files.evaluate(list => list.scrollTop)).toBe(40)
  expect(await title.isVisible()).toBe(true)
  await scrollFiles(160)
  await expect.poll(async () => await title.isVisible()).toBe(false)

  // The summary draws from its top, so its header is whole again. Left while scrolled, it takes the panel back to its
  // top; that scroll is not the changes' own, and they keep their place and their fold.
  await detail.getByRole('tab', { name: '概要', exact: true }).click()
  await expect.poll(async () => await title.isVisible()).toBe(true)
  const panel = detail.getByRole('tabpanel')
  // A shorter window, so the summary of this small pull request overflows its panel and can scroll.
  await page.setViewportSize({ width: 390, height: 480 })
  await expect.poll(async () => await panel.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0)
  await panel.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect.poll(async () => await panel.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await detail.getByRole('tab', { name: /^变更/ }).click()
  await expect.poll(async () => await panel.evaluate(element => element.scrollTop)).toBe(0)
  // Two frames, so the panel's scroll event has been delivered before the fold is read. The title leaves the page
  // when the fold's transition ends.
  await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) })
  expect(await fold.getAttribute('aria-expanded')).toBe('false')
  await expect.poll(async () => await title.isVisible()).toBe(false)
  expect(await files.evaluate(list => list.scrollTop)).toBe(160)

  // With its one file collapsed the list fits its box and is back at its top: the header the scrolling folded returns.
  await detail.getByRole('button', { name: '收起 long.ts', exact: true }).click()
  await expect.poll(async () => await files.evaluate(list => list.scrollTop)).toBe(0)
  await expect.poll(async () => await title.isVisible()).toBe(true)
  expect(await fold.getAttribute('aria-expanded')).toBe('true')
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('docks the status beside a wide summary, opens it over a narrow one, marks its button with the worst of merge, checks, and review, and empties the search after a pasted link', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-status', 'normal', {
    lists: { 'review-requested': [7], 'authored': [9], 'involved': [7, 9] },
  })
  // Pull request 7 passed its checks, conflicts with its base, and waits for one requested reviewer, on whom the code host has no
  // decision yet.
  const waiting = {
    viewerPermission: 'WRITE', checksState: 'SUCCESS', reviewDecision: null,
    checks: { pageInfo: OVERVIEW.checks.pageInfo, nodes: OVERVIEW.checks.nodes.filter(node => 'conclusion' in node && node.conclusion === 'SUCCESS') },
    reviewRequests: { totalCount: 1, nodes: [{ asCodeOwner: false, requestedReviewer: { __typename: 'User', login: 'lin-reviewer', avatarUrl: null } }] },
  }
  await writeFile(join(root, 'overview.json'), JSON.stringify({ ...waiting, mergeable: 'CONFLICTING' }))
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '代码评审', exact: true }).click()
  await page.locator(`[data-forge-review-item="${PULL}"]`).first().click()
  const detail = page.locator(`[data-forge-review-detail="${PULL}"]`)
  await detail.getByRole('heading', { level: 1, name: 'Add the pull request panel' }).waitFor()
  const toggle = detail.locator('[data-forge-review-status-toggle]')
  const column = detail.getByRole('complementary', { name: '状态', exact: true })
  const floating = detail.getByRole('group', { name: '状态', exact: true })
  const description = detail.getByRole('region', { name: '描述', exact: true })
  const rect = async (locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> => {
    const box = await locator.boundingBox()
    if (box === null) throw new Error('the element has no box')
    return box
  }
  const mode = async (): Promise<(string | null)[]> =>
    [await toggle.getAttribute('data-forge-review-status-toggle'), await toggle.getAttribute('aria-expanded')]

  // A wide detail docks the status in a column to the right of the description; the Status button ends the tab row.
  await column.waitFor()
  expect(await mode()).toEqual(['docked', 'true'])
  const docked = { description: await rect(description), column: await rect(column), tabs: await rect(detail.getByRole('tablist')), toggle: await rect(toggle) }
  expect(docked.column.x).toBeGreaterThanOrEqual(docked.description.x + docked.description.width)
  expect(Math.abs(docked.toggle.y + docked.toggle.height / 2 - (docked.tabs.y + docked.tabs.height / 2))).toBeLessThanOrEqual(2)
  expect(docked.toggle.x + docked.toggle.width).toBeGreaterThan(docked.column.x)
  // The button's mark is the worst of the three blocks: the checks passed, and the conflict, which the column's first block states,
  // fails it.
  const mark = async (): Promise<string | null> => await toggle.locator('[data-forge-check]').getAttribute('data-forge-check')
  expect(await mark()).toBe('failure')
  expect(await column.locator('> *').first().getAttribute('data-forge-review-merge')).toBe('')
  expect(await column.locator('[data-forge-review-merge]').innerText()).toContain('与 main 有冲突')
  expect(await column.locator('[data-forge-review-checks] h3').innerText()).toContain('全部通过')
  expect(await detail.locator('header').innerText()).not.toContain('冲突')
  // The reviewers' heading names whom the request waits for.
  expect(await column.locator('[data-forge-review-reviewers] h3').textContent()).toBe('评审等待 lin-reviewer')

  // A short window bounds the docked column by the tab panel, and the column scrolls its own blocks.
  await page.setViewportSize({ width: 1440, height: 420 })
  await expect.poll(async () => await column.evaluate((element) => {
    const panel = element.closest('[role="tabpanel"]')!.getBoundingClientRect()
    return [element.getBoundingClientRect().bottom <= panel.bottom, element.scrollHeight > element.clientHeight]
  })).toEqual([true, true])
  await page.setViewportSize({ width: 1440, height: 900 })

  // Folded from the button, the column leaves its width to the description; the button brings it back.
  await toggle.click()
  await column.waitFor({ state: 'detached' })
  expect(await mode()).toEqual(['docked', 'false'])
  expect((await rect(description)).width).toBeGreaterThan(docked.description.width + docked.column.width)
  await toggle.click()
  await column.waitFor()

  // A detail narrower than the column needs draws no column: the description takes the width and the button opens the status over it.
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect.poll(mode).toEqual(['floating', 'false'])
  expect(await column.count()).toBe(0)
  const narrow = await rect(description)
  expect(narrow.width).toBeGreaterThan(500)
  await toggle.click()
  await floating.waitFor()
  expect(await mode()).toEqual(['floating', 'true'])
  const over = { panel: await rect(floating), detail: await rect(detail), toggle: await rect(toggle) }
  expect(over.panel.y).toBeGreaterThanOrEqual(over.toggle.y + over.toggle.height)
  expect(over.panel.x + over.panel.width).toBeLessThanOrEqual(over.detail.x + over.detail.width)
  expect(over.panel.y + over.panel.height).toBeLessThanOrEqual(over.detail.y + over.detail.height)
  expect((await rect(description)).width).toBe(narrow.width)
  expect(await floating.evaluate(panel => panel === document.activeElement)).toBe(true)
  // Escape closes it with the focus back on its button; so does a press on the page beside it.
  await page.keyboard.press('Escape')
  await floating.waitFor({ state: 'detached' })
  expect(await toggle.evaluate(button => button === document.activeElement)).toBe(true)
  await toggle.click()
  await floating.waitFor()
  await detail.getByRole('heading', { level: 1 }).click()
  await floating.waitFor({ state: 'detached' })

  // Widening the detail under the open panel docks the column, and the focus the panel held goes to the Status button.
  await toggle.click()
  await floating.waitFor()
  await page.setViewportSize({ width: 1440, height: 900 })
  await column.waitFor()
  expect(await floating.count()).toBe(0)
  expect(await toggle.evaluate(button => button === document.activeElement)).toBe(true)

  // Another tab opens the status, the conflict first, from the same button, whatever the width.
  await detail.getByRole('tab', { name: /^变更/ }).click()
  await detail.locator('[data-forge-changes="change"]').waitFor()
  expect(await mode()).toEqual(['floating', 'false'])
  await toggle.click()
  await floating.locator('[data-forge-review-checks]').waitFor()
  expect(await floating.locator('> *').first().innerText()).toContain('与 main 有冲突')
  await page.keyboard.press('Escape')
  await floating.waitFor({ state: 'detached' })
  // Without the conflict, the review that is still awaited keeps the mark from the checks' success.
  await writeFile(join(root, 'overview.json'), JSON.stringify(waiting))
  await detail.getByRole('button', { name: '刷新', exact: true }).click()
  await expect.poll(mark).toBe('pending')

  // A pasted link opens its pull request and leaves the search box, so the lists show again.
  const list = page.locator('[data-forge-review-list]')
  const search = list.getByRole('textbox')
  await search.fill(DRAFT)
  await search.press('Enter')
  await page.locator(`[data-forge-review-detail="${DRAFT}"]`).getByRole('heading', { level: 1 }).waitFor()
  expect(await search.inputValue()).toBe('')
  expect(await list.locator('[data-forge-review-item]').count()).toBeGreaterThan(0)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('changes a pull request\'s state from the state chip of the review page: ready, draft again, closed after a confirmation, and reopened', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-state', 'normal', {
    lists: { 'review-requested': [7], 'authored': [9], 'involved': [7, 9] },
  })
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '代码评审', exact: true }).click()

  // Pull request 7 gives the viewer no right to change its state, so its chip only names the state.
  await page.locator(`[data-forge-review-item="${PULL}"]`).first().click()
  const plain = page.locator(`[data-forge-review-detail="${PULL}"]`)
  await plain.getByRole('heading', { level: 1, name: 'Add the pull request panel' }).waitFor()
  expect(await plain.locator('[data-forge-review-state]').count()).toBe(0)
  expect(await plain.locator('header').getByText('开放', { exact: true }).isVisible()).toBe(true)

  // Pull request 9 is the viewer's to change: a draft at first.
  await page.locator(`[data-forge-review-item="${DRAFT}"]`).first().click()
  const detail = page.locator(`[data-forge-review-detail="${DRAFT}"]`)
  const chip = detail.locator('[data-forge-review-state]')
  const menu = page.getByRole('menu')
  const state = async (): Promise<string> => (await chip.innerText()).trim()
  const choose = async (name: string): Promise<void> => {
    await chip.click()
    await menu.getByRole('menuitem', { name, exact: true }).click()
  }
  await chip.waitFor()
  expect(await state()).toBe('草稿')
  await chip.click()
  // The chip and the rows of its menu name a state with the same word.
  expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(['草稿', '开放', '关闭'])
  await page.keyboard.press('Escape')

  await choose('开放')
  await expect.poll(state).toBe('开放')
  await choose('草稿')
  await expect.poll(state).toBe('草稿')
  // Closing waits for the confirming row.
  await choose('关闭')
  await menu.getByRole('menuitem', { name: '确认关闭 #9', exact: true }).waitFor()
  expect(await state()).toBe('草稿')
  await menu.getByRole('menuitem', { name: '确认关闭 #9', exact: true }).click()
  await expect.poll(state).toBe('关闭')
  // A closed pull request can only be opened again, and it comes back as the draft it was.
  await chip.click()
  expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(['开放', '关闭'])
  await menu.getByRole('menuitem', { name: '开放', exact: true }).click()
  await expect.poll(state).toBe('草稿')

  const calls = (await readFile(join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
  expect(calls.filter(call => call[0] === 'pr' && call[1] !== 'view')).toEqual([
    ['pr', 'ready', '9', '--repo', 'github.com/octo/demo'],
    ['pr', 'ready', '--undo', '9', '--repo', 'github.com/octo/demo'],
    ['pr', 'close', '9', '--repo', 'github.com/octo/demo'],
    ['pr', 'reopen', '9', '--repo', 'github.com/octo/demo'],
  ])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('adds a host on the GitLab row of the Plugins page, which the provider serves without a restart', async () => {
  const { scaffold, page, tripwire } = await launchPanel('web-e2e-forge-hosts')
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  const merge = 'https://gitlab.example.test/group/app/-/merge_requests/3'
  expect(scaffold.ctx.forge.changeRequestFromUrl(merge)).toBeUndefined()
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
  await page.locator('[data-plugin-panel]').getByText('变更请求与工作树', { exact: true }).first().click()
  await page.getByRole('button', { name: '配置 GitLab 变更请求', exact: true }).click()
  const hosts = page.getByRole('list', { name: '主机', exact: true })
  await hosts.locator('[data-forge-host="gitlab.com"]').waitFor()
  const input = page.getByRole('textbox', { name: '要添加的主机', exact: true })

  // The GitHub row serves github.com, and a host has one provider.
  await input.fill('github.com')
  await input.press('Enter')
  await page.getByRole('alert').filter({ hasText: 'github.com 已由 GitHub 组件使用' }).waitFor()
  expect(await hosts.getByRole('listitem').count()).toBe(1)

  await input.fill(merge)
  await input.press('Enter')
  const added = hosts.locator('[data-forge-host="gitlab.example.test"]')
  const unsaved = added.getByText('未保存', { exact: true })
  await unsaved.waitFor()
  expect(scaffold.ctx.forge.changeRequestFromUrl(merge)).toBeUndefined()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  // The sign-in state that takes the mark's place depends on whether the machine has a GitLab CLI, so only the mark's removal is expected.
  await unsaved.waitFor({ state: 'detached' })

  expect(scaffold.ctx.forge.changeRequestFromUrl(merge)).toEqual({
    repository: { forge: 'gitlab', host: 'gitlab.example.test', owner: 'group', name: 'app' }, number: 3,
  })
  expect(scaffold.ctx.forge.changeRequestFromUrl('https://gitlab.com/group/app/-/merge_requests/3')).toBeDefined()
  expect(scaffold.ctx.forge.changeRequestFromUrl(PULL)).toBeDefined()
  expect(await readFile(scaffold.ctx.settings.documentPath, 'utf8')).toMatch(/- id: forge-gitlab\n(?: .*\n)* +hosts:\n +- gitlab\.com\n +- gitlab\.example\.test\n/)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('lists a host the GitLab CLI is signed in to on the GitLab row of the Plugins page and serves it without a save', async () => {
  const { scaffold, page, tripwire } = await launchPanel('web-e2e-forge-signed-in-hosts', 'normal', { glab: true, signedIn: ['gitlab.example.test'] })
  // The scaffold expects its recorded model call to be consumed, so the borrowed conversation runs first.
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  const merge = 'https://gitlab.example.test/group/app/-/merge_requests/3'
  await expect.poll(() => scaffold.ctx.forge.changeRequestFromUrl(merge)).toEqual({
    repository: { forge: 'gitlab', host: 'gitlab.example.test', owner: 'group', name: 'app' }, number: 3,
  })
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
  await page.locator('[data-plugin-panel]').getByText('变更请求与工作树', { exact: true }).first().click()
  await page.getByRole('button', { name: '配置 GitLab 变更请求', exact: true }).click()
  const hosts = page.getByRole('list', { name: '主机', exact: true })
  const signedIn = hosts.locator('[data-forge-host="gitlab.example.test"]')

  // The double answers the sign-in read of every host.
  await signedIn.locator('[data-state="ready"]').waitFor()
  expect(await hosts.getByRole('listitem').evaluateAll(rows => rows.map(row => row.getAttribute('data-forge-host')))).toEqual(['gitlab.com', 'gitlab.example.test'])
  const remove = signedIn.getByRole('button', { name: '移除 gitlab.example.test', exact: true })
  expect(await remove.getAttribute('aria-disabled')).toBe('true')
  await remove.hover()
  await page.getByRole('tooltip').filter({ hasText: '已用 glab 登录，自动加入。在终端退出登录后会从这里移除。' }).waitFor()
  // The button refuses the click, which Playwright would otherwise wait out.
  await remove.click({ force: true })
  expect(await signedIn.count()).toBe(1)
  expect(await page.getByRole('button', { name: '保存', exact: true }).isDisabled()).toBe(true)

  expect(await readFile(scaffold.ctx.settings.documentPath, 'utf8').catch(() => '')).not.toContain('gitlab.example.test')
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

/**
 * Expect the panel to show PR 7, which the model viewed by number without its URL in the output, and the lookup that resolved it.
 * @param launch - the panel launched for a reference scenario.
 * @param sessionId - Session whose binding records are read.
 */
async function expectNumberedReference({ scaffold, page, project, tripwire }: PanelLaunch, sessionId: SessionId): Promise<void> {
  await showSessionPanel(page)
  const change = page.locator(`[data-forge-change="${PULL}"]`)
  await change.locator('[data-forge-opens]').filter({ hasText: 'Add the pull request panel' }).waitFor({ timeout: 20_000 })
  await change.getByText('等待评审', { exact: true }).waitFor()
  await compareOrRefreshGolden(join(EXPECTED, 'reference.expected.md'),
    await captureStableAria(page, `[data-forge-change="${PULL}"]`, scaffold.workspaceCwd), MODE)
  await expect.poll(async () => {
    await scaffold.ctx.sessionPersistence.flush()
    const boundEvents = await readPersistedEvents(scaffold, sessionId)
    return boundEvents.flatMap((event) => {
      const record = pluginRecordOf(event)
      return record?.type === 'plugin:forge-session/binding' ? [record.data] : []
    })
  }).toEqual([{ action: 'reference', url: PULL }])
  const calls = (await readFile(join(project, '.fixture-bin', 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
  expect(calls).toContainEqual(['pr', 'view', '7', '--repo', 'octo/demo', '--json', 'url', '--jq', '.url'])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
}

it.skipIf(MODE === 'record')('automatically shows a numbered PR when gh JSON omits its URL', async () => {
  const launch = await launchPanel('web-e2e-forge-numbered-reference', 'reference')
  const { settled } = await sendPrompt(launch.page, launch.scaffold)
  const sessionId = await settled
  const events = await readPersistedEvents(launch.scaffold, sessionId)
  const request = events.find(event => event.type === 'request/header')
  expect(request?.data.header.tools?.filter(tool => tool.name === 'enter_worktree')).toHaveLength(1)
  const toolOutput = events.flatMap(event => event.type === 'tool/result'
    ? event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []).join('\n')
  expect(toolOutput).toContain('Add the pull request panel')
  await expectNumberedReference(launch, sessionId)
})

it.skipIf(MODE === 'record')('automatically shows a numbered PR that a PTC program views when gh JSON omits its URL', async () => {
  const launch = await launchPanel('web-e2e-forge-ptc-reference', 'ptc-reference')
  const { settled } = await sendPrompt(launch.page, launch.scaffold)
  const sessionId = await settled
  const events = await readPersistedEvents(launch.scaffold, sessionId)
  expect(events.find(event => event.type === 'request/header')?.data.header.tools?.map(tool => tool.name)).toEqual(['run_code'])
  expect(events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])).toEqual(['run_code'])
  const dispatches = events.flatMap(event => event.type === 'tool/ptc-dispatch' ? [event.data] : [])
  expect(dispatches.map(dispatch => [dispatch.name, dispatch.isError])).toEqual([['bash', false]])
  expect(dispatches[0]?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')).toContain('Add the pull request panel')
  await expectNumberedReference(launch, sessionId)
})

it.skipIf(MODE === 'record')('starts a Session in a worktree before its first message, follows its change request, and restores the removed worktree', async () => {
  const { scaffold, page, root, project, tripwire } = await requestReleaseWorktree('web-e2e-forge-panel', true)
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  await page.locator('[data-forge-creation]').waitFor({ state: 'detached' })
  await page.locator('[data-forge-worktree]').waitFor({ state: 'detached' })

  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('The worktree Session must stay loaded')
  const directory = scaffold.ctx.workingDirectory.get(session)
  const branch = basename(directory)
  expect(directory).toBe(join(project, '.agents', 'worktrees', branch))
  expect(branch).toMatch(new RegExp(`^dsh-${sessionId.slice('session-'.length, 'session-'.length + 8)}-[0-9a-f]{4}$`))
  expect(await git(directory, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch)
  const baseCommit = await git(project, 'rev-parse', 'release')
  expect(await git(directory, 'rev-parse', 'HEAD')).toBe(baseCommit)
  const events = await readPersistedEvents(scaffold, sessionId)
  expect(worktreeRecords(events)).toEqual([
    { action: 'request', from: 'refs/heads/main' },
    { action: 'request', from: 'refs/heads/release' },
    { created: { path: directory, branch, baseCommit, repositoryRoot: project } },
  ])
  // The worktree existed before the turn, so the first model request carried its directory notice.
  const created = events.findIndex((event) => {
    const record = pluginRecordOf(event)
    return record?.type === 'plugin:worktree/created'
  })
  const turn = events.findIndex(event => event.type === 'turn/start')
  const notice = events.findIndex(event => event.type === 'user/message' && event.data.source.kind === 'working-directory')
  expect(created).toBeLessThan(turn)
  expect(notice).toBeGreaterThan(turn)
  expect(notice).toBeLessThan(events.findIndex(event => event.type === 'assistant/message'))

  // A change request bound the way a `gh pr create` result binds one.
  // The panel docked beside the conversation above; the Session row reports the change request with it hidden.
  await dismissSessionPanel(page)
  scaffold.ctx.forgeSession.track(session, PULL)
  expect(await sessionPanelToggle(page).getAttribute('aria-expanded')).toBe('false')

  // The Session row marks only its change request's state; its hover card names the worktree and the change request.
  const row = page.locator(`[data-row-key="session:${sessionId}"]`)
  await row.getByRole('img', { name: '变更请求状态：需要处理 · 检查失败', exact: true }).waitFor({ timeout: 20_000 })
  // A fresh page cannot retain the previous browser source's status values.
  await page.goto('about:blank')
  await expect.poll(() => scaffold.ctx.storageDomain.get('forge_panel_change_requests')).toBeUndefined()
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await row.getByRole('img', { name: '变更请求状态：需要处理 · 检查失败', exact: true }).waitFor({ timeout: 20_000 })
  await row.hover()
  const rowHover = page.locator('[data-forge-session-hover]')
  await rowHover.getByText('#7 Add the pull request panel', { exact: true }).waitFor({ timeout: 20_000 })
  // The worktree surfaces and the forge panel each add their own lines to the card, the worktree's first.
  await compareOrRefreshGolden(join(EXPECTED, 'session-row-hover-worktree.expected.md'),
    await captureStableAria(page, '[data-forge-session-hover-worktree]', scaffold.workspaceCwd, { replacements: [[branch, 'dsh-{{worktree}}']] }),
    MODE)
  await compareOrRefreshGolden(join(EXPECTED, 'session-row-hover.expected.md'),
    await captureStableAria(page, '[data-forge-session-hover]', scaffold.workspaceCwd), MODE)
  expect(await page.locator('[data-forge-session-hover-worktree], [data-forge-session-hover]').evaluateAll(sections =>
    sections.map(section => section.hasAttribute('data-forge-session-hover-worktree') ? 'worktree' : 'change requests')))
    .toEqual(['worktree', 'change requests'])
  await page.mouse.move(0, 0)
  await rowHover.waitFor({ state: 'detached' })
  // The card showed the worktree lines, so the list holds the worktree summary while the row carries no mark for it.
  expect(await row.getByRole('img').evaluateAll(marks => marks.map(mark => mark.getAttribute('aria-label'))))
    .toEqual(['变更请求状态：需要处理 · 检查失败'])
  // The Host's sign-in probe has answered once the panel state names a readiness, so a later probe would come from showing the panel.
  for await (const state of scaffold.ctx.forgePanel.follow(session, AbortSignal.timeout(20_000))) if (state.readiness !== null) break
  const probes = (await readFile(join(root, 'calls.jsonl'), 'utf8')).split('\n').filter(line => line.startsWith('["auth"')).length
  const panel = await showSessionPanel(page)
  const checkout = panel.locator('[data-forge-checkout]')
  const checkoutName = checkout.getByText(branch, { exact: true })
  await checkoutName.waitFor({ timeout: 20_000 })
  await checkout.getByText('工作树 · 基于 release', { exact: true }).waitFor()
  // The folder row keeps naming the folder the Session was created in, while the checkout row names the worktree.
  const mainFolder = panel.locator('[data-session-panel-project]')
  expect(await mainFolder.count()).toBe(1)
  expect(await mainFolder.getByText(basename(project), { exact: true }).count()).toBe(1)
  expect(await mainFolder.getByText(abbreviateHomePath(dirname(project), homedir()), { exact: true }).count()).toBe(1)
  expect(await mainFolder.getByText(branch, { exact: true }).count()).toBe(0)
  await checkoutName.hover()
  await page.getByRole('tooltip').filter({ hasText: `工作树（基于 release）：${abbreviateHomePath(directory, homedir())}` }).waitFor()
  await page.mouse.move(0, 0)
  const change = panel.locator(`[data-forge-change="${PULL}"]`)
  const title = change.locator('[data-forge-opens]').filter({ hasText: 'Add the pull request panel' })
  await title.waitFor({ timeout: 20_000 })
  // The only open change request starts expanded.
  await change.getByText('等待评审', { exact: true }).waitFor()
  // The random branch suffix can read as a duration, so the branch is replaced before the capture normalizes durations.
  await compareOrRefreshGolden(join(EXPECTED, 'panel.expected.md'),
    await captureStableAria(page, '[data-session-panel]', scaffold.workspaceCwd, {
      replacements: [[branch, 'dsh-{{worktree}}'], [abbreviateHomePath(scaffold.workspaceCwd, homedir()), '{{cwd}}']],
    }), MODE)
  const beforeChecks = (await readFile(join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
  expect((await ghRequests(root)).some(request => request.variables.id === 'rollup-7')).toBe(false)
  // Showing the panel revisited it on the Host, which probes sign-in again only while the host is not ready.
  expect(beforeChecks.filter(args => args[0] === 'auth')).toHaveLength(probes)
  const checksRow = change.getByRole('button', { name: /^检查/ })
  await checksRow.click()
  const checks = page.getByRole('menu')
  // Failed checks are listed with the rerun; passed ones wait behind a toggle.
  await expect.poll(() => checks.getByRole('menuitem').allTextContents())
    .toEqual(['重跑失败项', expect.stringMatching(/^test/), '显示其余 1 项（通过、跳过）'])
  expect((await ghRequests(root)).filter(request => request.variables.id === 'rollup-7')).toHaveLength(1)
  await page.keyboard.press('Escape')
  await checks.waitFor({ state: 'detached' })
  expect(await checksRow.getAttribute('aria-expanded')).toBe('false')

  const bindings = async () => (await readPersistedEvents(scaffold, sessionId)).flatMap((event) => {
    const record = pluginRecordOf(event)
    return record?.type === 'plugin:forge-session/binding' ? [record.data] : []
  })
  await chooseCardAction(page, change, '#7', '从本会话移除')
  await change.waitFor({ state: 'detached' })
  await panel.locator('[data-session-panel-section="change-requests"]').waitFor({ state: 'hidden' })
  await page.getByRole('alert').filter({ hasText: '已从本会话移除 #7' }).getByRole('button', { name: '撤销', exact: true }).click()
  await showSessionPanel(page)
  await title.waitFor({ timeout: 20_000 })
  await expect.poll(bindings).toEqual([{ action: 'track', url: PULL }, { action: 'dismiss', url: PULL }, { action: 'track', url: PULL }])

  const calls = (await readFile(join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
  expect(calls).toContainEqual(['auth', 'status', '--hostname', 'github.com'])
  expect(calls.some(args => args[0] === 'api' && args[1] === 'graphql' && args.includes('--hostname'))).toBe(true)
  await hideSessionPanel(page)

  // Removing the worktree outside the Session holds the next message in the inbox until the worktree is restored.
  await git(project, 'worktree', 'remove', '--force', directory)
  const composer = page.locator('[data-composer-input]').first()
  await writeComposerDraft(page, composer, FOLLOW_UP)
  const accepted = page.waitForResponse('**/api/session/prompt')
  await composer.press('Enter')
  const envelope = await (await accepted).json() as { readonly result: unknown }
  expect(envelope.result).toMatchObject({ ok: true })
  const missing = page.locator('[data-forge-missing]')
  await missing.getByText(`可以在原位置恢复分支 ${branch} 的工作树。删除前未提交的修改无法恢复`, { exact: true }).waitFor()
  await missing.getByText('恢复工作树或在项目目录继续后，消息会接着发送', { exact: true }).waitFor()
  await showSessionPanel(page)
  await expect.poll(() => checkout.getAttribute('data-missing')).toBe('')
  const turns = async (): Promise<number> => (await readPersistedEvents(scaffold, sessionId)).filter(event => event.type === 'turn/start').length
  expect(await turns()).toBe(1)
  await missing.getByRole('button', { name: '恢复工作树', exact: true }).click()
  await missing.waitFor({ state: 'detached', timeout: 20_000 })
  await page.getByRole('alert').filter({ hasText: '工作树已恢复' }).waitFor()
  expect(await git(directory, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch)
  expect(await git(directory, 'rev-parse', 'HEAD')).toBe(baseCommit)
  await showSessionPanel(page)
  await expect.poll(() => checkout.getAttribute('data-missing')).toBeNull()
  // The waiting message goes on in the restored worktree.
  await page.getByText(FOLLOW_UP_REPLY, { exact: true }).waitFor({ timeout: 20_000 })
  expect(await turns()).toBe(2)
  expect(scaffold.ctx.workingDirectory.get(session)).toBe(directory)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('sends the message that waited for a moved worktree once the worktree is back in place, without a restoration', async () => {
  const { scaffold, page, tripwire } = await requestReleaseWorktree('web-e2e-forge-panel-returned', true)
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('The worktree Session must stay loaded')
  const directory = scaffold.ctx.workingDirectory.get(session)
  const turns = async (): Promise<number> => (await readPersistedEvents(scaffold, sessionId)).filter(event => event.type === 'turn/start').length

  // Moved away outside the Session, as a rename in a file manager does, the worktree holds the next message.
  await rename(directory, `${directory}-away`)
  const composer = page.locator('[data-composer-input]').first()
  await writeComposerDraft(page, composer, FOLLOW_UP)
  await composer.press('Enter')
  const missing = page.locator('[data-forge-missing]')
  await missing.getByText('恢复工作树或在项目目录继续后，消息会接着发送', { exact: true }).waitFor()
  expect(await turns()).toBe(1)

  // Back in place, it needs no restoration: the next check of the shown panel lets the message go on. The panel
  // revisits a Session at most once in ten seconds, so the window regains focus until a revisit has run.
  await rename(`${directory}-away`, directory)
  await showSessionPanel(page)
  await expect.poll(async () => {
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    return await missing.count()
  }, { timeout: 30_000, interval: 500 }).toBe(0)
  await page.getByText(FOLLOW_UP_REPLY, { exact: true }).waitFor({ timeout: 20_000 })
  expect(await turns()).toBe(2)
  expect(scaffold.ctx.workingDirectory.get(session)).toBe(directory)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('creates the requested worktree for the first message, not for the notice an access mode change queues before it', async () => {
  const { scaffold, page, project, tripwire } = await requestReleaseWorktree('web-e2e-forge-panel-access-mode')
  await page.locator('button[aria-label^="访问模式"]').first().click()
  await page.getByRole('menuitem', { name: '完全权限', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: '确认启用完全权限？' })
  await confirmation.getByRole('checkbox', { name: '我已了解风险，并愿意继续' }).check()
  await confirmation.getByRole('button', { name: '启用完全权限' }).click()
  await page.locator('button[aria-label="访问模式，当前：完全权限"]').waitFor()
  // The switch queues its approval notice for the next step, which opens no turn. A hold would run as maintenance of
  // the Agent until the worktree exists, and the Session would then work in it.
  const noticed = () => scaffold.ctx.agents.list()
    .find(candidate => candidate.inbox.nextStep.some(message => message.source.kind === 'user-approval'))
  await expect.poll(() => noticed() !== undefined).toBe(true)
  const agent = noticed()
  if (agent === undefined) throw new Error('The access mode change must queue its notice')
  await agent.runMaintenance(() => Promise.resolve())
  expect(scaffold.ctx.workingDirectory.get(agent.session)).toBe(project)

  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  expect(sessionId).toBe(agent.session.id)

  // The prompt opens the first turn, and its hold creates the worktree.
  const events = await readPersistedEvents(scaffold, sessionId)
  const queued = (target: 'next-step' | 'next-turn', kind: string): number => events.findIndex(event => event.type === 'agent/inbox/spliced'
    && event.data.target === target && event.data.inserted.some(message => message.source.kind === kind))
  const created = events.findIndex(event => pluginRecordOf(event)?.type === 'plugin:worktree/created')
  expect(queued('next-step', 'user-approval')).toBeGreaterThan(-1)
  expect(queued('next-turn', 'user')).toBeGreaterThan(queued('next-step', 'user-approval'))
  expect(created).toBeGreaterThan(queued('next-turn', 'user'))
  expect(created).toBeLessThan(events.findIndex(event => event.type === 'turn/start'))
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('starts the Session in a worktree when the first message is sent right after the option is checked', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-panel-check-then-send')
  const option = page.locator('[data-forge-worktree]')
  await option.waitFor({ timeout: 20_000 })
  const [prompt] = fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))
  if (prompt === undefined) throw new Error('The borrowed scenario requires a user prompt')
  const composer = page.locator('[data-composer-input]').first()
  await writeComposerDraft(page, composer, prompt)
  const settled = scaffold.whenTurnSettled()
  // The Host's answer to the request stays away from the page until the Host has accepted the message, so the
  // message is sent after the Host recorded the request and while the option still waits for that answer.
  const recorded: PromiseWithResolvers<void> = Promise.withResolvers()
  const accepted: PromiseWithResolvers<void> = Promise.withResolvers()
  await page.route('**/api/worktreeUi/requestWorktree', async (route) => {
    const response = await route.fetch()
    recorded.resolve()
    await accepted.promise
    await route.fulfill({ response })
  }, { times: 1 })

  await option.getByRole('checkbox', { name: '新建工作树', exact: true }).check()
  await recorded.promise
  const prompted = page.waitForResponse('**/api/session/prompt')
  await composer.press('Enter')
  const envelope = await prompted
    .then(response => response.json() as Promise<{ readonly result: unknown }>)
    .finally(() => { accepted.resolve() })
  expect(envelope.result).toMatchObject({ ok: true })

  const sessionId = await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('The worktree Session must stay loaded')
  const directory = scaffold.ctx.workingDirectory.get(session)
  const branch = basename(directory)
  expect(directory).toBe(join(project, '.agents', 'worktrees', branch))
  expect(await git(directory, 'rev-parse', 'HEAD')).toBe(await git(project, 'rev-parse', 'main'))
  expect(worktreeRecords(await readPersistedEvents(scaffold, sessionId))).toEqual([
    { action: 'request', from: 'refs/heads/main' },
    { created: { path: directory, branch, baseCommit: await git(project, 'rev-parse', 'main'), repositoryRoot: project } },
  ])
  expect(await page.getByText('会话已开始，无法再改用工作树', { exact: true }).count()).toBe(0)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('keeps the first message waiting when the worktree cannot be created, tries again, and sends it without the worktree', async () => {
  const { scaffold, page, project, tripwire } = await requestReleaseWorktree('web-e2e-forge-panel-failure')
  await git(project, 'branch', '--quiet', '-D', 'release')
  const { settled } = await sendPrompt(page, scaffold)
  const card = page.locator('[data-forge-creation="failed"]')
  const failure = card.getByRole('region', { name: '创建工作树失败', exact: true })
  await failure.getByText('原因', { exact: true }).waitFor({ timeout: 20_000 })
  const attempted = await failure.getByRole('definition').first().textContent()
  expect(attempted).toMatch(/^dsh-[0-9a-f]{8}-[0-9a-f]{4}$/)
  await failure.getByText('消息会在工作树建好后发送', { exact: true }).waitFor()

  // Retry makes another attempt with a new branch name while the message keeps waiting.
  await card.getByRole('button', { name: '重试', exact: true }).click()
  await expect.poll(() => failure.getByRole('definition').first().textContent(), { timeout: 20_000 }).not.toBe(attempted)

  await card.getByRole('button', { name: '不使用工作树', exact: true }).click()
  const sessionId = await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  await card.waitFor({ state: 'detached' })

  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('The Session must stay loaded')
  expect(scaffold.ctx.workingDirectory.get(session)).toBe(project)
  const events = await readPersistedEvents(scaffold, sessionId)
  expect(worktreeRecords(events)).toEqual([
    { action: 'request', from: 'refs/heads/main' }, { action: 'request', from: 'refs/heads/release' }, { action: 'cancel' },
  ])
  expect(events.filter(event => event.type === 'turn/start')).toHaveLength(1)
  expect(events.some(event => event.type === 'user/message' && event.data.source.kind === 'working-directory')).toBe(false)
  const checkout = (await showSessionPanel(page)).locator('[data-forge-checkout]')
  const checkoutName = checkout.getByText('main', { exact: true })
  await checkoutName.waitFor({ timeout: 20_000 })
  await checkout.getByText('项目目录', { exact: true }).waitFor()
  await checkoutName.hover()
  await page.getByRole('tooltip').filter({ hasText: `项目目录：${abbreviateHomePath(project, homedir())}` }).waitFor()
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('marks a draft change request ready for review and merges it with the usual method', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-panel-merge')
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('The Session must stay loaded')

  scaffold.ctx.forgeSession.track(session, DRAFT)
  await showSessionPanel(page)
  const change = page.locator(`[data-forge-change="${DRAFT}"]`)
  await change.locator('[data-forge-opens]').filter({ hasText: 'Add the merge button' }).waitFor({ timeout: 20_000 })

  // The only open change request starts expanded, so its Merge action shows once it is ready.
  await chooseCardAction(page, change, '#9', '标记为可评审')
  await page.getByRole('alert').filter({ hasText: '已将 #9 标记为可评审' }).waitFor()
  const merge = change.getByRole('button', { name: '合并', exact: true })
  await merge.waitFor({ timeout: 20_000 })
  await merge.click()
  const menu = page.getByRole('menu')
  await menu.getByText('将 #9 合并到 main', { exact: true }).waitFor()
  await compareOrRefreshGolden(join(EXPECTED, 'merge-menu.expected.md'), await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd), MODE)
  await writeFile(join(root, 'state.json'), JSON.stringify({ ready: true, mergedAt: null, head: 'c'.repeat(40) }))
  scaffold.ctx.forge.status.refresh({ repository: { forge: 'github', host: 'github.com', owner: 'octo', name: 'demo' }, number: 9 })
  const stale = menu.getByRole('menuitem', { name: '提交已更新，请重新检查后再打开合并菜单', exact: true })
  await stale.waitFor()
  expect(await stale.isDisabled()).toBe(true)
  await compareOrRefreshGolden(join(EXPECTED, 'merge-stale.expected.md'), await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd), MODE)
  await merge.click()
  await merge.click()
  await menu.getByRole('menuitem', { name: '确认合并', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '已合并 #9' }).waitFor()
  // Merged, the change request is no longer open, so its card collapses to the merge line.
  await change.getByText(/^已合并到 main · /).waitFor({ timeout: 20_000 })

  const calls = (await readFile(join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
  expect(calls).toContainEqual(['pr', 'ready', '9', '--repo', 'github.com/octo/demo'])
  expect(calls).toContainEqual([
    'api', '--hostname', 'github.com', '--method', 'PUT', 'repos/octo/demo/pulls/9/merge', '-f', 'merge_method=squash', '-f', `sha=${'c'.repeat(40)}`,
  ])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('shows the local changes of the Session by scope and the changes of its change requests, expanding unchanged lines', async () => {
  const { scaffold, page, root, project, tripwire } = await launchPanel('web-e2e-forge-panel-changes', 'follow-up', { branch: 'feat' })
  const fixedTime = Date.parse('2026-11-18T00:00:00Z')
  await page.clock.setFixedTime(fixedTime)
  // origin/main stops at the twelve-line README; the branch adds a commit, which `topic` also has, a staged file, an edit,
  // and an untracked file.
  await writeFile(join(project, 'README.md'), Array.from({ length: 12 }, (_, index) => `line ${index + 1}\n`).join(''))
  // The branch menu lists branches by commit date, so these commits date from the released tip instead of the
  // wall clock; a resolved date keeps the same order in any later year.
  const released = await git(project, 'log', '-1', '--format=%cI', 'release')
  await commitAt(project, after(released, 60), 'commit', '--quiet', '-am', 'readme')
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await mkdir(join(project, 'src'))
  await writeFile(join(project, 'src', 'app.ts'), 'export const app = 1\n')
  await git(project, 'add', 'src/app.ts')
  await commitAt(project, after(released, 120), 'commit', '--quiet', '-m', 'app')
  await git(project, 'branch', 'topic')
  await writeFile(join(project, 'src', 'extra.ts'), 'export const extra = 1\n')
  await git(project, 'add', 'src/extra.ts')
  await writeFile(join(project, 'README.md'), Array.from({ length: 12 }, (_, index) => index === 9 ? 'line ten\n' : `line ${index + 1}\n`).join(''))
  await writeFile(join(project, 'notes.md'), 'note\n')

  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('The Session must stay loaded')
  // The New Session screen inspected the checkout before these changes, which came from outside the Session;
  // opening the panel inspects it again.
  await showSessionPanel(page)
  const card = page.locator('[data-forge-local]')
  await card.getByRole('button', { name: '本地变更 · 4 个文件，新增 4 行，删除 1 行', exact: true }).click({ timeout: 20_000 })

  const local = page.locator('[data-forge-changes="local"]')
  await local.getByRole('button', { name: '基准分支：origin/main', exact: true }).waitFor({ timeout: 20_000 })
  const files = local.locator('[data-forge-diff-file]')
  await expect.poll(() => files.evaluateAll(sections => sections.map(section => section.getAttribute('data-forge-diff-file'))), { timeout: 20_000 })
    .toEqual(['src/app.ts', 'src/extra.ts', 'README.md', 'notes.md'])
  await local.locator('[data-forge-diff-file="notes.md"]').getByText('新文件 · 未提交', { exact: true }).waitFor()
  const readme = local.locator('[data-forge-diff-file="README.md"]')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate(() => navigator.clipboard.writeText('unchanged'))
  await readme.locator('[data-forge-file-label]').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('unchanged')
  await readme.locator('[data-forge-path-spacer]').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('unchanged')
  await readme.getByRole('button', { name: '6 行未变更', exact: true }).click()
  await readme.getByText('line 1', { exact: true }).first().waitFor({ timeout: 20_000 })
  await local.getByRole('button', { name: '全部 4 个文件', exact: true }).click()
  const tree = page.getByRole('menu')
  await tree.getByRole('textbox', { name: '筛选文件…' }).fill('extra')
  await tree.getByRole('menuitem', { name: 'src/extra.ts', exact: true }).click()
  for (const [path, comment] of [['src/app.ts', '请解释这行代码'], ['src/extra.ts', '请检查这项修改']] as const) {
    const section = local.locator(`[data-forge-diff-file="${path}"]`)
    const lineNumber = section.getByRole('button', { name: '选择第 R1 行', exact: true })
    await lineNumber.hover()
    expect(await lineNumber.evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    const content = await section.locator('[data-review-code]').first().boundingBox()
    const fileBox = await section.boundingBox()
    if (content === null || fileBox === null) throw new Error('Added file must be visible')
    expect(content.x - fileBox.x).toBeLessThan(70)
    await lineNumber.click()
    expect(await section.getByRole('textbox', { name: '留下评论…' }).count()).toBe(0)
    await section.getByRole('button', { name: '添加评论', exact: true }).click()
    await section.getByRole('textbox', { name: '留下评论…' }).fill(comment)
    await section.locator('[data-forge-comment]').getByRole('button', { name: '添加到输入框', exact: true }).click()
    await section.locator('[data-forge-review-thread="agent"]').getByText(comment, { exact: true }).waitFor()
  }
  await compareOrRefreshGolden(join(EXPECTED, 'review-quotes.expected.md'),
    await captureStableAria(page, '[data-composer-input]', scaffold.workspaceCwd), MODE)
  expect((await readPersistedEvents(scaffold, sessionId)).some(event => event.type === 'user/message'
    && event.data.content.some(block => block.type === 'text' && block.text.includes('## User Comment')))).toBe(false)
  // Removing a reference card leaves its quote in the composer, and the notice's Undo puts the card back at its line.
  const extra = local.locator('[data-forge-diff-file="src/extra.ts"]')
  await extra.getByRole('button', { name: '评论 R1 的操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '移除', exact: true }).click()
  await expect.poll(() => extra.locator('[data-forge-review-thread]').count()).toBe(0)
  expect(await page.locator('[data-composer-input]').first().innerText()).toContain('请检查这项修改')
  await page.getByRole('alert').filter({ hasText: '已移除' }).getByRole('button', { name: '撤销', exact: true }).click()
  await extra.locator('[data-forge-review-thread="agent"]').getByText('请检查这项修改', { exact: true }).waitFor()
  const reviewed = scaffold.whenTurnSettled()
  await page.locator('[data-composer-input]').first().press('Enter')
  await reviewed
  await page.getByText(FOLLOW_UP_REPLY, { exact: true }).waitFor()
  const comments = (await readPersistedEvents(scaffold, sessionId)).flatMap(event => event.type === 'user/message'
    ? event.data.content.flatMap(block => block.type === 'text' && block.text.includes('## User Comment') ? [block.text] : []) : [])
  expect(comments).toHaveLength(1)
  await compareOrRefreshGolden(join(EXPECTED, 'review-message.expected.md'), comments.join('').trimEnd(), MODE)

  // Compared with `topic`, which already has the committed `src/app.ts`, the branch scope keeps only the later changes.
  await local.getByRole('button', { name: '基准分支：origin/main', exact: true }).click()
  const bases = page.locator('[data-forge-base-menu]')
  await bases.getByRole('menuitem', { name: 'topic', exact: true }).waitFor({ timeout: 20_000 })
  await compareOrRefreshGolden(join(EXPECTED, 'base-menu.expected.md'), await captureStableAria(page, '[data-forge-base-menu]', scaffold.workspaceCwd), MODE)
  await page.getByRole('searchbox', { name: '搜索分支' }).fill('TOP')
  await expect.poll(() => bases.getByRole('menuitem').allTextContents()).toEqual(['topic'])
  await page.getByRole('searchbox', { name: '搜索分支' }).press('Enter')
  await local.getByRole('button', { name: '基准分支：topic', exact: true }).waitFor()
  await expect.poll(() => files.evaluateAll(sections => sections.map(section => section.getAttribute('data-forge-diff-file'))), { timeout: 20_000 })
    .toEqual(['src/extra.ts', 'README.md', 'notes.md'])

  await local.getByRole('button', { name: '分支', exact: true }).click()
  await page.getByRole('menuitem', { name: '已暂存', exact: true }).click()
  await local.getByText('暂存区与 HEAD 比较', { exact: true }).waitFor()
  await expect.poll(() => files.evaluateAll(sections => sections.map(section => section.getAttribute('data-forge-diff-file'))), { timeout: 20_000 })
    .toEqual(['src/extra.ts'])

  // A change request bound the way a `gh pr create` result binds one.
  scaffold.ctx.forgeSession.track(session, PULL)
  await showSessionPanel(page)
  const change = page.locator(`[data-forge-change="${PULL}"]`)
  await change.locator('[data-forge-opens]').filter({ hasText: 'Add the pull request panel' }).waitFor({ timeout: 20_000 })
  await card.getByRole('button', { name: '本地变更 · 4 个文件，新增 4 行，删除 1 行', exact: true }).waitFor()
  // The open change request of the checked-out branch replaces the offer to create one.
  await card.getByRole('button', { name: '本地变更操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '查看变更', exact: true }).waitFor()
  expect(await page.getByRole('menuitem', { name: '创建变更请求', exact: true }).count()).toBe(0)
  await card.getByRole('button', { name: '本地变更操作', exact: true }).click()
  await compareOrRefreshGolden(join(EXPECTED, 'local-and-pr.expected.md'), await captureStableAria(page, '[data-session-panel]', scaffold.workspaceCwd, {
    replacements: [[abbreviateHomePath(scaffold.workspaceCwd, homedir()), '{{cwd}}']],
  }), MODE)
  await card.getByRole('button', { name: '本地变更 · 4 个文件，新增 4 行，删除 1 行', exact: true }).click()
  await local.getByText('暂存区与 HEAD 比较', { exact: true }).waitFor()
  await showSessionPanel(page)
  // A press on the card's line opens the changes, as its Changes row and its View changes item do.
  await change.locator('[data-forge-opens="changes"]').click()
  const view = page.locator('[data-forge-changes="change"]')
  const panelFile = view.locator('[data-forge-diff-file="src/panel.ts"]')
  const title = await view.getByText('Add the pull request panel', { exact: true }).boundingBox()
  const submit = await view.getByRole('button', { name: '提交评审', exact: true }).boundingBox()
  if (title === null || submit === null) throw new Error('PR title and submit action must be visible')
  expect(Math.abs(title.y + title.height / 2 - submit.y - submit.height / 2)).toBeLessThan(1)

  await panelFile.getByRole('button', { name: '6 行未变更', exact: true }).waitFor({ timeout: 20_000 })
  await compareOrRefreshGolden(join(EXPECTED, 'changes-view.expected.md'),
    await captureStableAria(page, '[data-forge-changes="change"]', scaffold.workspaceCwd), MODE)
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  await view.getByRole('navigation').getByRole('button', { name: 'src/panel.ts', exact: true }).waitFor()
  const fileTree = view.getByRole('navigation')
  const treeIsLeft = async () => {
    const tree = await fileTree.boundingBox()
    const diff = await view.locator('[data-forge-changes-scroll]').boundingBox()
    if (tree === null || diff === null) throw new Error('Tree and diff must be visible')
    return tree.x < diff.x
  }
  expect(await treeIsLeft()).toBe(true)
  const directoryName = await fileTree.getByText('src', { exact: true }).boundingBox()
  const fileName = await fileTree.getByText('panel.ts', { exact: true }).boundingBox()
  if (directoryName === null || fileName === null) throw new Error('Tree entries must be visible')
  expect(fileName.x).toBeGreaterThan(directoryName.x)
  await fileTree.getByRole('textbox', { name: '筛选文件…' }).fill('src')
  await fileTree.getByRole('textbox', { name: '筛选文件…' }).fill('')
  await fileTree.getByRole('button', { name: 'src', exact: true }).click()
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  expect(await treeIsLeft()).toBe(false)
  expect(await fileTree.getByRole('button', { name: 'src', exact: true }).getAttribute('aria-expanded')).toBe('false')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await fileTree.isVisible()).toBe(false)
  expect(await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).isVisible()).toBe(false)
  await view.getByRole('button', { name: '全部 2 个文件', exact: true }).click()
  await page.getByRole('menu').getByRole('textbox', { name: '筛选文件…' }).waitFor()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1680, height: 1000 })
  expect(await treeIsLeft()).toBe(false)
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  expect(await fileTree.isVisible()).toBe(false)
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  expect(await treeIsLeft()).toBe(true)
  expect(await fileTree.getByRole('button', { name: 'src', exact: true }).getAttribute('aria-expanded')).toBe('false')
  await fileTree.getByRole('textbox', { name: '筛选文件…' }).fill('src')
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  expect(await fileTree.getByRole('textbox', { name: '筛选文件…' }).inputValue()).toBe('src')
  await compareOrRefreshGolden(join(EXPECTED, 'file-tree-toggle.expected.md'),
    await captureStableAria(page, '[data-forge-changes="change"]', scaffold.workspaceCwd), MODE)
  await fileTree.getByRole('textbox', { name: '筛选文件…' }).fill('')
  await fileTree.getByRole('button', { name: 'src', exact: true }).click()
  const resizeTree = view.getByRole('separator', { name: '调整文件树宽度', exact: true })
  const originalWidth = Number(await resizeTree.getAttribute('aria-valuenow'))
  const handle = await resizeTree.boundingBox()
  if (handle === null) throw new Error('Tree resize handle must be visible')
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 100)
  await page.mouse.down()
  await page.mouse.move(handle.x + 80, handle.y + 100, { steps: 5 })
  await page.mouse.up()
  expect(Number(await resizeTree.getAttribute('aria-valuenow'))).toBeGreaterThan(originalWidth)
  await resizeTree.press('Home')
  expect(await fileTree.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  const searchBounds = await fileTree.getByRole('textbox').boundingBox()
  const treeBounds = await fileTree.boundingBox()
  if (searchBounds === null || treeBounds === null) throw new Error('Tree search must be visible')
  expect(searchBounds.x + searchBounds.width).toBeLessThanOrEqual(treeBounds.x + treeBounds.width)
  await resizeTree.press('ArrowRight')
  const resizedWidth = await resizeTree.getAttribute('aria-valuenow')
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  expect(await treeIsLeft()).toBe(false)
  expect(await resizeTree.getAttribute('aria-valuenow')).toBe(resizedWidth)
  await resizeTree.press('ArrowLeft')
  expect(Number(await resizeTree.getAttribute('aria-valuenow'))).toBe(Number(resizedWidth) + 20)
  await resizeTree.press('ArrowRight')
  const rightHandle = await resizeTree.boundingBox()
  if (rightHandle === null) throw new Error('Right tree resize handle must be visible')
  await page.mouse.move(rightHandle.x + rightHandle.width / 2, rightHandle.y + 100)
  await page.mouse.down()
  await page.mouse.move(rightHandle.x - 80, rightHandle.y + 100, { steps: 5 })
  await page.mouse.up()
  expect(Number(await resizeTree.getAttribute('aria-valuenow'))).toBeGreaterThan(Number(resizedWidth))
  const rightWidth = await resizeTree.getAttribute('aria-valuenow')
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  await view.getByRole('button', { name: /^(将文件树移到右侧|隐藏文件树|在左侧显示文件树)$/ }).click()
  expect(await resizeTree.getAttribute('aria-valuenow')).toBe(rightWidth)
  for (const side of ['old', 'new'] as const) {
    const firstCode = panelFile.locator(`[data-review-code][data-${side}-line="2"]`)
    const firstLine = await firstCode.boundingBox()
    const lastLine = await panelFile.locator(`[data-review-code][data-${side}-line="4"]`).boundingBox()
    if (firstLine === null || lastLine === null) throw new Error('Review text must be visible')
    // Press on the first character, past the lane where the hovered row shows its comment plus.
    const textStart = await firstCode.evaluate(element => Number.parseFloat(getComputedStyle(element).paddingLeft))
    await page.mouse.move(firstLine.x + textStart + 1, firstLine.y + firstLine.height / 2)
    await page.mouse.down()
    await page.mouse.move(lastLine.x + 120, lastLine.y + lastLine.height / 2, { steps: 5 })
    await page.mouse.up()
    await panelFile.getByRole('button', { name: '添加评论', exact: true }).waitFor()
    expect(await panelFile.getByRole('textbox', { name: '留下评论…' }).count()).toBe(0)
    const opposite = panelFile.locator(`[data-diff-side="${side === 'old' ? 'R' : 'L'}"]`).first()
    expect(await opposite.evaluate(element => getComputedStyle(element).userSelect)).toBe('none')
    await page.keyboard.press('ControlOrMeta+c')
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied).toContain(side === 'old' ? 'n2 = 2' : "n2 = 'two'")
    expect(copied).not.toContain(side === 'old' ? "n2 = 'two'" : 'n2 = 2')
    expect(copied.match(/n3 = 3/g)).toHaveLength(1)
  }
  await panelFile.getByRole('button', { name: '添加评论', exact: true }).click()
  await panelFile.getByRole('region', { name: '评论 R2–4', exact: true }).waitFor()
  await panelFile.getByRole('textbox', { name: '留下评论…' }).fill('请核对边界条件')
  await panelFile.getByRole('button', { name: 'GitHub 评论选项', exact: true }).click()
  await page.getByRole('menuitem', { name: '发布单条评论', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await compareOrRefreshGolden(join(EXPECTED, 'review-composer.expected.md'),
    await captureStableAria(page, '[data-forge-comment]', scaffold.workspaceCwd), MODE)
  await page.getByRole('button', { name: '退出全屏', exact: true }).click()
  const commentForm = panelFile.locator('[data-forge-comment]')
  expect(await commentForm.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 780 })
  await commentForm.getByRole('textbox').focus()
  expect(await commentForm.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  const narrowComment = await commentForm.boundingBox()
  if (narrowComment === null) throw new Error('Comment form must remain visible')
  expect(narrowComment.x + narrowComment.width).toBeLessThanOrEqual(390)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await panelFile.getByRole('button', { name: '开始评审', exact: true }).click()
  // The comment starts the pending review on GitHub, and the threads read again show it there.
  const pendingThread = panelFile.locator('[data-forge-thread="new-1"]')
  await pendingThread.getByText('请核对边界条件', { exact: true }).waitFor({ timeout: 20_000 })
  await pendingThread.getByText('待提交', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1680, height: 500 })
  const changesScroll = view.locator('[data-forge-changes-scroll]')
  await changesScroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
  const reviewScroll = await changesScroll.evaluate(element => element.scrollTop)
  expect(reviewScroll).toBeGreaterThan(0)
  await view.getByRole('button', { name: '提交评审 (1)', exact: true }).click()
  const reviewDialog = page.getByRole('dialog', { name: '提交评审', exact: true })
  await reviewDialog.waitFor()
  expect(await reviewDialog.getByRole('textbox').count()).toBe(1)
  expect(await reviewDialog.getByText('请核对边界条件', { exact: true }).count()).toBe(0)
  expect(await changesScroll.evaluate(element => element.scrollTop)).toBe(reviewScroll)
  await page.setViewportSize({ width: 390, height: 780 })
  expect(await reviewDialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  const narrowDialog = await reviewDialog.boundingBox()
  if (narrowDialog === null) throw new Error('Review dialog must remain visible')
  expect(narrowDialog.x + narrowDialog.width).toBeLessThanOrEqual(390)
  await page.setViewportSize({ width: 1680, height: 500 })
  await page.keyboard.press('Escape')
  expect(await reviewDialog.count()).toBe(0)
  await view.getByRole('button', { name: '提交评审 (1)', exact: true }).click()
  await reviewDialog.getByRole('radio', { name: '请求更改', exact: true }).check()
  await reviewDialog.getByText('请求更改时，请填写评审总结', { exact: true }).waitFor()
  expect(await reviewDialog.getByRole('button', { name: '提交评审', exact: true }).isDisabled()).toBe(true)
  await compareOrRefreshGolden(join(EXPECTED, 'review-summary-required.expected.md'),
    await captureStableAria(page, '[role="dialog"][aria-label="提交评审"]', scaffold.workspaceCwd), MODE)
  await reviewDialog.getByRole('textbox', { name: '评审总结…', exact: true }).fill('需要补充边界检查')
  await compareOrRefreshGolden(join(EXPECTED, 'submit-review.expected.md'),
    await captureStableAria(page, '[role="dialog"][aria-label="提交评审"]', scaffold.workspaceCwd), MODE)
  await reviewDialog.getByRole('button', { name: '提交评审', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '已提交评审' }).waitFor()
  await expect.poll(() => pendingThread.getByText('待提交', { exact: true }).count(), { timeout: 20_000 }).toBe(0)
  await compareOrRefreshGolden(join(EXPECTED, 'review-record.expected.md'),
    await captureStableAria(page, '[data-forge-thread="new-1"]', scaffold.workspaceCwd, { fixedTime }), MODE)
  const mutations = (await readFile(join(root, 'mutations.jsonl'), 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  expect(mutations).toEqual([
    { field: 'addPullRequestReview', variables: { pull: 'pull-7', commit: HEAD7,
      threads: [{ path: 'src/panel.ts', body: '请核对边界条件', line: 4, side: 'RIGHT', startLine: 2, startSide: 'RIGHT' }] } },
    { field: 'submitPullRequestReview', variables: { review: 'review-1', event: 'REQUEST_CHANGES', body: '需要补充边界检查' } },
  ])
  expect(existsSync(join(root, 'reviews.jsonl'))).toBe(false)
  await page.getByRole('button', { name: '退出全屏', exact: true }).click()
  await panelFile.getByRole('button', { name: '6 行未变更', exact: true }).click()
  await panelFile.getByText('export const n6 = 6', { exact: true }).first().waitFor({ timeout: 20_000 })
  await panelFile.getByRole('button', { name: '2 行未变更', exact: true }).waitFor()
  await panelFile.getByRole('button', { name: 'panel.ts 的更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '复制路径', exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('src/panel.ts')
  const docsFile = view.locator('[data-forge-diff-file="docs/panel.md"]')
  await docsFile.getByRole('button', { name: '收起 panel.md', exact: true }).click()
  await page.setViewportSize({ width: 1280, height: 500 })
  const scrollport = view.locator('[data-forge-changes-scroll]')
  await scrollport.evaluate((element) => { element.scrollTop = 100; element.dispatchEvent(new Event('scroll')) })
  // A pointer click auto-scrolls the label into view; dispatch the click so the captured position stays under test.
  await panelFile.locator('[data-forge-file-label]').dispatchEvent('click')
  const position = await scrollport.evaluate(element => element.scrollTop)
  expect(position).toBeGreaterThan(0)
  const originalFile = await panelFile.elementHandle()
  await page.getByRole('button', { name: /^(?:New session|新.*会话)$/ }).last().click()
  await expect.poll(() => view.isVisible()).toBe(false)
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await panelFile.getByText('export const n6 = 6', { exact: true }).first().waitFor({ timeout: 20_000 })
  expect(await panelFile.evaluate((element, original) => element === original, originalFile)).toBe(true)
  await expect.poll(() => docsFile.getAttribute('data-expanded')).toBe(null)
  await expect.poll(() => scrollport.evaluate(element => element.scrollTop)).toBe(position)
  expect(await panelFile.locator('[data-forge-thread="new-1"]').count()).toBe(1)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.locator('[data-dockkit-tab]').filter({ hasText: '#7 的变更' }).locator('[data-dockkit-tab-close]').click()
  await expect.poll(() => view.count()).toBe(0)
  await showSessionPanel(page)
  await change.getByRole('button', { name: '查看 #7 的变更：新增 128 行，删除 14 行', exact: true }).click()
  await panelFile.getByRole('button', { name: '6 行未变更', exact: true }).waitFor()
  expect(await panelFile.locator('[data-forge-review-thread]').count()).toBe(0)
  await view.getByRole('button', { name: '提交评审', exact: true }).click()
  await reviewDialog.waitFor()
  expect(await reviewDialog.getByRole('textbox').inputValue()).toBe('')
  expect(await reviewDialog.getByRole('radio', { name: '评论', exact: true }).isChecked()).toBe(true)
  await page.keyboard.press('Escape')

  // Pull request 9 changes 301 files, more than the pull request diff endpoint accepts; the compare read shows every file.
  scaffold.ctx.forgeSession.track(session, DRAFT)
  await showSessionPanel(page)
  const draft = page.locator(`[data-forge-change="${DRAFT}"]`)
  await draft.getByRole('button', { name: '展开 #9', exact: true }).click()
  await draft.getByRole('button', { name: '查看 #9 的变更：新增 30 行，删除 2 行', exact: true }).click({ timeout: 20_000 })
  const wide = page.locator('[data-forge-changes="change"]').filter({ hasText: 'Add the merge button' })
  await wide.getByRole('region', { name: '全部 301 个文件', exact: true }).waitFor({ timeout: 20_000 })
  expect(await wide.locator('[data-forge-diff-file]').count()).toBe(301)

  // A push moves the head to a commit whose diff GitHub refuses over its size limit, so a newly opened view offers the web page
  // instead of a retry.
  await page.locator('[data-dockkit-tab]').filter({ hasText: '#9 的变更' }).locator('[data-dockkit-tab-close]').click()
  await expect.poll(() => wide.count()).toBe(0)
  await writeFile(join(root, 'state.json'), JSON.stringify({ ready: false, mergedAt: null, head: 'd'.repeat(40) }))
  await writeFile(join(root, 'pr-9.refused'), PR9_REFUSAL)
  scaffold.ctx.forge.status.refresh({ repository: { forge: 'github', host: 'github.com', owner: 'octo', name: 'demo' }, number: 9 })
  await expect.poll(() => scaffold.ctx.forge.status.latest({ repository: { forge: 'github', host: 'github.com', owner: 'octo', name: 'demo' }, number: 9 }),
    { timeout: 20_000 }).toMatchObject({ snapshot: { headSha: 'd'.repeat(40) } })
  await showSessionPanel(page)
  const expand = draft.getByRole('button', { name: '展开 #9', exact: true })
  if (await expand.count() > 0) await expand.click()
  await draft.getByRole('button', { name: '查看 #9 的变更：新增 30 行，删除 2 行', exact: true }).click({ timeout: 20_000 })
  await wide.getByRole('status').filter({ hasText: '变更太大，无法在这里显示' }).waitFor({ timeout: 20_000 })
  await wide.getByRole('button', { name: '在 GitHub 中查看', exact: true }).waitFor()
  expect(await wide.getByRole('button', { name: '重试', exact: true }).count()).toBe(0)

  const calls = (await readFile(join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
  const compared = (head: string) => [
    'api', '--hostname', 'github.com', '--allow-escape-sequences', '-H', 'Accept: application/vnd.github.diff',
    `repos/octo/demo/compare/${'e'.repeat(40)}...${head}`,
  ]
  expect(calls).toContainEqual(compared(HEAD7))
  expect(calls).toContainEqual(compared('b'.repeat(40)))
  expect(calls).toContainEqual(compared('d'.repeat(40)))
  expect(calls.some(call => call[0] === 'pr' && call[1] === 'diff')).toBe(false)
  expect(calls).toContainEqual([
    'api', '--hostname', 'github.com', '-H', 'Accept: application/vnd.github.raw+json', `repos/octo/demo/contents/src/panel.ts?ref=${HEAD7}`,
  ])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})


it.skipIf(MODE === 'record')('stages, unstages, and restores files of the local changes, and undoes a staged file from its notice', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-panel-local-writes', 'normal', { branch: 'feat' })
  await writeFile(join(project, 'README.md'), 'line 1\nline 2\n')
  await git(project, 'commit', '--quiet', '-am', 'readme')
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  // One edit of the README is staged before the view opens, a later one is not, and a new file is untracked.
  await writeFile(join(project, 'README.md'), 'line 1\nline 2\nstaged\n')
  await git(project, 'add', 'README.md')
  await writeFile(join(project, 'README.md'), 'line 1\nline 2\nstaged\nlater\n')
  await writeFile(join(project, 'notes.md'), 'note\n')

  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  await showSessionPanel(page)
  await page.locator('[data-forge-local]').getByRole('button', { name: /^本地变更 · / }).click({ timeout: 20_000 })
  const local = page.locator('[data-forge-changes="local"]')
  const files = local.locator('[data-forge-diff-file]')
  const listed = (): Promise<(string | null)[]> => files.evaluateAll(sections => sections.map(section => section.getAttribute('data-forge-diff-file')))
  // The branch line keeps the first entry's status column, which the helper would trim. A plain `git status` holds the
  // index lock while it refreshes the index, and a write of the view that needs the lock at that moment fails.
  const status = async (): Promise<string[]> => (await git(project, '--no-optional-locks', 'status', '--short', '--branch')).split('\n').slice(1)
  const scope = async (from: string, to: string): Promise<void> => {
    await local.getByRole('button', { name: from, exact: true }).click()
    await page.getByRole('menuitem', { name: to, exact: true }).click()
  }

  // The branch scope offers no write: staging there would leave the shown changes as they are.
  await expect.poll(listed, { timeout: 20_000 }).toEqual(['README.md', 'notes.md'])
  expect(await local.locator('[data-forge-write]').count()).toBe(0)

  await scope('分支', '未暂存')
  await local.getByRole('button', { name: '暂存 README.md', exact: true }).click({ timeout: 20_000 })
  const staged = page.getByRole('alert').filter({ hasText: '已暂存 README.md' })
  await staged.waitFor()
  // A settled write and a scope change each read the scope again through the Host, which runs Git several times; the
  // list waits for that read as long as for the first one.
  await expect.poll(listed, { timeout: 20_000 }).toEqual(['notes.md'])
  expect(await status()).toEqual(['M  README.md', '?? notes.md'])
  // Undoing returns the index to the edit staged before the write, not to HEAD. The view reads the scope again only
  // after the Host answers the undo, so a listed README means Git has written the index.
  await staged.getByRole('button', { name: '撤销', exact: true }).click()
  await expect.poll(listed, { timeout: 20_000 }).toEqual(['README.md', 'notes.md'])
  expect(await status()).toEqual(['MM README.md', '?? notes.md'])
  expect(await git(project, 'show', ':README.md')).toBe('line 1\nline 2\nstaged')

  await local.getByRole('button', { name: '全部暂存', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '已暂存 2 个文件' }).waitFor()
  await local.getByText('没有变更', { exact: true }).waitFor()
  expect(await status()).toEqual(['M  README.md', 'A  notes.md'])

  await scope('未暂存', '已暂存')
  await expect.poll(listed, { timeout: 20_000 }).toEqual(['README.md', 'notes.md'])
  await local.getByRole('button', { name: '取消暂存 notes.md', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '已取消暂存 notes.md' }).waitFor()
  await expect.poll(status).toEqual(['M  README.md', '?? notes.md'])

  await scope('已暂存', '未暂存')
  await expect.poll(listed, { timeout: 20_000 }).toEqual(['notes.md'])
  // A narrow pane shows a file's writes only under the pointer, keeps the viewed mark and the menu in place, and offers
  // the writes in the menu.
  await page.setViewportSize({ width: 360, height: 780 })
  const notes = local.locator('[data-forge-diff-file="notes.md"]')
  const writes = notes.locator('[data-forge-file-actions]')
  const width = async (): Promise<number> => (await writes.evaluate(element => element.getBoundingClientRect().width))
  const marked = async (): Promise<number | undefined> => (await notes.getByRole('checkbox', { name: '将 notes.md 标记为已审阅', exact: true }).boundingBox())?.x
  await expect.poll(width).toBe(0)
  const markAt = await marked()
  await notes.locator('[data-forge-file-label]').hover()
  await expect.poll(width).toBe(56)
  expect(await marked()).toBe(markAt)
  await page.mouse.move(0, 0)
  await expect.poll(width).toBe(0)
  await notes.getByRole('button', { name: 'notes.md 的更多操作', exact: true }).click()
  await expect.poll(() => page.getByRole('menuitem').allTextContents()).toEqual(['复制路径', '在侧边栏打开整个文件', '暂存文件', '还原文件…'])
  await page.getByRole('menuitem', { name: '还原文件…', exact: true }).click()
  const asked = page.getByRole('dialog', { name: '还原文件？', exact: true })
  await asked.getByText('notes.md 是未跟踪的新文件，还原会删除它。此操作无法撤销。', { exact: true }).waitFor()
  await asked.getByRole('button', { name: '还原', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '已删除 notes.md' }).waitFor()
  await local.getByText('没有变更', { exact: true }).waitFor()
  expect(existsSync(join(project, 'notes.md'))).toBe(false)
  expect(await status()).toEqual(['M  README.md'])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('retains a wrapped code line and tree width across tab and Session switches', async () => {
  const { page, scaffold, root, tripwire } = await launchPanel('web-e2e-forge-reading-position')
  const paths = ['src/before-0.ts', 'src/before-1.ts', 'src/before-2.ts', 'src/server.ts', 'src/after.ts']
  const patch = paths.map(path => [
    `diff --git a/${path} b/${path}`, 'index 1111111..2222222 100644', `--- a/${path}`, `+++ b/${path}`,
    '@@ -1,650 +1,650 @@', '-const oldValue = true;', '+const newValue = true;',
    ...Array.from({ length: 649 }, (_, index) => ` const value_${index + 2} = "${'x'.repeat(24 + (index + 2) % 70)}";`), '',
  ].join('\n')).join('\n')
  await writeFile(join(root, 'pr-7.diff'), patch)
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('Session must stay loaded')
  scaffold.ctx.forgeSession.track(session, PULL)
  // Keep the file tree and the Session sidebar visible together on every platform.
  await page.setViewportSize({ width: 2400, height: 700 })
  await showSessionPanel(page)
  await page.locator(`[data-forge-change="${PULL}"]`).getByRole('button', { name: /查看 #7 的变更/ }).click()
  // A start page beside the changes tab is the other tab the switches below show.
  await page.getByRole('button', { name: '新标签页', exact: true }).first().click()
  await page.getByRole('tab').filter({ hasText: '#7 的变更' }).click()
  const view = page.locator('[data-forge-changes="change"]')
  const scroll = view.locator('[data-forge-changes-scroll]')
  const file = view.locator('[data-forge-diff-file="src/server.ts"]')
  const code = file.locator('[data-review-code][data-new-line="300"]')
  const separator = view.getByRole('separator', { name: '调整文件树宽度', exact: true })
  const beforeFile = view.locator('[data-forge-diff-file="src/before-0.ts"]')
  // ResizeObserver runs between rendering frames, including when an ancestor becomes hidden.
  const layout = () => page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })
  }))
  const reading = () => file.evaluate((element) => {
    const viewport = element.closest('[data-forge-changes-scroll]')!
    const top = Math.max(viewport.getBoundingClientRect().top, element.firstElementChild!.getBoundingClientRect().bottom)
    const line = [...element.querySelectorAll<HTMLElement>('[data-review-code][data-new-line]')]
      .find(row => row.getBoundingClientRect().bottom > top + 1)!
    return { path: element.getAttribute('data-forge-diff-file'), line: line.dataset.newLine,
      offset: line.getBoundingClientRect().top - top, scrollTop: viewport.scrollTop }
  })
  // An expanded file draws its lines once the reader scrolls near it.
  await file.scrollIntoViewIfNeeded()
  await code.waitFor()
  for (const width of [240, 320]) {
    if (width === 320) {
      for (let step = 0; step < 4; step += 1) await separator.press('ArrowRight')
      await beforeFile.getByRole('button', { name: '收起 before-0.ts', exact: true }).click()
    }
    await layout()
    await code.evaluate((element) => {
      const viewport = element.closest('[data-forge-changes-scroll]')!
      const header = element.closest('[data-forge-diff-file]')!.firstElementChild!
      const top = viewport.getBoundingClientRect().top + header.getBoundingClientRect().height
      viewport.scrollTop += element.getBoundingClientRect().top - top + 7
    })
    await layout()
    const position = await reading()
    expect(position.line).toBe('300')
    expect(position.offset).toBe(-7)
    for (const destination of ['tab', 'session', 'tab', 'session']) {
      if (destination === 'tab') await page.getByRole('tab').filter({ hasText: '开始' }).click()
      else await page.getByRole('button', { name: '新建会话', exact: true }).last().click()
      await expect.poll(() => view.isVisible()).toBe(false)
      await layout()
      expect(await scroll.evaluate(element => element.clientWidth)).toBe(0)
      if (destination === 'tab') await page.getByRole('tab').filter({ hasText: '#7 的变更' }).click()
      else await page.locator(`[data-row-key="session:${sessionId}"]`).click()
      await view.waitFor()
      await layout()
      expect(await separator.getAttribute('aria-valuenow')).toBe(String(width))
      expect(await reading()).toEqual(position)
      expect(await beforeFile.getAttribute('data-expanded')).toBe(width === 240 ? '' : null)
    }
  }
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('uses horizontal arrows to navigate files while preserving vertical scrolling and comment editing', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-file-keys')
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await mkdir(join(project, 'src'))
  for (const path of ['src/a.txt', 'src/b.txt', 'README.md']) {
    await writeFile(join(project, path), Array.from({ length: path === 'README.md' ? 1 : 80 }, (_, line) => `line ${line + 1}\n`).join(''))
  }
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await showSessionPanel(page)
  await page.locator('[data-forge-local]').getByRole('button', { name: /本地变更 · 3 个文件/ }).click()
  const view = page.locator('[data-forge-changes="local"]')
  const scroll = view.getByRole('region', { name: '全部 3 个文件', exact: true })
  await scroll.waitFor()
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  await page.setViewportSize({ width: 1280, height: 500 })
  const tree = view.getByRole('navigation')
  const files = view.locator('[data-forge-diff-file]')
  const paths = await files.evaluateAll(elements => elements.map(element => element.getAttribute('data-forge-diff-file')))
  expect(paths).toEqual(['src/a.txt', 'src/b.txt', 'README.md'])
  expect(await tree.locator('button:not([aria-expanded])').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')))).toEqual(paths)
  const a = view.locator('[data-forge-diff-file="src/a.txt"]')
  const b = view.locator('[data-forge-diff-file="src/b.txt"]')
  const c = view.locator('[data-forge-diff-file="README.md"]')
  await b.getByRole('button', { name: '收起 b.txt', exact: true }).click()
  await scroll.evaluate((element) => { element.scrollTop = 0 })
  await scroll.focus()
  await page.keyboard.press('ArrowLeft')
  expect(await scroll.evaluate(element => element.scrollTop)).toBe(0)
  expect(await scroll.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('none')
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await scroll.evaluate((element) => { element.scrollTop = 0 })
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => tree.getByRole('button', { name: 'src/b.txt', exact: true }).getAttribute('aria-current')).toBe('true')
  expect(await b.getAttribute('data-expanded')).toBe('')
  expect(await scroll.evaluate(element => document.activeElement === element)).toBe(true)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => tree.getByRole('button', { name: 'README.md', exact: true }).getAttribute('aria-current')).toBe('true')
  // The last file draws its lines after the jump, with a row for the lines after its last hunk until the Host answers the
  // read of its text. The row leaves then, and scroll anchoring adjusts the position at the next layout.
  await c.locator('[data-review-code]').first().waitFor()
  await expect.poll(() => c.locator('[data-forge-diff-gap]').count(), { timeout: 20_000 }).toBe(0)
  await scroll.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })
  }))
  const lastPosition = await scroll.evaluate(element => element.scrollTop)
  const lastBox = await c.boundingBox(), viewport = await scroll.boundingBox()
  if (lastBox === null || viewport === null) throw new Error('The last file and scroll viewport must be rendered')
  expect(lastBox.y).toBeGreaterThan(viewport.y)
  expect(lastBox.y).toBeLessThan(viewport.y + viewport.height)
  await page.keyboard.press('ArrowRight')
  expect(await scroll.evaluate(element => element.scrollTop)).toBe(lastPosition)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => tree.getByRole('button', { name: 'src/b.txt', exact: true }).getAttribute('aria-current')).toBe('true')
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => tree.getByRole('button', { name: 'src/a.txt', exact: true }).getAttribute('aria-current')).toBe('true')
  await b.evaluate((element) => {
    const viewport = element.closest('[data-forge-changes-scroll]')!
    viewport.scrollTop += element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + 100
  })
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => tree.getByRole('button', { name: 'README.md', exact: true }).getAttribute('aria-current')).toBe('true')
  await tree.getByRole('button', { name: 'src/a.txt', exact: true }).click()
  await a.getByRole('button', { name: '选择第 R1 行', exact: true }).click()
  await a.getByRole('button', { name: '添加评论', exact: true }).click()
  const input = a.getByRole('textbox', { name: '留下评论…', exact: true })
  await input.fill('keep editing')
  await input.press('ArrowLeft')
  expect(await input.evaluate(element => (element as HTMLTextAreaElement).selectionStart)).toBe(11)
  await input.press('ArrowRight')
  expect(await input.inputValue()).toBe('keep editing')
  expect(await tree.getByRole('button', { name: 'src/a.txt', exact: true }).getAttribute('aria-current')).toBe('true')
  expect(await input.evaluate(element => document.activeElement === element)).toBe(true)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('opens a comment from the hover plus in one press without covering the line number or the code', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-hover-plus')
  // notes.txt changes into context, a deletion followed by context, and an addition, so unified rows show both numbers.
  await writeFile(join(project, 'notes.txt'), ['keep 1', 'keep 2', 'drop 3', 'keep 4', 'keep 5', 'keep 6'].map(line => `${line}\n`).join(''))
  await git(project, 'add', 'notes.txt')
  await git(project, 'commit', '--quiet', '-m', 'notes')
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await writeFile(join(project, 'README.md'), `changed\n${Array.from({ length: 8 }, (_, line) => `line ${line + 2}\n`).join('')}`)
  await writeFile(join(project, 'notes.txt'), ['keep 1', 'keep 2', 'keep 4', 'keep 5', 'added', 'keep 6'].map(line => `${line}\n`).join(''))
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await showSessionPanel(page)
  await page.locator('[data-forge-local]').getByRole('button', { name: /^本地变更 · / }).click()
  const view = page.locator('[data-forge-changes="local"]')
  const file = view.locator('[data-forge-diff-file="README.md"]')
  const number = (name: string) => file.getByRole('button', { name: `选择第 ${name} 行`, exact: true })
  const plus = (name: string) => file.locator(`[data-review-add="${name}"]`)
  const code = (line: number) => file.locator(`[data-review-code][data-new-line="${line}"]`)
  const draggable = async (from: string, to: string) => {
    const start = await plus(from).boundingBox(), end = await number(to).boundingBox()
    if (start === null || end === null) throw new Error('The plus and the line number must be rendered')
    const x = start.x + start.width / 2
    return { start: { x, y: start.y + start.height / 2 }, end: { x, y: end.y + end.height / 2 } }
  }
  await number('R3').waitFor()
  // The strip after README.md's last hunk leaves once the file's text was read for highlighting, which moves the rows
  // of notes.txt below it up; the positions this test measures for a drag hold only after that.
  await file.locator('[data-forge-diff-gap]').waitFor({ state: 'detached', timeout: 20_000 })

  // The press that opened the view left the pointer where the panel's button was, which is over a diff row now.
  await page.mouse.move(0, 0)
  // The plus appears only on the hovered side of the hovered row, for the code as for the line number.
  expect(await plus('R3').isVisible()).toBe(false)
  await code(3).hover()
  expect(await plus('R3').isVisible()).toBe(true)
  expect(await plus('R4').isVisible()).toBe(false)
  expect(await plus('L1').isVisible()).toBe(false)
  await number('L1').hover()
  expect(await plus('L1').isVisible()).toBe(true)
  expect(await plus('R3').isVisible()).toBe(false)

  // One plus serves every row and moves outside them, so crossing rows changes no row's boxes and runs no layout.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'LayoutCount')!.value
  await code(2).hover()
  const laidOut = await layouts()
  for (const line of [3, 4, 5, 6, 7, 8]) {
    await code(line).hover()
    expect(await plus(`R${line}`).isVisible()).toBe(true)
  }
  expect(await layouts() - laidOut).toBe(0)
  await cdp.detach()

  // Playwright refuses a click on a covered point, so these prove the hovered number and first character stay reachable.
  await number('R3').hover()
  await number('R3').click()
  expect(await number('R3').getAttribute('aria-pressed')).toBe('true')
  const first = await code(5).boundingBox()
  const textStart = await code(5).evaluate(element => Number.parseFloat(getComputedStyle(element).paddingLeft))
  if (first === null) throw new Error('Review text must be visible')
  await page.mouse.move(first.x + textStart + 1, first.y + first.height / 2)
  await page.mouse.down()
  await page.mouse.move(first.x + textStart + 30, first.y + first.height / 2, { steps: 3 })
  await page.mouse.up()
  expect(await page.evaluate(() => document.getSelection()?.toString())).toMatch(/^li/)
  await page.evaluate(() => { document.getSelection()?.removeAllRanges() })

  // One press selects, a drag extends within the side, and the release opens the editor.
  await code(6).hover()
  const { start, end } = await draggable('R6', 'R8')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 5 })
  expect(await number('R8').getAttribute('aria-pressed')).toBe('true')
  expect(await file.getByRole('textbox').count()).toBe(0)
  await page.mouse.up()
  await file.getByRole('region', { name: '评论 R6–8', exact: true }).waitFor()
  // The open editor leaves the hover plus for the next comment.
  await code(3).hover()
  expect(await plus('R3').isVisible()).toBe(true)
  // The plus hides at the lines' origin: left below the editor, its box would keep the lines scrollable once the editor closes.
  await code(9).hover()
  expect(await plus('R9').isVisible()).toBe(true)
  await file.getByRole('button', { name: '取消', exact: true }).click()
  await file.getByRole('textbox').waitFor({ state: 'detached' })
  expect(await file.locator('[data-review]').evaluate(lines => lines.scrollHeight - lines.clientHeight)).toBe(0)

  // The single-column layout keeps the same gesture on the line's own side.
  await view.getByRole('button', { name: '左右对比', exact: true }).click()
  await file.locator('[data-diff-line]').first().waitFor()
  await code(4).hover()
  expect(await plus('R4').isVisible()).toBe(true)
  await number('R4').click()
  expect(await number('R4').getAttribute('aria-pressed')).toBe('true')

  // With both numbers shown, a deleted line's plus sits where a context line's does: in the sign column.
  const notes = view.locator('[data-forge-diff-file="notes.txt"]')
  const notesPlus = (name: string) => notes.locator(`[data-review-add="${name}"]`)
  const notesCode = (side: 'old' | 'new', line: number) => notes.locator(`[data-review-code][data-${side}-line="${line}"]`)
  await notesCode('new', 3).hover()
  const contextPlus = await notesPlus('R3').boundingBox()
  await notesCode('old', 3).hover()
  const deletedPlus = await notesPlus('L3').boundingBox()
  const nextRow = await notesCode('old', 4).boundingBox()
  if (contextPlus === null || deletedPlus === null || nextRow === null) throw new Error('The pluses and the next row must be rendered')
  expect(deletedPlus.x).toBe(contextPlus.x)
  // A drag from the deleted line's plus extends through the context row below it on the old side.
  const x = deletedPlus.x + deletedPlus.width / 2
  await page.mouse.move(x, deletedPlus.y + deletedPlus.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, nextRow.y + nextRow.height / 2, { steps: 5 })
  await page.mouse.up()
  await notes.getByRole('region', { name: '评论 L3–4', exact: true }).waitFor()
  await notes.getByRole('button', { name: '取消', exact: true }).click()
  await notes.getByRole('textbox').waitFor({ state: 'detached' })
  // The labeled plus of a left context line stays reachable; Playwright refuses a covered target.
  await notes.getByRole('button', { name: '选择第 L2 行', exact: true }).click()
  expect((await notes.getByRole('button', { name: '添加评论', exact: true }).boundingBox())?.x).toBe(contextPlus.x)
  await notes.getByRole('button', { name: '添加评论', exact: true }).click()
  await notes.getByRole('region', { name: '评论 L2', exact: true }).waitFor()
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('keeps tall branch and changed-file menus aligned with their triggers', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-tall-menus')
  await Promise.all(Array.from({ length: 45 }, (_, index) =>
    git(project, 'update-ref', `refs/heads/worktree/long-menu-regression-${index}`, 'HEAD')))
  const option = page.locator('[data-forge-worktree]')
  await option.getByRole('checkbox', { name: '新建工作树', exact: true }).check()
  const base = option.getByRole('button', { name: '基于 main', exact: true })
  await base.click()
  const menu = page.getByRole('menu')
  await menu.getByRole('menuitem', { name: 'worktree/long-menu-regression-44', exact: true }).waitFor()
  // The searchable menu puts its `menu` role on the rows below the search field, inside the card.
  const baseCard = page.locator('[data-menu-popup]')
  await expect.poll(async () => {
    const trigger = await base.boundingBox()
    const card = await baseCard.boundingBox()
    return trigger === null || card === null ? Infinity : Math.abs(trigger.x + trigger.width - card.x - card.width)
  }).toBeLessThan(1)
  await page.keyboard.press('Escape')
  expect(await base.getAttribute('aria-expanded')).toBe('false')
  await option.getByRole('checkbox', { name: '新建工作树', exact: true }).uncheck()

  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await mkdir(join(project, 'src'))
  await Promise.all(Array.from({ length: 60 }, (_, index) =>
    writeFile(join(project, 'src', `long-file-list-${index}.ts`), `export const value = ${index}\n`)))
  await git(project, 'add', 'src')
  await git(project, 'commit', '--quiet', '-m', 'long file list')
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  const panel = await showSessionPanel(page)
  await panel.getByRole('button', { name: /^本地变更 · 60 个文件/ }).click()
  const changes = page.locator('[data-forge-changes="local"]')
  const files = changes.getByRole('button', { name: '全部 60 个文件', exact: true })
  await files.click()
  await menu.getByRole('textbox', { name: '筛选文件…', exact: true }).waitFor()
  await expect.poll(async () => {
    const trigger = await files.boundingBox()
    const card = await menu.boundingBox()
    return trigger === null || card === null ? Infinity : Math.abs(trigger.x - card.x)
  }).toBeLessThan(1)
  await menu.getByRole('textbox', { name: '筛选文件…', exact: true }).fill('long-file-list-59')
  expect(await menu.getByRole('menuitem', { name: 'src/long-file-list-59.ts', exact: true }).isVisible()).toBe(true)
  await page.keyboard.press('Escape')
  expect(await menu.count()).toBe(0)
  await page.setViewportSize({ width: 390, height: 700 })
  await files.click()
  await menu.getByRole('textbox', { name: '筛选文件…', exact: true }).waitFor()
  await expect.poll(() => menu.evaluate((node) => {
    const rect = node.getBoundingClientRect()
    return rect.left >= 12 && rect.right <= 378 && rect.top >= 12 && rect.bottom <= 688
  })).toBe(true)
  await page.keyboard.press('Escape')
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('aligns localized status rows by their glyphs in the Session panel at every width', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-layout')
  await page.locator('[data-forge-current-branch]').waitFor()
  await compareOrRefreshGolden(join(EXPECTED, 'worktree-option.expected.md'),
    await captureStableAria(page, '[data-forge-worktree]', scaffold.workspaceCwd), MODE)
  await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.locator('[data-forge-worktree]')
    .evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(390)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await mkdir(join(project, 'src'))
  await Promise.all(Array.from({ length: 60 }, (_, index) => writeFile(join(project, 'src', `file-${index}.ts`), `export const value = ${index}\n`)))
  const { settled } = await sendPrompt(page, scaffold)
  const session = scaffold.ctx.sessions.get(await settled)
  if (session === undefined) throw new Error('The Session must stay loaded')
  scaffold.ctx.forgeSession.track(session, PULL)
  const panel = await showSessionPanel(page)
  await panel.locator('[data-forge-local]').getByRole('button', { name: /^本地变更 · 60 个文件/ }).waitFor({ timeout: 20_000 })
  const change = panel.locator(`[data-forge-change="${PULL}"]`)
  for (const [locale, labels] of [
    ['zh', ['检查', '评审', '合并', '变更']],
    ['en', ['Checks', 'Review', 'Merge', 'Changes']],
    ['de', ['Prüfungen', 'Review', 'Zusammenführen', 'Änderungen']],
  ] as const) {
    await scaffold.ctx.settings.update('locale', { preference: locale })
    await change.getByText(labels[0], { exact: true }).waitFor()
    if (locale === 'en') {
      await compareOrRefreshGolden(join(EXPECTED, 'local-card.expected.md'),
        await captureStableAria(page, '[data-forge-local]', scaffold.workspaceCwd), MODE)
    }
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 700 })
      // A narrower window can hide the panel, which then opens over the conversation.
      await showSessionPanel(page)
      await expect.poll(() => change.evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(width)
      // Each row names its fact for assistive technology only; the row starts with its glyph.
      const rowOf = (label: string) => change.getByText(label, { exact: true }).locator('xpath=../..')
      await rowOf(labels[3]).hover()
      const offsets = new Set<number>()
      for (const label of labels) {
        const geometry = await rowOf(label).evaluate((row) => {
          const icon = row.firstElementChild!
          const cell = icon.nextElementSibling!
          const value = cell.lastElementChild!
          const trailing = cell.nextElementSibling?.matches('[class*="rowTrailing"]') === true ? cell.nextElementSibling : null
          const rowRect = row.getBoundingClientRect()
          const content = value.getBoundingClientRect()
          return {
            iconInset: icon.getBoundingClientRect().left - rowRect.left,
            rowInset: rowRect.left - row.closest('[data-forge-change]')!.getBoundingClientRect().left,
            valueOffset: content.left - rowRect.left,
            gap: trailing === null ? 8 : trailing.getBoundingClientRect().left - content.right,
            right: Math.max(content.right, trailing?.getBoundingClientRect().right ?? 0),
            width: document.documentElement.clientWidth,
          }
        })
        // The glyph starts 30px into the card, where the card's title starts.
        expect(geometry.iconInset).toBe(8)
        expect(geometry.rowInset).toBe(22)
        offsets.add(geometry.valueOffset)
        expect(geometry.gap).toBeGreaterThanOrEqual(8)
        expect(geometry.right).toBeLessThanOrEqual(geometry.width)
      }
      // Every value starts in the same column after its glyph.
      expect([...offsets]).toEqual([32])
    }
  }
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('keeps long branch details accessible by touch and keyboard across the hero row breakpoints', async () => {
  const branch = 'feature/a-long-current-branch-name-for-mobile-review'
  const { page, scaffold, tripwire } = await launchPanel('web-e2e-forge-branch-details', 'normal', { branch, hasTouch: true })
  const option = page.locator('[data-forge-worktree]')
  const chip = option.locator('[data-forge-current-branch]')
  await chip.waitFor()
  await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
  for (const [locale, label] of [['zh', `当前分支：${branch}`], ['en', `Current branch: ${branch}`], ['de', `Aktueller Branch: ${branch}`]] as const) {
    await scaffold.ctx.settings.update('locale', { preference: locale })
    await option.getByRole('button', { name: label, exact: true }).waitFor()
    for (const width of [390, 600, 601, 700, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      await chip.scrollIntoViewIfNeeded()
      await expect.poll(() => option.evaluate((element) => {
        const row = element.closest('[class*="heroWorkspaceRow"]')!
        const ancestors: Element[] = []
        for (let node: Element | null = row; node !== null; node = node.parentElement) ancestors.push(node)
        return {
          fits: element.getBoundingClientRect().right <= innerWidth,
          overflow: ancestors.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className),
        }
      })).toEqual({ fits: true, overflow: [] })
    }
  }
  await scaffold.ctx.settings.update('locale', { preference: 'en' })
  await option.getByRole('button', { name: `Current branch: ${branch}`, exact: true }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await chip.locator('span').evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  const tooltip = page.getByRole('tooltip', { exact: true, name: `Current branch: ${branch}` })
  await chip.tap()
  await tooltip.waitFor()
  await compareOrRefreshGolden(join(EXPECTED, 'branch-details.expected.md'), await tooltip.ariaSnapshot(), MODE)
  await chip.tap()
  await tooltip.waitFor({ state: 'hidden' })
  await chip.tap()
  await tooltip.waitFor()
  await page.locator('[class*="heroWorkspaceRow"]').tap({ position: { x: 1, y: 1 } })
  await tooltip.waitFor({ state: 'hidden' })
  await chip.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await tooltip.waitFor()
  await page.keyboard.press('Escape')
  await tooltip.waitFor({ state: 'hidden' })
  await page.keyboard.press('Enter')
  await tooltip.waitFor()
  await page.keyboard.press('Escape')
  await tooltip.waitFor({ state: 'hidden' })
  expect(await option.getByRole('checkbox').isChecked()).toBe(false)
  expect(await page.getByRole('menu').count()).toBe(0)
  await scaffold.ctx.settings.update('locale', { preference: 'zh' })
  await option.getByRole('checkbox', { name: '新建工作树', exact: true }).waitFor()
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record').each(['darwin', 'win32'] as const)('closes diff menus when the %s desktop shortcut deactivates a retained tab', async (platform) => {
  const { page, scaffold, project, tripwire } = await launchPanel(`web-e2e-forge-menu-${platform}`, 'normal', { desktop: platform })
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await writeFile(join(project, 'README.md'), 'review this change\n')
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  await showSessionPanel(page)
  await page.locator('[data-forge-local]').getByRole('button', { name: /本地变更 · 1 个文件/ }).click()
  const view = page.locator('[data-forge-changes="local"]')
  await view.locator('[data-forge-diff-file="README.md"]').waitFor()
  for (const name of ['分支', '全部 1 个文件', 'README.md 的更多操作']) {
    await view.getByRole('button', { name, exact: true }).click()
    await page.getByRole('menu').waitFor()
    await page.evaluate((mac) => { window.forgeKeyboard.deliver({
      kind: 'keyboard', frameName: '', revision: window.forgeKeyboard.revision, code: 'KeyN',
      meta: mac, control: !mac, alt: false, shift: false, repeat: false,
    }) }, platform === 'darwin')
    await expect.poll(() => view.isVisible()).toBe(false)
    await expect.poll(() => page.getByRole('menu').count()).toBe(0)
    await page.locator(`[data-row-key="session:${sessionId}"]`).click()
    await view.waitFor()
    await expect.poll(() => page.getByRole('menu').count()).toBe(0)
  }
  expect(tripwire.warnings).toEqual([])
})

it.skipIf(MODE === 'record')('takes the status panel of a change request away with its retained tab when a shortcut hides the tab', async () => {
  const { page, scaffold, tripwire } = await launchPanel('web-e2e-forge-status-hidden', 'normal', { desktop: 'darwin' })
  const { view, sessionId } = await openReview(page, scaffold)
  const status = view.getByRole('button', { name: '状态', exact: true })
  await status.click()
  const panel = page.locator('[data-forge-change-status-menu]')
  await panel.locator('[data-forge-review-merge]').waitFor()
  // The shortcut starts a new Session without a press that the panel's own listener could close it on.
  await page.evaluate(() => { window.forgeKeyboard.deliver({
    kind: 'keyboard', frameName: '', revision: window.forgeKeyboard.revision, code: 'KeyN',
    meta: true, control: false, alt: false, shift: false, repeat: false,
  }) })
  await expect.poll(() => view.isVisible()).toBe(false)
  // The hidden tab stays mounted, but its panel is gone from the document, not only out of sight.
  await expect.poll(() => panel.count()).toBe(0)
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await view.waitFor()
  await expect.poll(() => status.getAttribute('aria-expanded')).toBe('false')
  expect(await panel.count()).toBe(0)
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record')('archives a clean UI worktree and restores its retained branch', async () => {
  const { scaffold, page, project, tripwire } = await requestReleaseWorktree('web-e2e-forge-archive')
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('The completed Session was not retained')
  const directory = scaffold.ctx.workingDirectory.get(session)
  const branch = await git(directory, 'branch', '--show-current')
  const head = await git(directory, 'rev-parse', 'HEAD')
  const title = '工作树归档恢复'
  await scaffold.ctx.sessionController.rename({ sessionId, title })
  const row = page.getByRole('treeitem').filter({ has: page.getByText(title, { exact: true }) })
  await row.hover()
  await row.getByRole('button', { name: '归档会话', exact: true }).click()
  await expect.poll(async () => {
    try { await access(directory); return true } catch { return false }
  }, { timeout: 20_000 }).toBe(false)
  expect(scaffold.ctx.workspaceRegistry.archivedSessionIds).toContain(sessionId)
  expect(await git(project, 'rev-parse', branch)).toBe(head)
  await page.getByRole('button', { name: '视图选项', exact: true }).click()
  await page.getByRole('menuitem', { name: '全部对话（显示已归档）', exact: true }).click()
  await row.hover()
  await row.getByRole('button', { name: '取消归档', exact: true }).click()
  // Unarchiving completes on the Host after the press. Until the Session list receives the change, the row describes
  // itself as not openable, and a click on it shows that notice instead of opening the Session.
  await expect.poll(() => row.getAttribute('aria-description'), { timeout: 20_000 }).toBeNull()
  await row.click()
  const missing = page.locator('[data-forge-missing]')
  await missing.getByRole('button', { name: '恢复工作树', exact: true }).waitFor({ timeout: 20_000 })
  await compareOrRefreshGolden(join(EXPECTED, 'archive-restore.expected.md'),
    await captureStableAria(page, '[data-forge-missing]', scaffold.workspaceCwd, { replacements: [[branch, 'dsh-{{worktree}}']] }), MODE)
  expect(scaffold.ctx.workingDirectory.get(session)).toBe(directory)
  await missing.getByRole('button', { name: '恢复工作树', exact: true }).click()
  await missing.waitFor({ state: 'detached', timeout: 20_000 })
  expect(await git(directory, 'rev-parse', 'HEAD')).toBe(head)
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record').each([120, 4000])('types a review comment beside %i changed lines', async (count) => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-typing')
  const patch = ['diff --git a/src/typing.ts b/src/typing.ts', 'index 1111111..2222222 100644',
    '--- a/src/typing.ts', '+++ b/src/typing.ts', `@@ -1,${count} +1,${count} @@`,
    ...Array.from({ length: count }, (_, index) => {
      const context = index % 80 === 0 ? 'wrapped context '.repeat(600) : index % 5 === 0 ? 'context '.repeat(30) : ''
      return `-export const value${index} = [${index}, '${context}']\n+export const value${index} = [${index + 1}, '${context}']`
    }), ''].join('\n')
  await writeFile(join(root, 'pr-7.diff'), patch)
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('Session must stay loaded')
  scaffold.ctx.forgeSession.track(session, PULL)
  await showSessionPanel(page)
  const change = page.locator(`[data-forge-change="${PULL}"]`)
  await change.getByRole('button', { name: '查看 #7 的变更：新增 128 行，删除 14 行', exact: true }).click()
  const file = page.locator('[data-forge-diff-file="src/typing.ts"]')
  const collapsed = file.getByRole('button', { name: /^文件较大，/ })
  await file.waitFor()
  if (count > 120) await collapsed.click()
  await file.getByRole('button', { name: '选择第 R5 行', exact: true }).click()
  await file.getByRole('button', { name: '添加评论', exact: true }).click()
  const input = file.getByRole('textbox', { name: '留下评论…', exact: true })
  await input.waitFor()
  const field = await input.boundingBox()
  if (field === null) throw new Error('Comment field must be visible')
  await page.mouse.move(field.x + field.width - 3, field.y + field.height - 3)
  await page.mouse.down()
  await page.mouse.move(field.x + field.width - 3, field.y + field.height + 77, { steps: 5 })
  await page.mouse.up()
  const resized = await input.boundingBox()
  if (resized === null) throw new Error('Resized comment field must remain visible')
  expect(resized.height).toBeGreaterThan(field.height + 50)
  await input.fill('Review a wrapped line. '.repeat(80))
  expect(await input.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
  expect(await input.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await input.fill('')
  await page.keyboard.type('Check the boundary')
  await page.keyboard.press('Enter')
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.imeSetComposition', { text: '检查', selectionStart: 2, selectionEnd: 2 })
    expect(await input.inputValue()).toBe('Check the boundary\n检查')
    expect(await file.locator('[data-forge-review-thread]').count()).toBe(0)
    await cdp.send('Input.insertText', { text: '检查边界条件' })
  } finally { await cdp.detach() }
  expect(await input.inputValue()).toBe('Check the boundary\n检查边界条件')
  await input.fill(' \n')
  expect(await file.getByRole('button', { name: '开始评审', exact: true }).isDisabled()).toBe(true)
  await input.fill('检查边界条件')
  await file.getByRole('button', { name: '开始评审', exact: true }).click()
  await file.locator('[data-forge-thread]').getByText('检查边界条件', { exact: true }).waitFor({ timeout: 20_000 })
  expect(tripwire.pageErrors).toEqual([])
})

/** Open the change request view of pull request 7 in full screen, its tree on the left. */
async function openReview(page: Page, scaffold: WebScaffold): Promise<{ readonly view: ReturnType<Page['locator']>; readonly sessionId: SessionId }> {
  const { settled } = await sendPrompt(page, scaffold)
  const sessionId = await settled
  const session = scaffold.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('Session must stay loaded')
  scaffold.ctx.forgeSession.track(session, PULL)
  await showSessionPanel(page)
  await page.locator(`[data-forge-change="${PULL}"]`).getByRole('button', { name: '查看 #7 的变更：新增 128 行，删除 14 行', exact: true }).click()
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  const view = page.locator('[data-forge-changes="change"]')
  await view.locator('[data-forge-diff-file="src/panel.ts"]').waitFor({ timeout: 20_000 })
  return { view, sessionId }
}

/** Paths of the diff sections a changes view shows, in order. */
async function shownPaths(view: ReturnType<Page['locator']>): Promise<(string | null)[]> {
  return await view.locator('[data-forge-diff-file]').evaluateAll(sections => sections.map(section => section.getAttribute('data-forge-diff-file')))
}

it.skipIf(MODE === 'record')('lets a plugin filter the changes by its lens, annotate lines and files, and act from the toolbar, comment form, and card', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-extension', 'normal', { extension: true })
  await writeReviewFixture(root)
  // The plugin's lens keeps the export lines; past line 9 the head's src/panel.ts has none, so its second hunk folds.
  const contents = JSON.parse(await readFile(join(root, 'contents.json'), 'utf8')) as Record<string, string>
  contents[`src/panel.ts@${HEAD7}`] = `${Array.from({ length: 20 }, (_, index) => index < 9 ? panelLine(index + 1, 'new')
    : panelLine(index + 1, 'new').replace(/^export /, '')).join('\n')}\n`
  await writeFile(join(root, 'contents.json'), JSON.stringify(contents))
  const { settled } = await sendPrompt(page, scaffold)
  const session = scaffold.ctx.sessions.get(await settled)
  if (session === undefined) throw new Error('Session must stay loaded')
  scaffold.ctx.forgeSession.track(session, PULL)
  await showSessionPanel(page)

  // The card button the plugin adds opens the changes view with its lens chosen.
  await page.locator(`[data-forge-change="${PULL}"]`).getByRole('button', { name: '打开导出视图', exact: true }).click()
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  const view = page.locator('[data-forge-changes="change"]')
  const lens = view.locator('[data-forge-filter-lens]')
  await expect.poll(() => lens.getAttribute('data-forge-filter-lens'), { timeout: 20_000 }).toBe('fixture/exports')
  await expect.poll(() => shownPaths(view), { timeout: 20_000 }).toEqual(['src/panel.ts'])
  await expect.poll(() => lens.textContent()).toBe('导出1')
  const panel = view.locator('[data-forge-diff-file="src/panel.ts"]')
  const fold = panel.locator('[data-forge-lens-fold]')
  await expect.poll(() => fold.textContent()).toBe('另有 1 处与「导出」无关的改动已折叠展开')
  await fold.click()
  await expect.poll(() => fold.count()).toBe(0)
  await panel.locator('[data-review-code][data-new-line="15"]').waitFor()
  await compareOrRefreshGolden(join(EXPECTED, 'extension-lens.expected.md'),
    await captureStableAria(page, '[data-forge-changes="change"]', scaffold.workspaceCwd), MODE)

  await lens.click()
  await page.getByRole('menuitem', { name: '不使用透镜', exact: true }).click()
  await expect.poll(() => shownPaths(view)).toHaveLength(6)

  // The comment form's plugin button pins the comment as a line note; the toolbar toggle hides and shows the notes.
  await panel.getByRole('button', { name: '选择第 R2 行', exact: true }).click()
  await panel.getByRole('button', { name: '添加评论', exact: true }).click()
  await panel.getByRole('textbox', { name: '留下评论…', exact: true }).fill('Check the quoted value')
  await panel.getByRole('button', { name: '钉为笔记', exact: true }).click()
  const note = panel.locator('[data-forge-annotation^="fixture-notes/"]')
  await expect.poll(() => note.textContent()).toBe('笔记Check the quoted value移除')
  const toggle = view.locator('[data-fixture-notes-toggle]')
  await expect.poll(() => toggle.textContent()).toBe('笔记 1')
  await toggle.click()
  await expect.poll(() => note.count()).toBe(0)
  await toggle.click()
  await expect.poll(() => note.count()).toBe(1)

  // The file menu's plugin row pins a note on the whole file.
  const docs = view.locator('[data-forge-diff-file="docs/panel.md"]')
  await docs.getByRole('button', { name: 'panel.md 的更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '钉上文件笔记', exact: true }).click()
  await expect.poll(() => docs.locator('[data-forge-annotation^="fixture-notes/"]').textContent()).toBe('笔记已看过此文件移除')
  await compareOrRefreshGolden(join(EXPECTED, 'extension-annotations.expected.md'),
    await captureStableAria(page, '[data-forge-changes="change"]', scaffold.workspaceCwd), MODE)
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record')('reviews a change request by layer, hides test files, marks files viewed, and views chosen commits', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-layers')
  await writeReviewFixture(root)
  const { view } = await openReview(page, scaffold)
  const lens = view.getByRole('radiogroup', { name: '分层透镜', exact: true })
  const tree = view.getByRole('navigation')
  await expect.poll(() => lens.getByRole('radio').allTextContents()).toEqual(['全部6', '接口1', '实现2', '测试3'])
  // The lens spans the file tree with the filter field's insets, and its divider continues the tree's border. The radio group
  // sits in the element that measures it, inside the toolbar cell above the tree.
  const [lensBox, fieldBox, cellBox, treeBox] = await Promise.all([
    lens.boundingBox(), tree.locator('input').locator('xpath=..').boundingBox(), lens.locator('xpath=../..').boundingBox(),
    tree.locator('xpath=..').boundingBox(),
  ])
  if (lensBox === null || fieldBox === null || cellBox === null || treeBox === null) throw new Error('Lens and tree must be visible')
  expect([lensBox.x, lensBox.x + lensBox.width]).toEqual([fieldBox.x, fieldBox.x + fieldBox.width])
  expect(cellBox.x + cellBox.width).toBe(treeBox.x + treeBox.width)

  await lens.getByRole('radio', { name: /^接口/ }).click()
  await expect.poll(() => shownPaths(view)).toEqual(['package.json'])
  await lens.getByRole('radio', { name: /^测试/ }).click()
  await expect.poll(() => shownPaths(view)).toEqual(['docs/schema.json', 'locale/zh.json', 'src/panel.spec.ts'])
  await view.getByRole('switch', { name: '隐藏测试文件', exact: true }).click()
  await expect.poll(() => shownPaths(view)).toEqual(['docs/panel.md', 'src/panel.ts', 'package.json'])
  expect(await tree.getByRole('button', { name: 'src/panel.spec.ts', exact: true }).count()).toBe(0)
  expect(await lens.getByRole('radio', { name: /^测试/ }).isDisabled()).toBe(true)

  const progress = view.getByRole('progressbar', { name: '已审阅的文件', exact: true })
  await expect.poll(() => progress.getAttribute('aria-valuetext')).toBe('已审阅 0 / 3')
  const docs = view.locator('[data-forge-diff-file="docs/panel.md"]')
  await docs.getByRole('checkbox', { name: '将 panel.md 标记为已审阅', exact: true }).check()
  await expect.poll(() => docs.getAttribute('data-expanded')).toBe(null)
  await expect.poll(() => progress.getAttribute('aria-valuetext')).toBe('已审阅 1 / 3')
  const panel = view.locator('[data-forge-diff-file="src/panel.ts"]')
  await panel.getByText('export const n2 = \'two\'', { exact: true }).first().click()
  await page.keyboard.press('v')
  await expect.poll(() => panel.getAttribute('data-viewed')).toBe('viewed')
  await expect.poll(() => progress.getAttribute('aria-valuetext')).toBe('已审阅 2 / 3')
  // Each mark stays disabled until GitHub saved it.
  await expect.poll(() => view.getByRole('checkbox', { disabled: true }).count()).toBe(0)
  await compareOrRefreshGolden(join(EXPECTED, 'review-layers.expected.md'),
    await captureStableAria(page, '[data-forge-changes="change"]', scaffold.workspaceCwd), MODE)

  await view.getByRole('switch', { name: '隐藏测试文件', exact: true }).click()
  const commits = view.getByRole('button', { name: '查看的提交：全部提交', exact: true })
  await commits.click()
  const menu = page.locator('[data-forge-commit-menu]')
  await expect.poll(() => menu.getByRole('menuitem').evaluateAll(rows => rows.map(row => row.querySelector('[data-forge-commit]')?.getAttribute('data-forge-commit') ?? 'all')))
    .toEqual(['all', '1'.repeat(40), '2'.repeat(40), HEAD7])
  await menu.locator(`[data-forge-commit="${'2'.repeat(40)}"]`).click()
  await expect.poll(() => shownPaths(view), { timeout: 20_000 }).toEqual(['locale/zh.json', 'src/panel.spec.ts'])
  // A review addresses the head whatever commits show, so it stays available beside chosen ones.
  expect(await view.getByRole('button', { name: '提交评审', exact: true }).isDisabled()).toBe(false)
  await view.getByRole('button', { name: '查看的提交：2222222', exact: true }).click()
  await page.locator(`[data-forge-commit="${HEAD7}"]`).click({ modifiers: ['Shift'] })
  await view.getByRole('button', { name: `查看的提交：2222222…${HEAD7.slice(0, 7)}`, exact: true }).waitFor()
  await expect.poll(() => shownPaths(view), { timeout: 20_000 }).toEqual(['docs/schema.json', 'locale/zh.json', 'src/panel.spec.ts', 'package.json'])
  await expect.poll(() => lens.getByRole('radio').allTextContents()).toEqual(['全部4', '接口1', '实现0', '测试3'])
  const calls = (await readFile(join(root, 'calls.jsonl'), 'utf8')).split('\n').filter(line => line.length > 0).map(line => JSON.parse(line) as string[])
  // The whole pull request is read from its recorded base; chosen commits are read from the first one's parent.
  expect(calls.filter(args => args[0] === 'api' && args.includes('Accept: application/vnd.github.diff')).map(args => args.at(-1))
    .filter(path => path?.includes(`/compare/${'e'.repeat(40)}...`) === false)).toEqual([
    `repos/octo/demo/compare/${'1'.repeat(40)}...${'2'.repeat(40)}`, `repos/octo/demo/compare/${'1'.repeat(40)}...${HEAD7}`,
  ])
  await view.getByRole('button', { name: `查看的提交：2222222…${HEAD7.slice(0, 7)}`, exact: true }).click()
  await page.locator('[data-forge-commit-menu]').getByRole('menuitem', { name: /^全部提交/ }).click()
  await expect.poll(() => shownPaths(view), { timeout: 20_000 }).toHaveLength(6)
  await expect.poll(() => docs.getAttribute('data-viewed')).toBe('viewed')
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record')('keeps local viewed marks across reloads, clears a mark when the file changes again, and views branch commits', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-review-local', 'normal', { branch: 'feat' })
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'main')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await mkdir(join(project, 'src'))
  for (const [path, text, message] of [
    ['src/app.ts', 'export const app = 1\n', 'Add the app'],
    ['src/app.spec.ts', 'it(\'runs\', () => {})\n', 'Test the app'],
  ] as const) {
    await writeFile(join(project, path), text)
    await git(project, 'add', path)
    await git(project, 'commit', '--quiet', '-m', message)
  }
  await writeFile(join(project, 'notes.md'), 'note\n')
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await showSessionPanel(page)
  const card = page.locator('[data-forge-local]')
  await card.getByRole('button', { name: /^本地变更 · 3 个文件/ }).click({ timeout: 20_000 })
  const local = page.locator('[data-forge-changes="local"]')
  const app = local.locator('[data-forge-diff-file="src/app.ts"]')
  await app.getByRole('checkbox', { name: '将 app.ts 标记为已审阅', exact: true }).check({ timeout: 20_000 })
  await expect.poll(() => app.getAttribute('data-expanded')).toBe(null)

  await page.reload()
  await page.locator('[data-forge-changes="local"] [data-forge-diff-file="src/app.ts"]').waitFor({ timeout: 20_000 })
  await expect.poll(() => app.getAttribute('data-viewed')).toBe('viewed')
  expect(await app.getAttribute('data-expanded')).toBe(null)
  await writeFile(join(project, 'src', 'app.ts'), 'export const app = 2\n')
  await local.getByRole('button', { name: '刷新变更', exact: true }).click()
  await expect.poll(() => app.getAttribute('data-viewed'), { timeout: 20_000 }).toBe('changed')
  await app.getByText('有新改动', { exact: true }).waitFor()
  await expect.poll(() => app.getAttribute('data-expanded')).toBe('')
  expect(await app.getByRole('checkbox', { name: '将 app.ts 标记为已审阅', exact: true }).isChecked()).toBe(false)

  await local.getByRole('button', { name: '查看的提交：全部提交', exact: true }).click()
  const menu = page.locator('[data-forge-commit-menu]')
  await menu.getByRole('menuitem', { name: /Test the app/ }).click()
  await expect.poll(() => shownPaths(local), { timeout: 20_000 }).toEqual(['src/app.spec.ts'])
  // Without the file tree beside the diff, the toolbar offers the lens as a menu.
  await local.getByRole('button', { name: '分层透镜：全部', exact: true }).click()
  await expect.poll(() => page.getByRole('menu').getByRole('menuitem').allTextContents()).toEqual(['全部1', '接口0', '实现0', '测试1'])
  await page.keyboard.press('Escape')
  expect(tripwire.pageErrors).toEqual([])
})

const THREAD_CREATED_AT = '2026-10-09T00:00:00Z'
const THREAD_FIXTURE_TIME = Date.parse(THREAD_CREATED_AT) + 2 * 3_600_000

/**
 * One review thread node of pull request 7 as the GraphQL thread read returns it, its comments by `lin`, the viewer, then
 * `octo`, the pull request's author; the viewer may reply, resolve, and change their own comments.
 */
function threadNode(
  id: string, fields: Record<string, unknown>, bodies: readonly string[], commit: string = HEAD7,
): Record<string, unknown> {
  return {
    id, isOutdated: false, isResolved: false, path: 'src/panel.ts', diffSide: 'RIGHT', startDiffSide: null, line: null, startLine: null,
    originalLine: null, originalStartLine: null, subjectType: 'LINE', viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true, ...fields,
    root: { nodes: [{ diffHunk: '@@ -1,5 +1,5 @@\n export const n1 = 1\n-export const n2 = 2\n+export const n2 = \'two\'',
      commit: { oid: commit }, originalCommit: { oid: commit } }] },
    comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: bodies.map((body, index) => ({
      id: `${id}-${index}`, state: 'SUBMITTED', createdAt: THREAD_CREATED_AT, url: `${PULL}#discussion_${id}_${index}`, body,
      viewerCanUpdate: index === 0, viewerCanDelete: index === 0, author: { __typename: 'User', login: index === 0 ? 'lin' : 'octo', avatarUrl: null },
    })) },
  }
}

/** Whether the middle of a thread's card is inside the scrolling files region of its changes view. */
async function threadCentered(panel: Locator, id: string): Promise<boolean> {
  return await panel.locator(`[data-forge-thread="${id}"]`).evaluate((card) => {
    const viewport = card.closest('[data-forge-changes-scroll]')!.getBoundingClientRect()
    const box = card.getBoundingClientRect()
    return box.top + box.height / 2 > viewport.top && box.top + box.height / 2 < viewport.bottom
  })
}

/** Threads of pull request 7: on new line 2, on old line 15, resolved on new line 15, outdated, and on the whole of `docs/panel.md`. */
const THREADS = [
  threadNode('on-line', { line: 2, originalLine: 2 }, ['Why **two**?', 'It reads better.']),
  threadNode('old-side', { diffSide: 'LEFT', line: 15, originalLine: 15 }, ['The old fifteen was a number.']),
  threadNode('resolved', { isResolved: true, line: 15, originalLine: 15 }, ['Settled.']),
  threadNode('outdated', { isOutdated: true, originalLine: 9 }, ['This line moved.'], 'f'.repeat(40)),
  threadNode('whole-file', { path: 'docs/panel.md', subjectType: 'FILE' }, ['Add a screenshot.']),
]

it.skipIf(MODE === 'record')('overlays the review threads of a change request and opens them from the thread list', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-threads', 'follow-up')
  await writeFile(join(root, 'threads.json'), JSON.stringify(THREADS))
  await page.clock.setFixedTime(THREAD_FIXTURE_TIME)
  const { view, sessionId } = await openReview(page, scaffold)
  const panel = view.locator('[data-forge-diff-file="src/panel.ts"]')
  const onLine = panel.locator('[data-forge-thread="on-line"]')
  await onLine.getByText('two', { exact: true }).waitFor({ timeout: 20_000 })
  // The thread follows the row of its last line, in the column of its side: under the new side and the old side.
  const placement = (card: Element, number: string) => {
    const row = card.closest('[data-forge-notes]')
    const column = Array.from(row?.children ?? []).findIndex(cell => cell.contains(card))
    return { line: row?.previousElementSibling?.querySelector(number)?.textContent, column }
  }
  expect(await onLine.evaluate(placement, '[data-new-line]')).toEqual({ line: 'export const n2 = \'two\'', column: 1 })
  expect(await panel.locator('[data-forge-thread="old-side"]').evaluate(placement, '[data-old-line]')).toEqual({ line: 'export const n15 = 15', column: 0 })
  await panel.locator('[data-forge-thread="resolved"]').getByText('已解决的讨论 · lin', { exact: true }).waitFor()
  await panel.locator('[data-forge-outdated-threads]').getByText('1 条讨论已过期：所在代码已被后续提交修改', { exact: true }).waitFor()
  await view.locator('[data-forge-diff-file="docs/panel.md"] [data-forge-thread="whole-file"]').getByText('文件级讨论', { exact: true }).waitFor()
  const count = panel.getByRole('button', { name: 'panel.ts 有 3 条未解决的讨论，跳到下一条', exact: true })
  await count.waitFor()
  // The tree names the count in a tooltip once the pointer rests on it.
  await view.getByRole('navigation').getByRole('button', { name: 'src/panel.ts', exact: true }).getByText('3', { exact: true }).hover()
  await page.getByRole('tooltip').getByText('3 条未解决的讨论', { exact: true }).waitFor()
  await page.mouse.move(1, 1)
  await compareOrRefreshGolden(join(EXPECTED, 'review-threads.expected.md'),
    await captureStableAria(page, '[data-forge-diff-file="src/panel.ts"]', scaffold.workspaceCwd, { fixedTime: THREAD_FIXTURE_TIME }), MODE)

  // The count steps through the file's unresolved threads in display order: R2, L15, then the outdated one.
  const centered = async (id: string): Promise<boolean> => await threadCentered(panel, id)
  for (const id of ['on-line', 'old-side', 'outdated']) {
    await count.click()
    await expect.poll(() => centered(id)).toBe(true)
  }
  expect(await view.locator('[data-forge-thread-list]').count()).toBe(0)

  await view.getByRole('button', { name: '讨论列表，共 5 个', exact: true }).click()
  const list = view.getByRole('complementary', { name: '讨论列表，共 5 个' })
  await expect.poll(() => list.getByRole('radio', { checked: true }).allTextContents()).toEqual(['未解决4'])
  await expect.poll(() => list.locator('[data-forge-thread-item]').evaluateAll(items => items.map(item => item.getAttribute('data-forge-thread-item'))))
    .toEqual(['whole-file', 'on-line', 'old-side', 'outdated'])
  await list.getByRole('radio', { name: /^已解决/ }).click()
  await list.locator('[data-forge-thread-item="resolved"]').click()
  // Opening a resolved thread unfolds it inside its file, and the docked list stays.
  await panel.locator('[data-forge-thread="resolved"]').getByText('Settled.', { exact: true }).waitFor()
  await list.getByRole('radio', { name: /^全部/ }).click()
  await expect.poll(() => list.locator('[data-forge-thread-item]').count()).toBe(5)
  await compareOrRefreshGolden(join(EXPECTED, 'review-thread-list.expected.md'),
    await captureStableAria(page, '[data-forge-thread-list]', scaffold.workspaceCwd), MODE)

  // An outdated thread opens from the list in the changes up to the commit it was written on, which the change request no
  // longer lists: the host compares the base with that commit by name, and the thread sits on the line it was written on.
  const written = 'f'.repeat(40)
  await writeFile(join(root, 'compare.json'), JSON.stringify({ [`${'e'.repeat(40)}...${written}`]: [
    'diff --git a/src/panel.ts b/src/panel.ts', '--- a/src/panel.ts', '+++ b/src/panel.ts', '@@ -7,3 +7,4 @@',
    ' export const n7 = 7', ' export const n8 = 8', '+export const moved = \'here\'', ' export const n9 = 9', '',
  ].join('\n') }))
  const commits = view.getByRole('button', { name: /^查看的提交：/ })
  await list.locator('[data-forge-thread-item="outdated"]').click()
  await expect.poll(() => commits.getAttribute('data-forge-commits')).toBe(`..${written}`)
  const outdated = panel.locator('[data-forge-thread="outdated"]')
  // These changes only add lines, so the file draws one column and the card follows its row directly.
  await expect.poll(() => outdated.evaluate(card => card.previousElementSibling?.querySelector('[data-new-line]')?.textContent))
    .toBe('export const moved = \'here\'')
  expect(await outdated.innerText()).toContain('R9 · 在 fffffff 上')
  expect(await panel.locator('[data-forge-outdated-threads]').count()).toBe(0)
  // The list stayed through the read, and a review can still be submitted beside these changes.
  expect(await list.locator('[data-forge-thread-item]').count()).toBe(5)
  expect(await list.locator('[data-forge-thread-item="on-line"]').innerText()).toContain('不在所选提交中')
  expect(await view.getByRole('button', { name: /^提交评审/ }).isEnabled()).toBe(true)
  expect((await readFile(join(root, 'calls.jsonl'), 'utf8')).split('\n').filter(call => call.includes(written)).map(call => (JSON.parse(call) as string[]).at(-1)))
    .toEqual(expect.arrayContaining([`repos/octo/demo/compare/${'e'.repeat(40)}...${written}?page=2&per_page=1`, `repos/octo/demo/compare/${'e'.repeat(40)}...${written}`]))
  // The picker names the commit and leads back to every commit.
  expect(await commits.innerText()).toBe('fffffff')
  await commits.click()
  expect(await page.getByRole('menuitem').allInnerTexts()).toEqual(expect.arrayContaining([expect.stringContaining('讨论所在的提交')]))
  await page.getByRole('menuitem', { name: /^全部提交/ }).click()
  await expect.poll(() => commits.getAttribute('data-forge-commits')).toBe('')
  await onLine.getByText('two', { exact: true }).waitFor()
  await panel.locator('[data-forge-outdated-threads]').waitFor()

  // A view narrower than 760px, which shows no file tree, gives the list the files' whole width and closes it before
  // opening a thread; at 700px the list floated over half of the files while the limit was 480px.
  await view.evaluate((element) => { element.style.width = '700px'; element.style.flex = 'none' })
  await expect.poll(() => list.evaluate(element => [getComputedStyle(element).position, element.getBoundingClientRect().width]))
    .toEqual(['absolute', 700])
  await list.locator('[data-forge-thread-item="on-line"]').click()
  await list.waitFor({ state: 'detached' })
  await view.evaluate((element) => { element.style.width = ''; element.style.flex = '' })

  await onLine.getByRole('button', { name: '添加到输入框', exact: true }).click()
  await page.locator('[data-composer-input]').first().getByText('panel.ts R2', { exact: true }).first().waitFor()
  const sent = scaffold.whenTurnSettled()
  await page.locator('[data-composer-input]').first().press('Enter')
  await sent
  await page.getByText(FOLLOW_UP_REPLY, { exact: true }).waitFor()
  // The quoted thread reaches the model only inside the ordinary logged user message.
  const quotes = (await readPersistedEvents(scaffold, sessionId)).flatMap(event => event.type === 'user/message'
    ? event.data.content.flatMap(block => block.type === 'text' && block.text.includes('## Review Thread') ? [block.text] : []) : [])
  expect(quotes).toHaveLength(1)
  await compareOrRefreshGolden(join(EXPECTED, 'review-thread-message.expected.md'), quotes.join('').trimEnd(), MODE)
  const reads = (await ghRequests(root)).filter(request => request.query.includes('viewer { login }'))
  expect(reads.length).toBeGreaterThan(0)
  expect(reads[0]?.variables).toEqual({ owner: 'octo', name: 'demo', number: 7, first: 100 })
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record')('marks a thread lost when the host has no commit for it, and opens it in its file\'s outdated section', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-lost-threads')
  // GitHub names a commit for the first thread that its compare API no longer finds, and recorded none for the second.
  const unreadable = '9'.repeat(40)
  await writeFile(join(root, 'threads.json'), JSON.stringify([
    threadNode('unreadable', { isOutdated: true, originalLine: 9 }, ['This line moved.'], unreadable),
    threadNode('unrecorded', { isOutdated: true }, ['Written before the branch was rewritten.']),
  ]))
  await page.clock.setFixedTime(THREAD_FIXTURE_TIME)
  const { view } = await openReview(page, scaffold)
  const panel = view.locator('[data-forge-diff-file="src/panel.ts"]')
  const section = panel.locator('[data-forge-outdated-threads]')
  await section.getByText('2 条讨论已过期：所在代码已被后续提交修改', { exact: true }).waitFor({ timeout: 20_000 })
  const headers = (): Promise<string[]> => section.locator('[data-forge-thread]').evaluateAll(cards => cards.map(card => (card.firstElementChild as HTMLElement).innerText.replaceAll('\n', ' ')))
  // A thread without a recorded commit is lost from the first read; it is a line thread, so its card is not headed as a file thread.
  expect(await headers()).toEqual(['原在 R9 · 在 9999999 上 已过期 查看当时的文件', '已失效'])

  await view.getByRole('button', { name: '讨论列表，共 2 个', exact: true }).click()
  const list = view.getByRole('complementary', { name: '讨论列表，共 2 个' })
  const item = (id: string): Locator => list.locator(`[data-forge-thread-item="${id}"]`)
  expect([await item('unreadable').innerText(), await item('unrecorded').innerText()].map(text => text.split('\n').at(-1))).toEqual(['已过期', '已失效'])

  // The host answers that it has no such commit: the view is back on all commits with a notice in place of a failed read,
  // and the thread, now lost, is centered in the outdated section.
  const commits = view.getByRole('button', { name: /^查看的提交：/ })
  const compared = async (): Promise<number> => (await readFile(join(root, 'calls.jsonl'), 'utf8')).split('\n')
    .filter(call => call.includes(`/compare/${'e'.repeat(40)}...${unreadable}`)).length
  await item('unreadable').click()
  await page.getByText('找不到这条讨论所在的提交 9999999', { exact: true }).waitFor()
  await expect.poll(() => item('unreadable').innerText().then(text => text.split('\n').at(-1))).toBe('已失效')
  expect([await commits.getAttribute('data-forge-commits'), await view.getByText('无法读取变更', { exact: true }).count()]).toEqual(['', 0])
  expect(await headers()).toEqual(['原在 R9 · 在 9999999 上 已失效', '已失效'])
  const centered = async (id: string): Promise<boolean> => await threadCentered(panel, id)
  await expect.poll(() => centered('unreadable')).toBe(true)
  // One merge base read and one comparison named the commit; opening either lost thread asks the host for nothing more.
  expect(await compared()).toBe(2)
  await item('unreadable').click()
  await item('unrecorded').click()
  await expect.poll(() => centered('unrecorded')).toBe(true)
  expect([await commits.getAttribute('data-forge-commits'), await compared()]).toEqual(['', 2])
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record')('replies to, edits, deletes, and resolves review threads, and discards a pending review started from a reply', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-review-writes')
  await writeFile(join(root, 'threads.json'), JSON.stringify(THREADS))
  await page.clock.setFixedTime(THREAD_FIXTURE_TIME)
  const { view } = await openReview(page, scaffold)
  const panel = view.locator('[data-forge-diff-file="src/panel.ts"]')
  const onLine = panel.locator('[data-forge-thread="on-line"]')
  await onLine.getByText('two', { exact: true }).waitFor({ timeout: 20_000 })

  await onLine.getByRole('button', { name: '回复…', exact: true }).click()
  await onLine.getByRole('textbox', { name: '回复…', exact: true }).fill('已改为字符串')
  await compareOrRefreshGolden(join(EXPECTED, 'review-thread-reply.expected.md'),
    await captureStableAria(page, '[data-forge-thread="on-line"]', scaffold.workspaceCwd, { fixedTime: THREAD_FIXTURE_TIME }), MODE)
  await onLine.getByRole('button', { name: '回复', exact: true }).click()
  await onLine.getByText('已改为字符串', { exact: true }).waitFor({ timeout: 20_000 })

  await onLine.getByRole('button', { name: 'lin 的评论操作', exact: true }).first().click()
  await page.getByRole('menuitem', { name: '编辑', exact: true }).click()
  await onLine.getByRole('textbox', { name: '编辑评论', exact: true }).fill('Why a **word**?')
  await onLine.getByRole('button', { name: '保存', exact: true }).click()
  await onLine.getByText('word', { exact: true }).waitFor({ timeout: 20_000 })

  await onLine.getByRole('button', { name: 'lin 的评论操作', exact: true }).last().click()
  await page.getByRole('menuitem', { name: '删除', exact: true }).click()
  await onLine.getByRole('group', { name: '删除这条评论？', exact: true }).getByRole('button', { name: '删除', exact: true }).click()
  await expect.poll(() => onLine.getByText('已改为字符串', { exact: true }).count(), { timeout: 20_000 }).toBe(0)

  await onLine.getByRole('button', { name: '解决讨论', exact: true }).click()
  await onLine.getByText('已解决的讨论 · lin', { exact: true }).waitFor({ timeout: 20_000 })

  const oldSide = panel.locator('[data-forge-thread="old-side"]')
  await oldSide.getByRole('button', { name: '回复…', exact: true }).click()
  await oldSide.getByRole('textbox', { name: '回复…', exact: true }).fill('稍后一起提交')
  await oldSide.getByRole('button', { name: '回复选项', exact: true }).click()
  await page.getByRole('menuitem', { name: '开始评审', exact: true }).click()
  await oldSide.getByText('待提交', { exact: true }).waitFor({ timeout: 20_000 })
  await view.getByRole('button', { name: '提交评审 (1)', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '提交评审', exact: true })
  await dialog.getByRole('button', { name: '丢弃评审', exact: true }).click()
  await compareOrRefreshGolden(join(EXPECTED, 'discard-review.expected.md'),
    await captureStableAria(page, '[role="dialog"][aria-label="提交评审"]', scaffold.workspaceCwd), MODE)
  await dialog.getByRole('group', { name: '丢弃评审', exact: true }).getByRole('button', { name: '丢弃评审', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '已丢弃评审' }).waitFor()
  await expect.poll(() => oldSide.getByText('稍后一起提交', { exact: true }).count(), { timeout: 20_000 }).toBe(0)
  await view.getByRole('button', { name: '提交评审', exact: true }).waitFor()

  const mutations = (await readFile(join(root, 'mutations.jsonl'), 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  expect(mutations).toEqual([
    { field: 'addPullRequestReviewThreadReply', variables: { thread: 'on-line', body: '已改为字符串', review: null } },
    { field: 'updatePullRequestReviewComment', variables: { comment: 'on-line-0', body: 'Why a **word**?' } },
    { field: 'deletePullRequestReviewComment', variables: { comment: 'on-line-reply-0' } },
    { field: 'resolveReviewThread', variables: { thread: 'on-line' } },
    { field: 'addPullRequestReview', variables: { pull: 'pull-7', commit: HEAD7, threads: null } },
    { field: 'addPullRequestReviewThreadReply', variables: { thread: 'old-side', body: '稍后一起提交', review: 'review-1' } },
    { field: 'deletePullRequestReview', variables: { review: 'review-1' } },
  ])
  // Every write checked the head of pull request 7 first.
  expect((await ghRequests(root)).filter(({ query }) => query.includes('reviews(states: PENDING') && !query.includes('viewer { login }')))
    .toHaveLength(mutations.length - 1)
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record')('keeps a narrow file header\'s viewed mark and menu inside its card and its name under the pointer', async () => {
  const { scaffold, page, project, tripwire } = await launchPanel('web-e2e-forge-narrow-header', 'normal', { branch: 'feat' })
  const from = 'src/original-review-module-with-a-long-name.ts'
  const to = 'src/renamed-review-module-with-an-even-longer-name.ts'
  const body = Array.from({ length: 20 }, (_, index) => `export const value${index} = ${index}\n`).join('')
  await mkdir(join(project, 'src'))
  await writeFile(join(project, from), body)
  await git(project, 'add', from)
  await git(project, 'commit', '--quiet', '-m', 'Add the module')
  // The base holds the old path, so the branch shows a rename.
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await git(project, 'mv', from, to)
  await writeFile(join(project, to), `${body}export const extra = 1\n`)
  await git(project, 'commit', '--quiet', '-am', 'Rename the module')
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await showSessionPanel(page)
  await page.locator('[data-forge-local]').getByRole('button', { name: /^本地变更 · / }).click({ timeout: 20_000 })
  const local = page.locator('[data-forge-changes="local"]')
  const name = 'renamed-review-module-with-an-even-longer-name.ts'
  const file = local.locator(`[data-forge-diff-file="${to}"]`)
  const viewed = file.getByRole('checkbox', { name: `将 ${name} 标记为已审阅`, exact: true })
  await viewed.check({ timeout: 20_000 })
  await writeFile(join(project, to), `${body}export const extra = 2\n`)
  await local.getByRole('button', { name: '刷新变更', exact: true }).click()
  await expect.poll(() => file.getAttribute('data-viewed'), { timeout: 20_000 }).toBe('changed')
  await file.getByText('由 original-review-module-with-a-long-name.ts 重命名', { exact: true }).waitFor()

  // The changed tag, the rename badge, and the long path compete for one narrow header with the counts and actions.
  await page.setViewportSize({ width: 390, height: 780 })
  const label = file.locator('[data-forge-file-label]')
  const [card, mark, menu, labelBox] = await Promise.all([
    file.boundingBox(), viewed.boundingBox(), file.getByRole('button', { name: `${name} 的更多操作`, exact: true }).boundingBox(), label.boundingBox(),
  ])
  if (card === null || mark === null || menu === null || labelBox === null) throw new Error('The header controls must be rendered')
  expect(mark.x + mark.width).toBeLessThanOrEqual(card.x + card.width)
  expect(menu.x + menu.width).toBeLessThanOrEqual(card.x + card.width)
  expect(labelBox.width).toBeGreaterThan(40)
  await label.hover()
  await page.getByRole('tooltip').filter({ hasText: `${from} → ${to}` }).waitFor()
  // At this width the rename badge draws as its letter, whole, and repeats its words under the pointer.
  const badge = file.locator('[data-forge-file-badge]')
  expect(await badge.evaluate((element) => {
    const [words, letter] = Array.from(element.children) as HTMLElement[]
    return { letter: letter!.innerText, wordsWidth: words!.getBoundingClientRect().width, cut: element.scrollWidth > element.clientWidth }
  })).toEqual({ letter: 'R', wordsWidth: 1, cut: false })
  await badge.hover()
  await page.getByRole('tooltip').filter({ hasText: '由 original-review-module-with-a-long-name.ts 重命名' }).waitFor()
  await viewed.check()
  await expect.poll(() => file.getAttribute('data-viewed')).toBe('viewed')
  expect(tripwire.pageErrors).toEqual([])
})

/** One GraphQL mutation the GitHub CLI double received: the mutation field and its variables. */
interface GhMutation {
  readonly field: string
  readonly variables: Record<string, unknown>
}

/** GraphQL mutations the GitHub CLI double received, in order. */
async function mutationsOf(root: string): Promise<GhMutation[]> {
  const text = await readFile(join(root, 'mutations.jsonl'), 'utf8').catch(() => '')
  return text.split('\n').filter(line => line.length > 0).map(line => JSON.parse(line) as GhMutation)
}

/** REST paths of the check reruns the GitHub CLI double received, in order. */
async function rerunsOf(root: string): Promise<string[]> {
  return (await readFile(join(root, 'reruns.jsonl'), 'utf8').catch(() => '')).split('\n').filter(line => line.length > 0)
}

it.skipIf(MODE === 'record')('reads and saves the viewed files of a change request on GitHub, keeping chosen commits in the browser', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-viewed-sync')
  await writeReviewFixture(root)
  await writeFile(join(root, 'viewed.json'), JSON.stringify({ 'docs/panel.md': 'VIEWED', 'src/panel.ts': 'DISMISSED' }))
  const { view } = await openReview(page, scaffold)
  const docs = view.locator('[data-forge-diff-file="docs/panel.md"]')
  const panel = view.locator('[data-forge-diff-file="src/panel.ts"]')
  const manifest = view.locator('[data-forge-diff-file="package.json"]')
  const progress = view.getByRole('progressbar', { name: '已审阅的文件', exact: true })
  await expect.poll(() => docs.getAttribute('data-viewed')).toBe('viewed')
  expect(await docs.getAttribute('data-expanded')).toBe(null)
  await expect.poll(() => panel.getAttribute('data-viewed')).toBe('changed')
  await panel.getByText('有新改动', { exact: true }).waitFor()
  await expect.poll(() => progress.getAttribute('aria-valuetext')).toBe('已审阅 1 / 6')
  /** How many times the viewed marks and the review threads were read from the code host so far. */
  const reviewReads = async (): Promise<{ readonly marks: number; readonly threads: number }> => {
    const queries = (await ghRequests(root)).map(request => request.query)
    return {
      marks: queries.filter(query => query.includes('files(first: $first')).length,
      threads: queries.filter(query => query.includes('reviewThreads(first: $first')).length,
    }
  }
  await expect.poll(reviewReads, { timeout: 20_000 }).toEqual({ marks: 1, threads: 1 })
  const readsBefore = await reviewReads()

  await manifest.getByRole('checkbox', { name: '将 package.json 标记为已审阅', exact: true }).check()
  await expect.poll(() => manifest.getAttribute('data-viewed')).toBe('viewed')
  await expect.poll(async () => (await mutationsOf(root)).map(entry => [entry.field, entry.variables.path]))
    .toEqual([['markFileAsViewed', 'package.json']])
  await docs.getByRole('checkbox', { name: '将 panel.md 标记为已审阅', exact: true }).uncheck()
  await expect.poll(() => docs.getAttribute('data-viewed')).toBe('unviewed')
  await expect.poll(async () => (JSON.parse(await readFile(join(root, 'state.json'), 'utf8')) as { readonly viewed?: Record<string, string> }).viewed)
    .toEqual({ 'package.json': 'VIEWED', 'docs/panel.md': 'UNVIEWED' })
  // The Host applies each saved mark to the marks it keeps and keeps the threads, so neither is read again.
  await expect.poll(() => docs.getAttribute('data-viewed')).toBe('unviewed')
  expect(await reviewReads()).toEqual(readsBefore)

  // A refused mark returns to what GitHub keeps and says why.
  await writeFile(join(root, 'viewed.refused'), 'Resource not accessible by integration')
  const spec = view.locator('[data-forge-diff-file="src/panel.spec.ts"]')
  await spec.getByRole('checkbox', { name: '将 panel.spec.ts 标记为已审阅', exact: true }).check()
  await page.getByText('已审阅状态未能保存到 GitHub：Resource not accessible by integration', { exact: true }).waitFor()
  await expect.poll(() => spec.getAttribute('data-viewed')).toBe('unviewed')
  await rm(join(root, 'viewed.refused'))

  // GitHub keeps the marks, so a reload reads them again.
  await page.reload()
  await view.locator('[data-forge-diff-file="package.json"]').waitFor({ timeout: 20_000 })
  await expect.poll(() => manifest.getAttribute('data-viewed')).toBe('viewed')
  await expect.poll(() => docs.getAttribute('data-viewed')).toBe('unviewed')

  // Without GitHub's marks no file can be marked, and the notice offers to read them again.
  await writeFile(join(root, 'viewed.unreadable'), 'API rate limit exceeded')
  await view.getByRole('button', { name: '刷新变更', exact: true }).click()
  await view.getByText('未能读取 GitHub 上的已审阅状态，暂时不能标记文件：API rate limit exceeded', { exact: true }).waitFor({ timeout: 20_000 })
  expect(await manifest.getByRole('checkbox', { name: '将 package.json 标记为已审阅', exact: true }).isDisabled()).toBe(true)
  await rm(join(root, 'viewed.unreadable'))
  await view.getByRole('button', { name: '重试', exact: true }).click()
  await expect.poll(() => manifest.getAttribute('data-viewed'), { timeout: 20_000 }).toBe('viewed')
  expect(await manifest.getByRole('checkbox', { name: '将 package.json 标记为已审阅', exact: true }).isDisabled()).toBe(false)

  // Chosen commits keep their marks in the browser.
  await view.getByRole('button', { name: '查看的提交：全部提交', exact: true }).click()
  await page.locator(`[data-forge-commit="${'2'.repeat(40)}"]`).click()
  await expect.poll(() => shownPaths(view), { timeout: 20_000 }).toEqual(['locale/zh.json', 'src/panel.spec.ts'])
  const before = (await mutationsOf(root)).length
  await spec.getByRole('checkbox', { name: '将 panel.spec.ts 标记为已审阅', exact: true }).check()
  await expect.poll(() => spec.getAttribute('data-viewed')).toBe('viewed')
  expect((await mutationsOf(root)).length).toBe(before)

  await page.setViewportSize({ width: 390, height: 844 })
  await view.getByRole('button', { name: '查看的提交：2222222', exact: true }).click()
  await page.locator('[data-forge-commit-menu]').getByRole('menuitem', { name: /^全部提交/ }).click()
  await expect.poll(() => shownPaths(view), { timeout: 20_000 }).toHaveLength(6)
  expect(tripwire.pageErrors).toEqual([])
})

/** Pull request 7 with failed, running, passed, and skipped checks, five reviewers, a branch behind its base, and two closing issues. */
const OVERVIEW = {
  viewerPermission: 'WRITE',
  viewerCanUpdateBranch: true,
  canBeRebased: true,
  checks: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [
      ...[['node 24 / static', 'FAILURE', 11], ['windows / coverage', 'FAILURE', 12], ['lint', 'SUCCESS', 13], ['typecheck', 'SUCCESS', 14],
        ['docs', 'SKIPPED', 15]].map(([name, conclusion, id]) => ({
        __typename: 'CheckRun', id: `check-${String(id)}`, name, status: 'COMPLETED', conclusion, databaseId: id,
        detailsUrl: `https://github.com/octo/demo/actions/runs/41/job/${String(id)}`, startedAt: '2026-10-09T00:00:00Z', completedAt: '2026-10-09T00:04:12Z',
        checkSuite: { app: { id: 'github-actions' }, workflowRun: { databaseId: 41, event: 'pull_request', workflow: { id: 'ci', name: 'CI' } } },
      })),
      {
        __typename: 'CheckRun', id: 'check-16', name: 'e2e / web', status: 'IN_PROGRESS', conclusion: null, databaseId: 16,
        detailsUrl: 'https://github.com/octo/demo/actions/runs/42/job/16', startedAt: '2026-10-09T00:00:00Z', completedAt: null,
        checkSuite: { app: { id: 'github-actions' }, workflowRun: { databaseId: 42, event: 'pull_request', workflow: { id: 'e2e', name: 'E2E' } } },
      },
      { __typename: 'StatusContext', context: 'ci/jenkins', state: 'FAILURE', targetUrl: 'https://ci.example.test/7', createdAt: '2026-10-09T00:01:00Z' },
    ],
  },
  reviewRequests: { totalCount: 2, nodes: [
    { asCodeOwner: false, requestedReviewer: { __typename: 'User', login: 'lin-reviewer', avatarUrl: null } },
    { asCodeOwner: true, requestedReviewer: { __typename: 'Team', combinedSlug: 'octo/forge', avatarUrl: null } },
  ] },
  latestReviews: { totalCount: 1, nodes: [{ state: 'COMMENTED', commit: { oid: HEAD7 }, author: { __typename: 'Bot', login: 'review-bot', avatarUrl: null } }] },
  latestOpinionatedReviews: { totalCount: 2, nodes: [
    { state: 'CHANGES_REQUESTED', commit: { oid: '1'.repeat(40) }, author: { __typename: 'User', login: 'zhou-dev', avatarUrl: null } },
    { state: 'APPROVED', commit: { oid: HEAD7 }, author: { __typename: 'User', login: 'qian-dev', avatarUrl: null } },
  ] },
  closingIssues: { totalCount: 2, nodes: [
    { number: 6, title: 'Show review progress in the panel', state: 'OPEN', url: 'https://github.com/octo/demo/issues/6',
      repository: { name: 'demo', owner: { login: 'octo' } } },
    { number: 12, title: 'Rerun failed checks from DSH', state: 'OPEN', url: 'https://github.com/octo/tracker/issues/12',
      repository: { name: 'tracker', owner: { login: 'octo' } } },
  ] },
}

it.skipIf(MODE === 'record')('summarizes checks, reviewers, and the merge state in one line each and acts on them from their menus', async () => {
  const { scaffold, page, root, tripwire } = await launchPanel('web-e2e-forge-overview')
  await writeFile(join(root, 'overview.json'), JSON.stringify(OVERVIEW))
  const { settled } = await sendPrompt(page, scaffold)
  const session = scaffold.ctx.sessions.get(await settled)
  if (session === undefined) throw new Error('Session must stay loaded')
  scaffold.ctx.forgeSession.track(session, PULL)
  await showSessionPanel(page)
  const card = page.locator(`[data-forge-change="${PULL}"]`)
  // The card chooses its default expansion once its first status arrives, which names the title.
  await card.locator('[data-forge-opens]').filter({ hasText: 'Add the pull request panel' }).waitFor({ timeout: 20_000 })
  if (await card.getAttribute('data-expanded') === null) await card.getByRole('button', { name: '展开 #7', exact: true }).click()
  const checks = card.locator('[data-forge-checks]')
  await expect.poll(() => checks.textContent(), { timeout: 20_000 }).toBe('检查3 项失败 · 1 项进行中')
  await expect.poll(() => card.locator('[data-forge-threads]').getAttribute('data-forge-threads')).toBe('1')

  // Each row ends its own trailing part at the row's end and gives its value the rest. The rows share no trailing
  // column, so the checks row, which has no trailing part, shows more of its value than the merge row beside Update branch.
  const rows = await card.locator('[class*="rowValue"]').evaluateAll(cells => cells.map((cell) => {
    const trailing = cell.nextElementSibling?.matches('[class*="rowTrailing"]') === true ? cell.nextElementSibling.getBoundingClientRect() : null
    const edges = trailing === null ? null : [Math.round(trailing.left), Math.round(trailing.right)] as const
    return { value: cell.getBoundingClientRect().width, start: edges?.[0] ?? null, end: edges?.[1] ?? null }
  }))
  const trailing = rows.filter(row => row.end !== null)
  expect(trailing.length).toBeGreaterThanOrEqual(3)
  expect(new Set(trailing.map(row => row.end)).size).toBe(1)
  expect(new Set(trailing.map(row => row.start)).size).toBeGreaterThan(1)
  expect(rows[0]?.value).toBeGreaterThan(rows[2]?.value ?? Infinity)

  // The checks menu lists what needs attention and the rest on request; the external status names no rerun.
  await checks.click()
  const menu = page.getByRole('menu')
  await expect.poll(() => menu.locator('[data-forge-check-group]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-forge-check-group'))))
    .toEqual(['failed', 'running'])
  await menu.getByRole('menuitem', { name: '显示其余 3 项（通过、跳过）', exact: true }).waitFor()
  await menu.getByRole('menuitem', { name: '重跑失败项', exact: true }).click()
  await page.getByText('已请求重跑 #7 的检查', { exact: true }).waitFor()
  expect(await rerunsOf(root)).toEqual(['repos/octo/demo/actions/runs/41/rerun-failed-jobs'])

  // The review row shows the first avatars; its menu lists every reviewer and the requests.
  const review = card.locator('[data-forge-review]')
  await review.click()
  await expect.poll(() => menu.locator('[data-forge-reviewer]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-forge-reviewer'))))
    .toEqual(['lin-reviewer', 'octo/forge', 'review-bot', 'zhou-dev', 'qian-dev'])
  await menu.getByRole('menuitem', { name: '请求其他人评审…', exact: true }).click()
  await menu.getByRole('menuitem', { name: /lin-reviewer/ }).waitFor()
  await page.keyboard.type('mon')
  await menu.getByRole('menuitem', { name: /^mona/ }).click()
  await page.getByText('已请求 mona 评审 #7', { exact: true }).waitFor()
  await review.click()
  await menu.getByRole('menuitem', { name: '重新请求 zhou-dev 评审', exact: true }).click()
  await expect.poll(async () => (await mutationsOf(root)).filter(entry => entry.field === 'requestReviews').map(entry => entry.variables.input))
    .toEqual([
      { pullRequestId: 'pull-7', union: true, userIds: ['user-mona'] },
      { pullRequestId: 'pull-7', union: true, userIds: ['user-zhou-dev'] },
    ])

  // The linked issues take one row, each a link named by its number with its title in the name.
  const issues = card.locator('[data-forge-closing-issues]')
  expect(await issues.textContent()).toBe('关联 issue #6、octo/tracker#12')
  await issues.getByRole('link', { name: '打开 issue #6：Show review progress in the panel', exact: true }).waitFor()
  await issues.getByRole('link', { name: '打开 issue octo/tracker#12：Rerun failed checks from DSH', exact: true }).waitFor()

  const update = card.locator('[data-forge-update-branch]')
  await expect.poll(() => update.textContent()).toBe('合并无冲突 · 落后于 main更新分支')
  await update.click()
  await page.getByRole('menuitem', { name: /^变基更新/ }).click()
  await page.getByRole('menuitem', { name: '确认更新', exact: true }).click()
  await page.getByText('已开始更新 #7 的分支', { exact: true }).waitFor()
  expect((await mutationsOf(root)).at(-1)?.variables.input).toEqual({ pullRequestId: 'pull-7', expectedHeadOid: HEAD7, updateMethod: 'REBASE' })
  await expect.poll(() => update.count(), { timeout: 20_000 }).toBe(0)

  expect(tripwire.pageErrors).toEqual([])
})

/**
 * Launch the panel on a branch whose README.md replaces its first line and adds eight more, so a side-by-side view
 * pairs a deletion with an addition, then open the Session's local changes full screen.
 * @param failureShot - screenshot name for a failure.
 * @returns the launch and the local changes view.
 */
async function openLocalChanges(failureShot: string): Promise<PanelLaunch & { readonly view: Locator }> {
  const launch = await launchPanel(failureShot)
  const { scaffold, page, project } = launch
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await writeFile(join(project, 'README.md'), `changed\n${Array.from({ length: 8 }, (_, line) => `line ${line + 2}\n`).join('')}`)
  await writeFile(join(project, 'notes.md'), 'note\n')
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await showSessionPanel(page)
  await page.locator('[data-forge-local]').getByRole('button', { name: /^本地变更 · / }).click({ timeout: 20_000 })
  const view = page.locator('[data-forge-changes="local"]')
  await view.locator('[data-forge-diff-file="README.md"]').waitFor()
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  return { ...launch, view }
}

it.skipIf(MODE === 'record')('keeps the changes toolbar and header on one line, folding view controls into the More menu and the header\'s controls into their compact forms as they narrow', async () => {
  const { page, view, tripwire } = await openLocalChanges('web-e2e-forge-toolbar-fold')
  const toolbar = view.locator('[data-fold]')
  const more = toolbar.getByRole('button', { name: '更多视图选项', exact: true })
  const create = view.getByRole('button', { name: '创建变更请求', exact: true })
  const commits = view.getByRole('button', { name: /^查看的提交：/ })
  const layout = () => toolbar.evaluate((row) => {
    const header = row.closest('[data-forge-changes]')!.firstElementChild!
    return { fold: row.getAttribute('data-fold'), overflow: row.scrollWidth - row.clientWidth, height: row.getBoundingClientRect().height,
      header: header.getBoundingClientRect().height, headerFold: header.getAttribute('data-header-fold'),
      headerOverflow: header.scrollWidth - header.clientWidth,
      // Every text the header cuts: its branch names are short enough here to stay whole at each width.
      cut: [...header.querySelectorAll('*')].filter(part => part.children.length === 0 && part.clientWidth > 0 && part.scrollWidth > part.clientWidth)
        .map(part => part.textContent) }
  })
  const seen: string[] = []
  const headerSeen: string[] = []
  for (const width of [1680, 700, 560, 390, 340]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(async () => (await layout()).overflow).toBeLessThanOrEqual(0)
    const { fold, height, header, headerFold, headerOverflow, cut } = await layout()
    // One 28px control row inside the toolbar's padding. The header keeps its single-line height with nothing past its
    // edge and no text cut short.
    expect([width, height]).toEqual([width, 38])
    expect([width, header, headerOverflow, cut]).toEqual([width, 44, 0, []])
    seen.push(`${width}:${fold}`)
    headerSeen.push(`${width}:${headerFold}`)
  }
  // The header folds on its own measure: the button draws as its icon first, and the narrowest view also leaves out the
  // arrow and the commit picker, which shows every commit.
  expect(headerSeen).toEqual(['1680:0', '700:0', '560:0', '390:1', '340:3'])
  expect([await create.evaluate(button => button.getBoundingClientRect().width), await commits.isVisible()]).toEqual([28, false])
  await page.setViewportSize({ width: 390, height: 800 })
  await expect.poll(() => view.locator('[data-header-fold]').getAttribute('data-header-fold')).toBe('1')
  expect([await create.evaluate(button => button.getBoundingClientRect().width), await commits.isVisible()]).toEqual([28, true])
  await page.setViewportSize({ width: 340, height: 800 })
  await expect.poll(async () => (await layout()).overflow).toBeLessThanOrEqual(0)
  expect(seen[0]).toBe('1680:0')
  expect(seen.at(-1)).toBe('340:3')
  expect(await more.isVisible()).toBe(true)

  await page.setViewportSize({ width: 390, height: 800 })
  await expect.poll(() => toolbar.getAttribute('data-fold')).toBe('2')
  // Folded controls leave the row; the progress turns into the ring and the bare count.
  expect(await toolbar.getByRole('button', { name: '左右对比', exact: true }).isVisible()).toBe(false)
  expect(await toolbar.getByRole('switch', { name: '隐藏测试文件', exact: true }).isVisible()).toBe(false)
  expect(await toolbar.locator('[data-forge-progress="compact"]').innerText()).toBe('0/2')
  // Where the viewed mark has no label, an untracked new file's badge is the letter editors mark it with; a press shows its words.
  const badge = view.locator('[data-forge-diff-file="notes.md"] [data-forge-file-badge]')
  const drawn = (): Promise<string[]> => badge.evaluate(element => Array.from(element.children, part =>
    getComputedStyle(part).display === 'none' || part.getBoundingClientRect().width <= 1 ? '' : (part as HTMLElement).innerText))
  expect(await drawn()).toEqual(['', 'U'])
  await badge.click()
  await page.getByRole('tooltip').filter({ hasText: '新文件 · 未提交' }).waitFor()
  await page.keyboard.press('Escape')
  await more.click()
  const menu = page.getByRole('menu')
  expect(await menu.getByRole('menuitem').allTextContents()).toEqual(['全部折叠', '左右对比', '自动换行', '隐藏测试文件'])
  const code = view.locator('[data-forge-diff-file="README.md"] [data-review]')
  expect(await code.getAttribute('data-split')).toBe('')
  await menu.getByRole('menuitem', { name: '左右对比', exact: true }).click()
  await expect.poll(() => code.getAttribute('data-split')).toBe(null)
  expect(await page.getByRole('menu').count()).toBe(0)
  await page.setViewportSize({ width: 1680, height: 800 })
  await expect.poll(() => toolbar.getAttribute('data-fold')).toBe('0')
  expect(await drawn()).toEqual(['新文件 · 未提交', ''])
  expect(await more.isVisible()).toBe(false)
  expect(await toolbar.getByRole('button', { name: '左右对比', exact: true }).getAttribute('aria-pressed')).toBe('false')
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record')('writes a left and a right comment at once, each inside its own column of the side-by-side row', async () => {
  const { page, view, tripwire } = await openLocalChanges('web-e2e-forge-side-comments')
  const readme = view.locator('[data-forge-diff-file="README.md"]')
  const open = async (name: string) => {
    await readme.getByRole('button', { name: `选择第 ${name} 行`, exact: true }).click()
    await readme.getByRole('button', { name: '添加评论', exact: true }).click()
    return readme.getByRole('region', { name: `评论 ${name}`, exact: true })
  }
  const left = await open('L1')
  const right = await open('R1')
  await right.getByRole('textbox').fill('右侧的评论')
  for (const width of [1680, 1000, 780]) {
    await page.setViewportSize({ width, height: 900 })
    const boxes = await readme.evaluate((section) => {
      const pair = section.querySelector('[data-diff-pair]')!
      const [l, r] = Array.from(pair.children, cell => cell.getBoundingClientRect())
      const [a, b] = Array.from(section.querySelectorAll('[data-forge-comment]'), form => form.getBoundingClientRect())
      return { l: [l!.left, l!.right], r: [r!.left, r!.right], a: [a!.left, a!.right, a!.top], b: [b!.left, b!.right, b!.top] }
    })
    // Each comment stays inside its side's column, and both share one row.
    expect(boxes.a[0]!).toBeGreaterThan(boxes.l[0]!)
    expect(boxes.a[1]!).toBeLessThan(boxes.l[1]!)
    expect(boxes.b[0]!).toBeGreaterThan(boxes.r[0]!)
    expect(boxes.b[1]!).toBeLessThan(boxes.r[1]!)
    expect(boxes.a[2]).toBe(boxes.b[2])
  }
  await left.getByRole('button', { name: '取消', exact: true }).click()
  expect(await left.count()).toBe(0)
  expect(await right.getByRole('textbox').inputValue()).toBe('右侧的评论')
  expect(tripwire.pageErrors).toEqual([])
})

it.skipIf(MODE === 'record')('opens the local changes of a clean checkout and shows other branches: a worktree\'s with every scope, another\'s from its commits', async () => {
  const { scaffold, page, project, root, tripwire } = await launchPanel('web-e2e-forge-head-picker')
  await git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await git(project, 'checkout', '--quiet', '-b', 'topic')
  await writeFile(join(project, 'topic.md'), 'topic\n')
  await git(project, 'add', 'topic.md')
  await git(project, 'commit', '--quiet', '-m', 'topic')
  await git(project, 'checkout', '--quiet', 'main')
  // A worktree of the repository holds `cache` with one committed, one modified, and one untracked file.
  const cache = join(root, 'cache-tree')
  await git(project, 'worktree', 'add', '--quiet', '-b', 'cache', cache)
  await writeFile(join(cache, 'cache.md'), 'cache\n')
  await git(cache, 'add', 'cache.md')
  await git(cache, 'commit', '--quiet', '-m', 'cache')
  await writeFile(join(cache, 'cache.md'), 'cache\nedited\n')
  await writeFile(join(cache, 'draft.md'), 'draft\n')
  const { settled } = await sendPrompt(page, scaffold)
  await settled
  await showSessionPanel(page)

  // The Session's own checkout changes nothing, and its row still opens the view.
  const row = page.locator('[data-forge-local]')
  const open = row.getByRole('button', { name: '本地变更 · 0 个文件，新增 0 行，删除 0 行', exact: true })
  await open.waitFor({ timeout: 20_000 })
  expect(await row.locator('[data-row-part="trailing"]').textContent()).toBe('+0−0')
  await open.click()
  const view = page.locator('[data-forge-changes="local"]')
  const head = view.locator('[data-forge-head]')
  await expect.poll(async () => [await head.innerText(), await head.getAttribute('data-forge-head')], { timeout: 20_000 }).toEqual(['main', ''])
  expect(await shownPaths(view)).toEqual([])

  await head.click()
  const menu = page.locator('[data-forge-head-menu]')
  await menu.getByRole('menuitem', { name: 'topic', exact: true }).waitFor()
  expect(await menu.getByRole('group').evaluateAll(groups => groups.map(group => group.getAttribute('aria-label')))).toEqual(['当前会话', '本地分支', '远程分支'])
  // The branch a worktree has checked out carries the mark; the Session's checked-out branch is its own row.
  // Branches committed within one second list in either order.
  expect((await menu.getByRole('menuitem').allTextContents()).sort()).toEqual(['cache工作树', 'main当前会话', 'origin/main', 'release', 'topic'])
  await page.getByRole('searchbox', { name: '搜索分支', exact: true }).fill('top')
  await expect.poll(async () => await menu.getByRole('menuitem').allTextContents()).toEqual(['topic'])
  await menu.getByRole('menuitem', { name: 'topic', exact: true }).click()
  await view.locator('[data-forge-diff-file="topic.md"]').waitFor()
  // No worktree has `topic`, so its committed content shows in the branch scope alone.
  expect(await shownPaths(view)).toEqual(['topic.md'])
  expect(await head.getAttribute('data-forge-head')).toBe('refs/heads/topic')
  expect(await view.locator('[data-forge-scope]').count()).toBe(0)
  // Without a chosen base, another branch is compared with the Session's own branch.
  expect(await view.locator('[data-forge-base]').innerText()).toBe('main')

  // `cache` is read in its worktree: the branch scope counts the uncommitted files, and the other scopes apply.
  await head.click()
  await menu.getByRole('menuitem', { name: /^cache/ }).click()
  await view.locator('[data-forge-diff-file="draft.md"]').waitFor()
  expect(await shownPaths(view)).toEqual(['cache.md', 'draft.md'])
  expect(await head.getAttribute('data-forge-head')).toBe('refs/heads/cache')
  expect(await view.locator('[data-forge-base]').innerText()).toBe('main')
  await view.getByRole('button', { name: '分支', exact: true }).click()
  await page.getByRole('menuitem', { name: '未暂存', exact: true }).click()
  await view.locator('[data-forge-diff-file="draft.md"]').waitFor()
  expect(await shownPaths(view)).toEqual(['cache.md', 'draft.md'])
  // The one line edited in the worktree after the commit.
  expect(await view.locator('[data-forge-diff-file="cache.md"]').innerText()).toContain('+1\n−0')
  // Another worktree is read-only.
  expect(await view.locator('[data-forge-write], [data-forge-write-all]').count()).toBe(0)

  await head.click()
  await menu.getByRole('menuitem', { name: /^main/ }).click()
  await expect.poll(async () => await head.getAttribute('data-forge-head')).toBe('')
  expect(await view.locator('[data-forge-scope]').count()).toBe(1)
  expect(tripwire.pageErrors).toEqual([])
})
