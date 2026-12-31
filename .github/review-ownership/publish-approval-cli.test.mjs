import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { assertNoApprovalCheckRequests, comment, credentialProbe, operatorEvent, operatorResponse } from './review-fixtures.mjs'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('publish-approval.mjs', import.meta.url))

const READ_TOKEN = 'app-read-test-token'
const TEAM_READ_TOKEN = 'app-team-read-test-token'
const COMMENT_TOKEN = 'approval-app-test-token'
const REVIEW_TOKEN = 'machine-user-test-token'
const TOKEN_ROLES = new Map([
  [READ_TOKEN, 'read'],
  [TEAM_READ_TOKEN, 'team'],
  [COMMENT_TOKEN, 'comment'],
  [REVIEW_TOKEN, 'review'],
])
const APPROVAL_BOT = { id: 345_756_341, login: 'dsh-weighted-approval[bot]' }
const ACTIONS_BOT = { id: 41_898_282, login: 'github-actions[bot]' }
const MACHINE = { id: 359_032_549, login: 'deepseek-ai-harness' }
const HUMAN = { id: 4, login: 'turtle1999' }
const PRODUCT_HUMAN = { id: 5, login: 'product-reviewer' }
const REPO = 'example/test'
const SHA = '1'.repeat(40)
const MARKER = '<!-- weighted-approval -->'

async function createGitRemote({
  filesBefore = { 'docs/guide.md': 'before\n' },
  filesAfter = { 'docs/guide.md': 'after\n' },
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-approval-cli-git-'))
  const work = join(root, 'work')
  const remoteRoot = join(root, 'remote')
  const bare = join(remoteRoot, `${REPO}.git`)
  await mkdir(work, { recursive: true })
  await mkdir(dirname(bare), { recursive: true })
  const git = (cwd, ...args) => exec('git', ['-C', cwd, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).then(({ stdout }) => stdout.trim())
  await git(work, 'init', '-q')
  await git(work, 'config', 'user.name', 'CLI Fixture')
  await git(work, 'config', 'user.email', 'cli@example.invalid')
  await git(work, 'config', 'commit.gpgsign', 'false')
  await git(work, 'config', 'core.hooksPath', join(root, 'no-hooks'))
  for (const [rel, content] of Object.entries(filesBefore)) {
    const full = join(work, rel)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
  await git(work, 'add', '-A')
  await git(work, 'commit', '-qm', 'base')
  const baseSha = await git(work, 'rev-parse', 'HEAD')
  for (const [rel, content] of Object.entries(filesAfter)) {
    const full = join(work, rel)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
  await git(work, 'add', '-A')
  await git(work, 'commit', '-qm', 'head')
  const headSha = await git(work, 'rev-parse', 'HEAD')
  await exec('git', ['clone', '--bare', '-q', work, bare])
  await git(bare, 'update-ref', 'refs/heads/master', baseSha)
  await git(bare, 'update-ref', 'refs/pull/7/head', headSha)
  return { root, serverUrl: pathToFileURL(remoteRoot).href, baseSha, headSha }
}
const REVIEW_RESULT = JSON.stringify({
  schemaVersion: 1,
  complete: true,
  markdown: '### Review coverage\n\nAll review areas are covered.',
})

const humanReview = (state = 'APPROVED', id = 10) => ({
  id,
  user: { ...HUMAN },
  state,
  commit_id: SHA,
  submitted_at: '2026-12-01T00:00:00Z',
})
const machineReview = (state = 'APPROVED', id = 200) => ({
  id,
  user: { ...MACHINE },
  state,
  commit_id: SHA,
  submitted_at: '2026-12-01T00:00:00Z',
  body: `${MARKER}\nWeighted approval satisfied.`,
})

const pageOf = (url, records) => {
  const perPage = Number(url.searchParams.get('per_page') ?? 100)
  const page = Number(url.searchParams.get('page') ?? 1)
  return records.slice((page - 1) * perPage, page * perPage)
}

// The stub owns three credentials with disjoint route permissions: the read token reads the
// repository, the approval App installation token maintains the status comment, and the machine PAT
// identifies itself and writes reviews. A request on another credential's route, or with no
// recognized token, is rejected.
async function startStub(t, initialState = {}) {
  const remote = initialState.gitRemote
  const headSha = initialState.pull?.head?.sha ?? remote?.headSha ?? SHA
  const state = {
    pull: {
      number: 7,
      state: 'open',
      draft: false,
      title: 'Update the guide',
      base: { ref: remote ? 'master' : 'stack-parent' },
      head: { sha: headSha },
      user: { login: 'author', node_id: 'author-node' },
      ...initialState.pull,
    },
    reviews: [],
    comments: [],
    events: [],
    teamMembers: { 'product-approvers': [{ ...PRODUCT_HUMAN }], 'tech-approvers': [{ ...HUMAN }] },
    permissions: {},
    identity: { ...MACHINE },
    createdBy: { ...APPROVAL_BOT },
    denyCommentWrite: false,
    denyDismissal: false,
    ...initialState,
  }
  if (!state.pull.base) state.pull.base = { ref: 'stack-parent' }
  const requests = []
  let nextId = 1000
  const readBody = async req => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    return Buffer.concat(chunks).toString('utf8')
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const path = url.pathname.replace(`/repos/${REPO}`, '')
    const method = req.method
    const authorization = req.headers.authorization
    const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined
    const role = TOKEN_ROLES.get(token) ?? 'anonymous'
    const raw = await readBody(req)
    const body = raw ? JSON.parse(raw) : undefined
    requests.push({ role, method, path, body })
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(value === undefined ? '' : JSON.stringify(value))
    }
    const forbidden = () => send(403, { message: 'Resource not accessible by integration' })
    if (role === 'anonymous') return send(401, { message: 'Bad credentials' })

    if (role === 'read') {
      if (method === 'GET' && path === '/pulls/7') return send(200, state.pull)
      if (method === 'GET' && path === '/pulls/7/reviews') return send(200, pageOf(url, state.reviews))
      if (method === 'GET' && path === '/issues/7/comments') return send(200, pageOf(url, state.comments))
      if (method === 'GET' && path === '/issues/7/events') return send(200, pageOf(url, state.events))
      const permission = /^\/collaborators\/([^/]+)\/permission$/u.exec(path)
      if (method === 'GET' && permission) {
        return send(200, { permission: state.permissions[decodeURIComponent(permission[1]).toLowerCase()] ?? 'write' })
      }
      if (method === 'POST' && path === '/graphql') {
        if (body.variables.login) return send(200, operatorResponse(state.pull.body))
        if ((body?.variables?.ids ?? []).length > 0) {
          const nodes = body.variables.ids.map(id => {
            const entry = state.comments.find(record => record.node_id === id)
            return entry === undefined ? null : {
              id, body: entry.body, createdAt: entry.created_at,
              author: { id: entry.user.node_id }, lastEditedAt: null, editor: null,
            }
          })
          return send(200, { data: { nodes } })
        }
        return send(200, {
          data: { repository: { pullRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } },
        })
      }
      return forbidden()
    }

    if (role === 'team') {
      const teamRoute = /^\/orgs\/example\/teams\/([^/]+)\/members$/u.exec(url.pathname)
      if (method === 'GET' && teamRoute) {
        const slug = decodeURIComponent(teamRoute[1])
        const members = state.teamMembers[slug]
        if (!members) return send(404, { message: 'Not Found' })
        return send(200, pageOf(url, members))
      }
      return forbidden()
    }

    if (role === 'comment') {
      if (state.denyCommentWrite) return forbidden()
      if (method === 'POST' && path === '/issues/7/comments') {
        const record = {
          id: nextId++, user: { ...state.createdBy }, body: body.body, created_at: '2026-12-01T00:00:00Z',
        }
        state.comments.push(record)
        return send(201, record)
      }
      const commentEdit = /^\/issues\/comments\/([0-9]+)$/u.exec(path)
      if (commentEdit && method === 'PATCH') {
        const record = state.comments.find(entry => entry.id === Number(commentEdit[1]))
        if (!record) return send(404, { message: 'Not Found' })
        record.body = body.body
        return send(200, record)
      }
      if (commentEdit && method === 'DELETE') {
        const index = state.comments.findIndex(entry => entry.id === Number(commentEdit[1]))
        if (index < 0) return send(404, { message: 'Not Found' })
        state.comments.splice(index, 1)
        res.writeHead(204)
        res.end()
        return
      }
      return forbidden()
    }

    if (method === 'GET' && path === '/user') return send(200, state.identity)
    if (method === 'POST' && path === '/pulls/7/reviews') {
      const record = {
        id: nextId++, user: { ...state.identity }, state: 'APPROVED', commit_id: body.commit_id,
        submitted_at: '2026-12-01T00:00:00Z', body: body.body,
      }
      state.reviews.push(record)
      return send(201, record)
    }
    const dismissal = /^\/pulls\/7\/reviews\/([0-9]+)\/dismissals$/u.exec(path)
    if (dismissal && method === 'PUT') {
      if (state.denyDismissal) return forbidden()
      const record = state.reviews.find(entry => entry.id === Number(dismissal[1]))
      if (!record) return send(404, { message: 'Not Found' })
      record.state = 'DISMISSED'
      return send(200, record)
    }
    return forbidden()
  })
  server.listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject))
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  return {
    state,
    requests,
    serverUrl: remote?.serverUrl,
    headSha,
    url: `http://127.0.0.1:${server.address().port}`,
    requestsFor: role => requests.filter(entry => entry.role === role),
  }
}

function eventFor(stub, route) {
  const pull = { ...stub.state.pull }
  const repository = { full_name: REPO, default_branch: 'master' }
  if (route === 'pull_request_target') {
    return { repository, action: 'synchronize', pull_request: pull }
  }
  if (route === 'issue_comment') {
    return {
      repository,
      action: 'created',
      issue: { number: 7, pull_request: {}, state: 'open' },
      comment: { id: 55, body: '/delegate @writer' },
    }
  }
  if (route === 'workflow_run') {
    return {
      repository,
      workflow_run: {
        path: '.github/workflows/weighted-approval-review-event.yml',
        event: 'pull_request_review',
        conclusion: 'success',
        head_sha: SHA,
        display_title: 'weighted-approval-review-event:7',
        pull_requests: [{ number: 7 }],
      },
    }
  }
  if (route === 'workflow_dispatch') return { repository, inputs: { pull_number: '7' } }
  throw new Error(`unknown route ${route}`)
}

async function eventDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-approval-app-read-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

function runCli(stub, eventPath, overrides = {}) {
  const env = {
    PATH: process.env.PATH,
    GITHUB_API_URL: stub.url,
    GITHUB_SERVER_URL: stub.serverUrl,
    GITHUB_EVENT_PATH: eventPath,
    READ_TOKEN,
    COMMENT_TOKEN,
    COMMENT_APP_SLUG: 'dsh-weighted-approval',
    APPROVAL_TOKEN: REVIEW_TOKEN,
    REVIEW_RESULT_JSON: REVIEW_RESULT,
    REVIEW_RESULT_HEAD_SHA: stub.headSha,
    REVIEW_RESULT_AUTHOR: stub.state.pull.user.login,
    DSH_APPROVAL_REVIEW_SCOPE: '7',
    ...overrides,
  }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key]
  }
  return exec(process.execPath, [cli], { env }).finally(() => assertNoApprovalCheckRequests(stub.requests))
}

test('publishes the pending comment with the approval App token on every event route', async t => {
  const directory = await eventDirectory(t)
  for (const route of ['pull_request_target', 'issue_comment', 'workflow_run', 'workflow_dispatch']) {
    const stub = await startStub(t)
    const eventPath = join(directory, `${route}.json`)
    await writeFile(eventPath, JSON.stringify(eventFor(stub, route)))
    const { stdout, stderr } = await runCli(stub, eventPath)
    assert.equal(stderr, '', route)
    assert.match(stdout, /0\/2/u, route)
    assert.equal(stub.state.comments.length, 1, route)
    const created = stub.state.comments[0]
    assert.equal(created.user.id, APPROVAL_BOT.id, route)
    assert.equal(created.user.login, APPROVAL_BOT.login, route)
    assert.equal(created.body.split('\n', 1)[0], MARKER, route)
    assert.match(created.body, /0\/2 points/u, route)
    assert.match(created.body, /2 more approval points are required/u, route)
    assert.match(created.body, /## \(Optional\) Review coverage\n\nAll review areas are covered\./u, route)
    assert.deepEqual(stub.requestsFor('review'), [], route)
    assert.ok(!stub.requests.some(request => request.path === '/user'), route)
    assert.ok(stub.requestsFor('read').every(request => request.method === 'GET'
      || (request.method === 'POST' && request.path === '/graphql')), route)
    assert.deepEqual(stub.requestsFor('comment').map(request => `${request.method} ${request.path}`), [
      'POST /issues/7/comments',
    ], route)
  }
})

test('refreshes the Operator on the same head and retracts an approval that relied on their vote', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t, { reviews: [machineReview(), humanReview()] })
  const eventPath = join(directory, 'edited.json')
  const { user, body } = operatorEvent().pull_request
  Object.assign(stub.state.pull, { user, body: 'Operator: @previous' })
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'pull_request_target')))
  stub.state.pull.body = body
  await runCli(stub, eventPath, { REVIEW_RESULT_AUTHOR: 'previous' })
  assert.equal(stub.state.reviews[0].state, 'DISMISSED')
  assert.equal(stub.state.reviews[1].state, 'APPROVED')
  assert.match(stub.state.comments[0].body, /Counted approvals:\n- \(none\)\n\nOperator: @Turtle1999/u)
  assert.doesNotMatch(stub.state.comments[0].body, /Operator approval required/u)
  assert.match(stub.state.comments[0].body, /Review coverage\n\nUnavailable/u)
  assert.ok(stub.requestsFor('read').some(request => request.body?.variables?.login === 'turtle1999'))

  stub.state.reviews.push({ ...humanReview('APPROVED', 12), user: { id: 6, login: 'CreatixChu' } })
  await runCli(stub, eventPath, {
    REVIEW_RESULT_AUTHOR: 'turtle1999',
    REVIEW_RESULT_JSON: JSON.stringify({
      schemaVersion: 1,
      complete: false,
      markdown: '### Review coverage\n\nReview needed: docs-reviewer',
    }),
  })
  assert.match(stub.state.reviews.at(-1).body, /- @CreatixChu: 2 points\n\nOperator: @Turtle1999/u)
  assert.equal(stub.state.comments.length, 1)
  assert.match(stub.state.comments[0].body, /Review coverage\n\nReview needed: docs-reviewer/u)
  assert.match(stub.state.comments[0].body, /The weighted approval policy is satisfied\./u)
  stub.state.pull.body = ''
  await assert.rejects(runCli(stub, eventPath), /requires exactly one line/u)
  assert.equal(stub.state.reviews.at(-1).state, 'DISMISSED')
  assert.deepEqual(stub.state.comments, [])
})

test('keeps the machine PAT for review writes and the approval App token for the comment lifecycle', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t)
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))

  await runCli(stub, eventPath)
  assert.equal(stub.state.comments.length, 1)
  assert.equal(stub.state.comments[0].user.id, APPROVAL_BOT.id)
  assert.equal(stub.state.comments[0].user.login, APPROVAL_BOT.login)
  assert.equal(stub.state.comments[0].body.split('\n', 1)[0], MARKER)
  assert.deepEqual(stub.requestsFor('review'), [])
  assert.deepEqual(stub.requestsFor('comment').map(request => `${request.method} ${request.path}`), [
    'POST /issues/7/comments',
  ])

  stub.requests.length = 0
  stub.state.reviews.push({ ...humanReview('CHANGES_REQUESTED'), id: 11, user: { id: 12, login: 'blocker' } })
  await runCli(stub, eventPath)
  assert.equal(stub.state.comments.length, 1)
  assert.match(stub.state.comments[0].body, /^## Blocking change requests\n\n- @blocker$/mu)
  assert.deepEqual(stub.requestsFor('comment').map(request => `${request.method} ${request.path}`), [
    'PATCH /issues/comments/1000',
  ])
  assert.deepEqual(stub.requestsFor('review'), [])
  stub.state.reviews = stub.state.reviews.filter(entry => entry.id !== 11)

  stub.requests.length = 0
  stub.state.reviews.push(humanReview())
  await runCli(stub, eventPath)
  const approval = stub.state.reviews.find(entry => entry.user.id === MACHINE.id)
  assert.equal(approval.state, 'APPROVED')
  assert.equal(approval.commit_id, SHA)
  assert.equal(approval.body.split('\n', 1)[0], MARKER)
  assert.equal(stub.state.comments.length, 0)
  assert.deepEqual(stub.requestsFor('review').map(request => `${request.method} ${request.path}`), [
    'GET /user',
    'POST /pulls/7/reviews',
  ])
  assert.deepEqual(stub.requestsFor('comment').map(request => `${request.method} ${request.path}`), [
    'DELETE /issues/comments/1000',
  ])

  stub.requests.length = 0
  stub.state.reviews = stub.state.reviews.filter(entry => entry.id !== 10)
  await runCli(stub, eventPath)
  assert.equal(approval.state, 'DISMISSED')
  assert.equal(stub.state.comments.length, 1)
  assert.equal(stub.state.comments[0].user.id, APPROVAL_BOT.id)
  assert.deepEqual(stub.requestsFor('review').map(request => `${request.method} ${request.path}`), [
    'GET /user',
    'PUT /pulls/7/reviews/1001/dismissals',
  ])
  assert.deepEqual(stub.requestsFor('comment').map(request => `${request.method} ${request.path}`), [
    'POST /issues/7/comments',
  ])
  assert.ok(stub.requestsFor('read').every(request => request.path !== '/user'))
  assert.ok(stub.requestsFor('read').every(request => request.method === 'GET' || request.path === '/graphql'))
  assert.ok(stub.requestsFor('review').every(request => request.path === '/user'
    || (request.method === 'POST' && request.path === '/pulls/7/reviews')
    || (request.method === 'PUT' && request.path.endsWith('/dismissals'))))
})

test('ignores marked comments from other accounts and updates only its own', async t => {
  const directory = await eventDirectory(t)
  const at = '2026-11-30T00:00:00Z'
  const stub = await startStub(t, {
    comments: [
      { id: 80, user: { ...APPROVAL_BOT }, body: `A maintainer quoted this status:\n\n${MARKER}\n## Weighted approval: 1/2 points`, created_at: at },
      { id: 81, user: { ...ACTIONS_BOT }, body: `${MARKER}\n## Weighted approval: 0/2 points`, created_at: at },
      { id: 82, user: { ...MACHINE }, body: `${MARKER}\n## Weighted approval: 0/2 points`, created_at: at },
      { id: 83, user: { id: 77, login: 'reviewer' }, body: `${MARKER}\n## Weighted approval: 0/2 points`, created_at: at },
      { id: 84, user: { ...APPROVAL_BOT }, body: `${MARKER}\nold status`, created_at: at },
    ],
  })
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await runCli(stub, eventPath)

  assert.deepEqual(stub.requestsFor('comment').map(request => `${request.method} ${request.path}`), [
    'PATCH /issues/comments/84',
  ])
  for (const id of [80, 81, 82, 83]) {
    assert.ok(!stub.requests.some(request => request.path === `/issues/comments/${id}`), id)
  }
  assert.equal(stub.state.comments.length, 5)
  assert.match(stub.state.comments[4].body, /0\/2 points/u)
})

test('keeps the status comment after approval while review coverage is incomplete', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t, { reviews: [humanReview()] })
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await runCli(stub, eventPath, {
    REVIEW_RESULT_JSON: JSON.stringify({
      schemaVersion: 1,
      complete: false,
      markdown: '### Review coverage\n\nReview needed: reviewer',
    }),
  })
  assert.equal(stub.state.reviews.find(entry => entry.user.id === MACHINE.id)?.state, 'APPROVED')
  assert.equal(stub.state.comments.length, 1)
  assert.match(stub.state.comments[0].body, /## \(Optional\) Review coverage\n\nReview needed: reviewer/u)
  assert.match(stub.state.comments[0].body, /The weighted approval policy is satisfied\./u)
  assert.ok(!stub.requestsFor('comment').some(request => request.method === 'DELETE'))
})

test('ignores a review result computed for another head', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t)
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await runCli(stub, eventPath, { REVIEW_RESULT_HEAD_SHA: '2'.repeat(40) })
  assert.equal(stub.state.comments.length, 1)
  assert.match(stub.state.comments[0].body, /## \(Optional\) Review coverage\n\nUnavailable: this evaluation did not produce a review result\./u)
  assert.doesNotMatch(stub.state.comments[0].body, /All review areas are covered/u)
})

test('removes every write credential from the environment before evaluation', async t => {
  const directory = await eventDirectory(t)
  const { nodeOptions, output } = await credentialProbe(directory)
  const stub = await startStub(t)
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await runCli(stub, eventPath, {
    NODE_OPTIONS: nodeOptions,
    DSH_CREDENTIAL_PROBE: output,
    DELEGATION_TOKEN: 'delegation-test-token',
    LEGACY_WRITE_TOKEN: 'legacy-write-test-token',
    DECISION_TOKEN: 'decision-check-test-token',
  })
  assert.equal(stub.state.comments.length, 1)
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), {
    READ_TOKEN,
    APPROVAL_TOKEN: null,
    COMMENT_TOKEN: null,
    DECISION_TOKEN: null,
    DELEGATION_TOKEN: null,
    LEGACY_WRITE_TOKEN: null,
  })
})

test('fails before any request when READ_TOKEN is missing even if a job token is supplied', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t)
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await assert.rejects(
    runCli(stub, eventPath, { READ_TOKEN: undefined, GITHUB_TOKEN: 'unrelated-job-token' }),
    /READ_TOKEN is not set/u,
  )
  assert.deepEqual(stub.requests, [])
})

test('reads repository state with the App installation token while a job token is present', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t)
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await runCli(stub, eventPath, { GITHUB_TOKEN: 'unrelated-job-token' })
  assert.equal(stub.state.comments.length, 1)
  assert.equal(stub.state.comments[0].user.id, APPROVAL_BOT.id)
  assert.ok(stub.requests.length > 0)
  assert.ok(stub.requests.every(request => request.role !== 'anonymous'))
  assert.ok(stub.requestsFor('read').length > 0)
  assert.deepEqual(stub.requestsFor('review'), [])
})

test('fails before dismissing when the machine PAT is missing', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t, { reviews: [machineReview()] })
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await assert.rejects(runCli(stub, eventPath, { APPROVAL_TOKEN: undefined }), /APPROVAL_TOKEN is not set/u)
  assert.equal(stub.state.reviews[0].state, 'APPROVED')
  assert.equal(stub.state.comments.length, 0)
  assert.deepEqual(stub.requestsFor('review'), [])
  assert.deepEqual(stub.requestsFor('comment'), [])
  assert.ok(stub.requests.every(request => request.method === 'GET' || request.path === '/graphql'))
})

test('leaves the status comment untouched when the approval dismissal fails', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t, {
    reviews: [machineReview()],
    comments: [{ id: 90, user: { ...APPROVAL_BOT }, body: `${MARKER}\nold status`, created_at: '2026-11-30T00:00:00Z' }],
    denyDismissal: true,
  })
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await assert.rejects(runCli(stub, eventPath), /returned 403/u)
  assert.equal(stub.state.reviews[0].state, 'APPROVED')
  assert.equal(stub.state.comments.length, 1)
  assert.equal(stub.state.comments[0].body, `${MARKER}\nold status`)
  assert.deepEqual(stub.requestsFor('comment'), [])
  assert.deepEqual(stub.requestsFor('review').map(request => `${request.method} ${request.path}`), [
    'GET /user',
    'PUT /pulls/7/reviews/200/dismissals',
  ])
})

test('fails before a review write when the PAT identity is wrong', async t => {
  const directory = await eventDirectory(t)
  for (const identity of [
    { ...ACTIONS_BOT },
    { id: MACHINE.id, login: 'someone-else' },
    { id: 1, login: MACHINE.login },
    null,
  ]) {
    const stub = await startStub(t, {
      reviews: [humanReview()],
      comments: [{ id: 90, user: { ...APPROVAL_BOT }, body: `${MARKER}\nold status`, created_at: '2026-11-30T00:00:00Z' }],
      identity,
    })
    const eventPath = join(directory, `dispatch-${identity?.id ?? 'null'}-${identity?.login ?? 'null'}.json`)
    await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
    await assert.rejects(runCli(stub, eventPath), /not the @deepseek-ai-harness machine user/u)
    assert.deepEqual(stub.requestsFor('review').map(request => `${request.method} ${request.path}`), ['GET /user'])
    assert.ok(!stub.requests.some(request => request.method === 'POST' && request.path === '/pulls/7/reviews'))
    assert.ok(!stub.requests.some(request => request.method === 'DELETE' && request.path === '/issues/comments/90'))
    assert.deepEqual(stub.requestsFor('comment'), [])
    assert.equal(stub.state.comments.length, 1)
    assert.equal(stub.state.reviews.length, 1)
  }
})

test('fails loudly when the approval App token cannot write the status comment', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t, { denyCommentWrite: true })
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await assert.rejects(runCli(stub, eventPath), /returned 403/u)
  assert.equal(stub.state.comments.length, 0)
  assert.deepEqual(stub.requestsFor('review'), [])
})

test('rejects a missing or foreign mint identity before creating, editing, or deleting a comment', async t => {
  const directory = await eventDirectory(t)
  for (const [slug, existing, draft] of [[undefined, false, false], ['different-app', true, false], ['different-app', true, true]]) {
    const comments = existing ? [{ id: 90, user: APPROVAL_BOT, body: `${MARKER}\nold status` }] : []
    const stub = await startStub(t, { reviews: [machineReview()], comments })
    stub.state.pull.draft = draft
    const eventPath = join(directory, 'dispatch.json')
    await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
    await assert.rejects(runCli(stub, eventPath, { COMMENT_APP_SLUG: slug }), /COMMENT_APP_SLUG/u)
    assert.deepEqual(stub.requestsFor('comment'), [])
    assert.equal(stub.state.reviews[0].state, 'DISMISSED')
  }
})

test('fails when the comment token creates the comment under another account', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t, { createdBy: { ...ACTIONS_BOT } })
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await assert.rejects(runCli(stub, eventPath), /was not created by the @dsh-weighted-approval\[bot\] App account/u)
  assert.equal(stub.state.comments.length, 1)
  assert.equal(stub.state.comments[0].user.id, ACTIONS_BOT.id)
  assert.deepEqual(stub.requestsFor('review'), [])
  assert.deepEqual(stub.requestsFor('comment').map(request => `${request.method} ${request.path}`), [
    'POST /issues/7/comments',
  ])
})

test('dismisses a stale approval before failing without the comment token', async t => {
  const directory = await eventDirectory(t)

  const pending = await startStub(t, { reviews: [machineReview()] })
  const pendingEvent = join(directory, 'pending.json')
  await writeFile(pendingEvent, JSON.stringify(eventFor(pending, 'workflow_dispatch')))
  await assert.rejects(runCli(pending, pendingEvent, { COMMENT_TOKEN: undefined }), /COMMENT_TOKEN is not set/u)
  assert.equal(pending.state.reviews[0].state, 'DISMISSED')
  assert.equal(pending.state.comments.length, 0)
  assert.deepEqual(pending.requestsFor('comment'), [])
  assert.deepEqual(pending.requestsFor('review').map(request => `${request.method} ${request.path}`), [
    'GET /user',
    'PUT /pulls/7/reviews/200/dismissals',
  ])

  const draft = await startStub(t, {
    pull: {
      number: 7,
      state: 'open',
      draft: true,
      title: 'Update the guide',
      head: { sha: SHA },
      user: { login: 'turtle2099', node_id: 'author-node' },
    },
    reviews: [machineReview()],
    comments: [{ id: 91, user: { ...APPROVAL_BOT }, body: `${MARKER}\nold status`, created_at: '2026-11-30T00:00:00Z' }],
  })
  const draftEvent = join(directory, 'draft.json')
  await writeFile(draftEvent, JSON.stringify(eventFor(draft, 'workflow_dispatch')))
  await assert.rejects(runCli(draft, draftEvent, { COMMENT_TOKEN: undefined }), /COMMENT_TOKEN is not set/u)
  assert.equal(draft.state.reviews[0].state, 'DISMISSED')
  assert.equal(draft.state.comments.length, 1)
  assert.deepEqual(draft.requestsFor('comment'), [])
  assert.deepEqual(draft.requestsFor('review').map(request => `${request.method} ${request.path}`), [
    'GET /user',
    'PUT /pulls/7/reviews/200/dismissals',
  ])
})

test('does not require the comment token when no comment mutation is needed', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t)
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await runCli(stub, eventPath)
  assert.equal(stub.state.comments.length, 1)
  const body = stub.state.comments[0].body
  stub.requests.length = 0

  const { stderr } = await runCli(stub, eventPath, { COMMENT_TOKEN: undefined })
  assert.equal(stderr, '')
  assert.equal(stub.state.comments.length, 1)
  assert.equal(stub.state.comments[0].body, body)
  assert.deepEqual(stub.requestsFor('comment'), [])

  const holding = await startStub(t, { reviews: [humanReview()] })
  const holdingEvent = join(directory, 'holding.json')
  await writeFile(holdingEvent, JSON.stringify(eventFor(holding, 'workflow_dispatch')))
  const success = await runCli(holding, holdingEvent, { COMMENT_TOKEN: undefined })
  assert.equal(success.stderr, '')
  assert.equal(holding.state.comments.length, 0)
  assert.deepEqual(holding.requestsFor('comment'), [])
  assert.ok(holding.state.reviews.some(entry => entry.user.id === MACHINE.id && entry.state === 'APPROVED'))
})

test('reads pull request, reviews, comments, permissions, and delegation with the read token', async t => {
  const directory = await eventDirectory(t)
  const delegation = comment('turtle1999', '/delegate @writer')
  const stub = await startStub(t, {
    reviews: [{ ...humanReview(), submitted_at: '2026-11-30T00:00:00Z' }],
    comments: [{ ...delegation, created_at: '2026-12-01T00:00:00Z' }],
  })
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await runCli(stub, eventPath)

  const graphql = stub.requests.filter(request => request.path === '/graphql' && request.body.variables.ids)
  assert.equal(graphql.length, 1)
  assert.equal(graphql[0].role, 'read')
  assert.deepEqual(graphql[0].body.variables.ids, [delegation.node_id])
  assert.ok(stub.requests.some(request => request.role === 'read' && request.path === '/pulls/7'))
  assert.ok(stub.requests.some(request => request.role === 'read' && request.path === '/pulls/7/reviews'))
  assert.ok(stub.requests.some(request => request.role === 'read' && request.path === '/issues/7/comments'))
  assert.ok(stub.requests.some(request => request.role === 'read' && request.path === '/collaborators/turtle1999/permission'))
  assert.ok(stub.requests.some(request => request.role === 'read' && request.path === '/collaborators/writer/permission'))
  assert.deepEqual(stub.requestsFor('review'), [])
  assert.equal(stub.state.comments.length, 2)
  assert.equal(stub.state.comments[1].user.id, APPROVAL_BOT.id)
})

test('reads merged author history with the read token', async t => {
  const directory = await eventDirectory(t)
  const stub = await startStub(t, {
    pull: {
      number: 7,
      state: 'open',
      draft: false,
      title: 'Update the guide',
      head: { sha: SHA },
      user: { login: 'fresh-author', node_id: 'fresh-author-node' },
    },
  })
  const eventPath = join(directory, 'dispatch.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  await runCli(stub, eventPath)

  const graphql = stub.requests.filter(request => request.path === '/graphql')
  assert.equal(graphql.length, 1)
  assert.equal(graphql[0].role, 'read')
  assert.match(graphql[0].body.query, /pullRequests\(states: MERGED/u)
  assert.deepEqual(graphql[0].body.variables, { owner: 'example', name: 'test', after: null })
  assert.equal(stub.state.comments.length, 1)
  assert.equal(stub.state.comments[0].user.id, APPROVAL_BOT.id)
  assert.match(stub.state.comments[0].body, /0\/2 points/u)
  assert.deepEqual(stub.requestsFor('review'), [])
})

test('the stub rejects each credential on the other credentials routes', async t => {
  const stub = await startStub(t)
  const call = (token, method, path, body) => fetch(`${stub.url}/repos/${REPO}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  assert.equal((await call(READ_TOKEN, 'GET', '/pulls/7')).status, 200)
  assert.equal((await fetch(`${stub.url}/orgs/example/teams/product-approvers/members`, {
    headers: { Authorization: `Bearer ${READ_TOKEN}` },
  })).status, 403)
  assert.equal((await fetch(`${stub.url}/orgs/example/teams/product-approvers/members`, {
    headers: { Authorization: `Bearer ${TEAM_READ_TOKEN}` },
  })).status, 200)
  assert.equal((await call(TEAM_READ_TOKEN, 'GET', '/pulls/7')).status, 403)
  assert.equal((await call(READ_TOKEN, 'GET', '/user')).status, 403)
  assert.equal((await call(READ_TOKEN, 'POST', '/issues/7/comments', { body: MARKER })).status, 403)
  assert.equal((await call(COMMENT_TOKEN, 'GET', '/pulls/7')).status, 403)
  assert.equal((await call(COMMENT_TOKEN, 'GET', '/user')).status, 403)
  assert.equal((await call(COMMENT_TOKEN, 'POST', '/pulls/7/reviews', { event: 'APPROVE', commit_id: SHA, body: MARKER })).status, 403)
  assert.equal((await call(COMMENT_TOKEN, 'PUT', '/pulls/7/reviews/1/dismissals', { event: 'DISMISS' })).status, 403)
  assert.equal((await call(REVIEW_TOKEN, 'GET', '/pulls/7')).status, 403)
  assert.equal((await call(REVIEW_TOKEN, 'GET', '/issues/7/comments')).status, 403)
  assert.equal((await call(REVIEW_TOKEN, 'POST', '/issues/7/comments', { body: MARKER })).status, 403)
  assert.equal((await call(REVIEW_TOKEN, 'GET', '/user')).status, 200)
  assert.equal((await fetch(`${stub.url}/repos/${REPO}/pulls/7`)).status, 401)
})

test('rejects a review scope that is unset, another pull request, or malformed before any write', async t => {
  const directory = await eventDirectory(t)
  for (const [label, scope, message] of [
    ['unset', undefined, /DSH_APPROVAL_REVIEW_SCOPE is not set/u],
    ['empty', '', /DSH_APPROVAL_REVIEW_SCOPE is not set/u],
    ['another pull request', '8', /selects pull request #8, not #7/u],
    ['leading zero', '07', /must be 'all' or a canonical pull-request number/u],
    ['suffix', '7x', /must be 'all' or a canonical pull-request number/u],
    ['surrounding whitespace', ' 7', /must be 'all' or a canonical pull-request number/u],
    ['uppercase all', 'ALL', /must be 'all' or a canonical pull-request number/u],
    ['unsafe integer', '99999999999999999999', /must be 'all' or a canonical pull-request number/u],
  ]) {
    const stub = await startStub(t)
    const eventPath = join(directory, `${label}.json`)
    await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
    await assert.rejects(runCli(stub, eventPath, { DSH_APPROVAL_REVIEW_SCOPE: scope }), message, label)
    assert.equal(stub.state.comments.length, 0, label)
    assert.equal(stub.state.reviews.length, 0, label)
    assert.deepEqual(stub.requestsFor('comment'), [], label)
    assert.ok(stub.requests.every(request => request.method === 'GET'), label)
  }

  for (const scope of ['all', '7']) {
    const stub = await startStub(t)
    const eventPath = join(directory, `scope-${scope}.json`)
    await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
    await runCli(stub, eventPath, { DSH_APPROVAL_REVIEW_SCOPE: scope })
    assert.deepEqual(stub.state.comments.map(entry => entry.user.id), [APPROVAL_BOT.id], scope)
    assert.deepEqual(stub.requestsFor('review'), [], scope)
  }
})

for (const { name, path, reviewer, missing } of [
  {
    name: 'no-tech-changes',
    path: 'docs/guide.md',
    reviewer: { id: 6, login: 'imccyu' },
    missing: /## Tech approval required/u,
  },
  {
    name: 'no-product-changes',
    path: 'packages/client/modules/src/index.ts',
    reviewer: HUMAN,
    missing: /## Product approval required/u,
  },
]) {
  test(`retracts approval after removing [${name}] from the live title despite the stale event and matching label`, async t => {
    const directory = await eventDirectory(t)
    const gitRemote = await createGitRemote({
      filesBefore: { [path]: 'before\n' },
      filesAfter: { [path]: 'after\n' },
    })
    t.after(() => rm(gitRemote.root, { recursive: true, force: true }))
    const stub = await startStub(t, {
      gitRemote,
      reviews: [{ ...humanReview(), user: reviewer, commit_id: gitRemote.headSha }],
    })
    const title = stub.state.pull.title
    stub.state.pull.title = `[${name}] ${title}`
    stub.state.pull.labels = [{ name }]
    const eventPath = join(directory, 'edited.json')
    await writeFile(eventPath, JSON.stringify({
      ...eventFor(stub, 'pull_request_target'),
      action: 'edited',
      changes: { title: { from: title } },
    }))
    const env = {
      DSH_PRODUCT_APPROVAL_TEAM: 'product-approvers',
      TEAM_READ_TOKEN,
    }
    await runCli(stub, eventPath, env)
    const approval = stub.state.reviews.find(entry => entry.user.id === MACHINE.id)
    assert.equal(approval?.state, 'APPROVED')
    assert.equal(approval.commit_id, gitRemote.headSha)
    assert.ok(stub.requestsFor('read').some(entry => entry.path === '/issues/7/events'))

    stub.state.pull.title = title
    await runCli(stub, eventPath, env)
    assert.equal(approval.state, 'DISMISSED')
    assert.equal(stub.state.comments.length, 1)
    assert.match(stub.state.comments[0].body, missing)
    assert.ok(stub.state.comments[0].body.includes(path))
  })
}

test('requires Product approval to list a bundle by default even with [no-tech-change] and enough points', async t => {
  const path = 'packages/experimental/session-search/package.json'
  const patch = './cordis.patch.yml'
  const gitRemote = await createGitRemote({
    filesBefore: { [path]: JSON.stringify({ dsh: { bundle: { patch, listedByDefault: false } } }) },
    filesAfter: { [path]: JSON.stringify({ dsh: { bundle: { patch } } }) },
  })
  t.after(() => rm(gitRemote.root, { recursive: true, force: true }))
  const stub = await startStub(t, {
    gitRemote,
    reviews: [{ ...humanReview(), user: { id: 6, login: 'imccyu' }, commit_id: gitRemote.headSha }],
  })
  stub.state.pull.title = 'List Session search under Experimental [no-tech-change]'
  const eventPath = join(await eventDirectory(t), 'listing.json')
  await writeFile(eventPath, JSON.stringify(eventFor(stub, 'workflow_dispatch')))
  const env = { DSH_PRODUCT_APPROVAL_TEAM: 'product-approvers', TEAM_READ_TOKEN }

  await runCli(stub, eventPath, env)
  assert.equal(stub.state.reviews.find(entry => entry.user.id === MACHINE.id), undefined)
  const { body } = stub.state.comments[0]
  assert.match(body, /Weighted approval: 2\/2 points/u)
  assert.match(body, /Tech approval waived/u)
  assert.match(body, /## Product approval required/u)
  assert.match(body, /1 non-exempt product file changed/u)
  assert.ok(body.includes(path))

  stub.state.reviews.push({ ...humanReview('APPROVED', 11), user: PRODUCT_HUMAN, commit_id: gitRemote.headSha })
  await runCli(stub, eventPath, env)
  const approval = stub.state.reviews.find(entry => entry.user.id === MACHINE.id)
  assert.equal(approval?.state, 'APPROVED')
  assert.match(approval.body, /Product approval: @product-reviewer\./u)
  assert.equal(stub.state.comments.length, 0)
})

test('dynamically fetches Product Approver team members and exempts comment-only .ts edits while blocking non-comment .ts edits', async t => {
  const directory = await eventDirectory(t)
  const commentRemote = await createGitRemote({
    filesBefore: { 'packages/client/modules/src/index.ts': '/**\n * See implemented/a.md\n */\nexport const v = 1\n' },
    filesAfter: { 'packages/client/modules/src/index.ts': '/**\n * See archived/a.md\n */\nexport const v = 1\n' },
  })
  t.after(() => rm(commentRemote.root, { recursive: true, force: true }))
  const commentStub = await startStub(t, {
    gitRemote: commentRemote,
    reviews: [{ ...humanReview(), commit_id: commentRemote.headSha }],
  })
  const commentEvent = join(directory, 'comment-only.json')
  await writeFile(commentEvent, JSON.stringify(eventFor(commentStub, 'workflow_dispatch')))
  await runCli(commentStub, commentEvent, {
    DSH_PRODUCT_APPROVAL_TEAM: 'product-approvers',
    TEAM_READ_TOKEN,
  })
  const commentApproval = commentStub.state.reviews.find(entry => entry.user.id === MACHINE.id)
  assert.equal(commentApproval?.state, 'APPROVED')
  assert.match(String(commentApproval?.body), /Product approval: not required\./u)
  assert.deepEqual(commentStub.requestsFor('team').map(entry => `${entry.method} ${entry.path}`), [
    'GET /orgs/example/teams/product-approvers/members',
    'GET /orgs/example/teams/tech-approvers/members',
  ])

  const codeRemote = await createGitRemote({
    filesBefore: { 'packages/client/modules/src/index.ts': '// note\nexport const v = 1\n' },
    filesAfter: { 'packages/client/modules/src/index.ts': '// note\nexport const v = 2\n' },
  })
  t.after(() => rm(codeRemote.root, { recursive: true, force: true }))
  const codeStub = await startStub(t, {
    gitRemote: codeRemote,
    reviews: [{ ...humanReview(), commit_id: codeRemote.headSha }],
  })
  const codeEvent = join(directory, 'code-change.json')
  await writeFile(codeEvent, JSON.stringify(eventFor(codeStub, 'workflow_dispatch')))
  await runCli(codeStub, codeEvent, {
    DSH_PRODUCT_APPROVAL_TEAM: 'product-approvers',
    TEAM_READ_TOKEN,
  })
  assert.equal(codeStub.state.reviews.find(entry => entry.user.id === MACHINE.id), undefined)
  assert.equal(codeStub.state.comments.length, 1)
  assert.match(codeStub.state.comments[0].body, /## Product approval required\n\nProduct approval is required from a member of the `product-approvers` team or their delegate \(1 non-exempt product file changed\):/u)
  assert.match(codeStub.state.comments[0].body, /- `packages\/client\/modules\/src\/index\.ts`/u)

  codeStub.state.reviews.push({
    id: 11,
    user: { ...PRODUCT_HUMAN },
    state: 'APPROVED',
    commit_id: codeRemote.headSha,
    submitted_at: '2026-12-01T00:01:00Z',
  })
  await runCli(codeStub, codeEvent, {
    DSH_PRODUCT_APPROVAL_TEAM: 'product-approvers',
    TEAM_READ_TOKEN,
  })
  const codeApproval = codeStub.state.reviews.find(entry => entry.user.id === MACHINE.id)
  assert.equal(codeApproval?.state, 'APPROVED')
  assert.match(String(codeApproval?.body), /Product approval: @product-reviewer\./u)
  assert.equal(codeStub.state.comments.length, 0)

  // Missing TEAM_READ_TOKEN retracts an existing approval and fails loudly
  await assert.rejects(
    runCli(codeStub, codeEvent, { DSH_PRODUCT_APPROVAL_TEAM: 'product-approvers' }),
    /TEAM_READ_TOKEN is not set/u,
  )
  assert.equal(codeStub.state.reviews.find(entry => entry.user.id === MACHINE.id)?.state, 'DISMISSED')

  await assert.rejects(
    runCli(codeStub, codeEvent, { DSH_PRODUCT_APPROVAL_TEAM: 'org/bad-team', TEAM_READ_TOKEN }),
    /valid GitHub team slug/u,
  )
})
