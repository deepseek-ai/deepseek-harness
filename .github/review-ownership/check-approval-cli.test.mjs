import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { credentialProbe } from './review-fixtures.mjs'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('check-approval.mjs', import.meta.url))

const READ_TOKEN = 'read-installation-token'
const WRITE_TOKEN = 'legacy-write-installation-token'
const DECISION_TOKEN = 'decision-check-installation-token'
const DECISION_APP_SLUG = 'dsh-weighted-approval'
const JOB_TOKEN = 'github-actions-job-token'
const TOKEN_ROLES = new Map([[READ_TOKEN, 'read'], [WRITE_TOKEN, 'write'], [DECISION_TOKEN, 'check']])
const REPO = 'example/test'
const SHA = '1'.repeat(40)

const human = (login, state = 'APPROVED', id = 10) => ({
  id,
  user: { id: 1000 + id, login },
  state,
  submitted_at: '2026-09-14T00:00:00Z',
})

const delegation = (sender, target, id = 1) => ({
  id,
  body: `/delegate @${target}`,
  created_at: '2026-09-15T00:00:00Z',
  user: { id: 5000 + id, login: sender, node_id: `account:${sender}` },
  node_id: `comment:${id}`,
})

const initialState = () => ({
  pull: {
    number: 7,
    state: 'open',
    draft: false,
    head: { sha: SHA },
    user: { id: 9001, login: 'author', node_id: 'account:author' },
  },
  reviews: [],
  comments: [],
  permissions: {},
  requested: [],
  checkRuns: [],
  statuses: [],
  dismissed: 0,
  denyCheckWrite: false,
  nextCheckId: 100,
})

const pageOf = (url, records) => {
  const perPage = Number(url.searchParams.get('per_page') ?? 100)
  const page = Number(url.searchParams.get('page') ?? 1)
  return records.slice((page - 1) * perPage, page * perPage)
}

function graphql(state, body) {
  const ids = body?.variables?.ids
  if (Array.isArray(ids)) {
    return {
      data: {
        nodes: ids.map(id => {
          const entry = state.comments.find(comment => comment.node_id === id)
          return entry === undefined ? null : {
            id,
            body: entry.body,
            createdAt: entry.created_at,
            author: { id: entry.user.node_id },
            lastEditedAt: null,
            editor: null,
          }
        }),
      },
    }
  }
  return {
    data: {
      repository: {
        pullRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      },
    },
  }
}

// The stub admits exactly one credential per route family. A request on another role's route, or
// with the job token, is rejected and recorded as a failed request instead of being tolerated.
async function startStub(t, state) {
  const requests = []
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
    const record = { role, method, path, body }
    requests.push(record)
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(value === undefined ? '' : JSON.stringify(value))
    }
    const forbidden = () => {
      record.rejected = 403
      return send(403, { message: 'Resource not accessible by integration' })
    }
    if (role === 'anonymous') {
      record.rejected = 401
      return send(401, { message: 'Bad credentials' })
    }

    if (role === 'read') {
      if (method === 'GET' && path === '/pulls/7') return send(200, state.pull)
      if (method === 'GET' && path === '/pulls/7/reviews') return send(200, pageOf(url, state.reviews))
      if (method === 'GET' && path === '/issues/7/comments') return send(200, pageOf(url, state.comments))
      if (method === 'GET' && path === '/pulls/7/requested_reviewers') {
        return send(200, { users: state.requested.map(login => ({ login })), teams: [] })
      }
      const permission = /^\/collaborators\/([^/]+)\/permission$/u.exec(path)
      if (method === 'GET' && permission) {
        return send(200, { permission: state.permissions[decodeURIComponent(permission[1]).toLowerCase()] ?? 'write' })
      }
      if (method === 'POST' && path === '/graphql') return send(200, graphql(state, body))
      return forbidden()
    }

    if (role === 'write') {
      if (method === 'POST' && path === `/statuses/${SHA}`) {
        state.statuses.push(body)
        return send(201, { id: state.statuses.length })
      }
      const dismissal = /^\/pulls\/7\/reviews\/([0-9]+)\/dismissals$/u.exec(path)
      if (method === 'PUT' && dismissal) {
        const review = state.reviews.find(entry => entry.id === Number(dismissal[1]))
        if (!review) return send(404, { message: 'Not Found' })
        state.dismissed += 1
        review.state = 'DISMISSED'
        return send(200, { ...review, state: 'DISMISSED' })
      }
      if (method === 'POST' && path === '/pulls/7/requested_reviewers') {
        state.requested.push(...body.reviewers)
        return send(201, {})
      }
      return forbidden()
    }

    if (method === 'GET' && path === `/commits/${SHA}/check-runs`) {
      return send(200, { total_count: state.checkRuns.length, check_runs: state.checkRuns })
    }
    if (method === 'POST' && path === '/check-runs') {
      if (state.denyCheckWrite) return forbidden()
      const run = {
        id: state.nextCheckId++,
        app: { slug: DECISION_APP_SLUG },
        conclusion: body.conclusion,
        external_id: body.external_id,
      }
      state.checkRuns.push(run)
      return send(201, run)
    }
    const patch = /^\/check-runs\/([0-9]+)$/u.exec(path)
    if (method === 'PATCH' && patch) {
      if (state.denyCheckWrite) return forbidden()
      const run = state.checkRuns.find(entry => entry.id === Number(patch[1]))
      if (!run) return send(404, { message: 'Not Found' })
      Object.assign(run, { conclusion: body.conclusion, external_id: body.external_id })
      return send(200, run)
    }
    return forbidden()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { url: `http://127.0.0.1:${server.address().port}`, requests, state }
}

function eventFor(state, route) {
  const repository = { full_name: REPO }
  if (route === 'pull_request_target') {
    return { repository, action: 'synchronize', pull_request: structuredClone(state.pull) }
  }
  if (route === 'issue_comment') {
    return {
      repository,
      action: 'created',
      issue: { number: 7, pull_request: {}, state: 'open' },
      comment: { id: 55, body: 'status update' },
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
  throw new Error(`unknown event route ${route}`)
}

async function sandbox(t) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-legacy-approval-cli-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let next = 0
  return {
    directory,
    output: join(directory, 'github-output'),
    writeEvent: async (event) => {
      const path = join(directory, `event-${next++}.json`)
      await writeFile(path, JSON.stringify(event))
      return path
    },
  }
}

async function runCli(stub, eventPath, overrides = {}, args = []) {
  const env = {
    PATH: process.env.PATH,
    GITHUB_API_URL: stub.url,
    GITHUB_SERVER_URL: stub.url,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_RUN_URL: 'https://github.example/actions/runs/1',
    READ_TOKEN,
    LEGACY_WRITE_TOKEN: WRITE_TOKEN,
    DECISION_TOKEN,
    DECISION_APP_SLUG,
    ...overrides,
  }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key]
  }
  try {
    const { stdout, stderr } = await exec(process.execPath, [cli, ...args], { env })
    return { code: 0, stdout, stderr }
  } catch (error) {
    return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
}

test('publishes through the read, legacy write, and decision tokens on every event route', async t => {
  for (const route of ['pull_request_target', 'issue_comment', 'workflow_run']) {
    const state = initialState()
    state.reviews = [human('turtle2099', 'APPROVED', 10), human('writer', 'APPROVED', 20)]
    const stub = await startStub(t, state)
    const box = await sandbox(t)
    const eventPath = await box.writeEvent(eventFor(state, route))
    const result = await runCli(stub, eventPath, { GITHUB_TOKEN: JOB_TOKEN })
    assert.equal(result.code, 0, `${route}: ${result.stderr}`)
    assert.ok(stub.requests.length > 0, route)
    assert.ok(stub.requests.every(request => request.rejected === undefined), route)
    assert.ok(stub.requests.every(request => ['read', 'write', 'check'].includes(request.role)), route)
    assert.deepEqual(stub.state.statuses.map(body => body.state), ['pending', 'success'], route)
    assert.ok(stub.requests.filter(request => request.path === `/statuses/${SHA}`).every(request => request.role === 'write'), route)
    const checks = stub.requests.filter(request => request.path.includes('/check-runs'))
    assert.ok(checks.length > 0, route)
    assert.ok(checks.every(request => request.role === 'check'), route)
    assert.ok(stub.requests.filter(request => request.role === 'read')
      .every(request => !request.path.includes('/check-runs') && !request.path.includes('/statuses/')
        && !request.path.endsWith('/dismissals')), route)
    assert.ok(stub.requests.filter(request => request.role === 'write')
      .every(request => request.path === `/statuses/${SHA}` || request.path.endsWith('/dismissals')
        || request.path.endsWith('/requested_reviewers')), route)
  }
})

test('removes every write credential from the environment before evaluation', async t => {
  const state = initialState()
  state.reviews = [human('turtle2099', 'APPROVED', 10), human('writer', 'APPROVED', 20)]
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const { nodeOptions, output } = await credentialProbe(box.directory)
  const result = await runCli(stub, eventPath, {
    NODE_OPTIONS: nodeOptions,
    DSH_CREDENTIAL_PROBE: output,
    APPROVAL_TOKEN: 'machine-test-token',
    COMMENT_TOKEN: 'comment-test-token',
  })
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(stub.state.statuses.map(body => body.state), ['pending', 'success'])
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), {
    READ_TOKEN,
    APPROVAL_TOKEN: null,
    COMMENT_TOKEN: null,
    DECISION_TOKEN: null,
    LEGACY_WRITE_TOKEN: null,
  })
})

test('dismisses delegated reviews with the write token and a repeated event is benign', async t => {
  const state = initialState()
  state.comments = [delegation('turtle1999', 'writer')]
  state.reviews = [human('turtle1999', 'APPROVED', 10), human('writer', 'APPROVED', 20)]
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'issue_comment'))

  const first = await runCli(stub, eventPath, { GITHUB_OUTPUT: box.output })
  assert.equal(first.code, 0, first.stderr)
  const dismissals = stub.requests.filter(request => request.path.endsWith('/dismissals'))
  assert.equal(dismissals.length, 1)
  assert.equal(dismissals[0].role, 'write')
  assert.equal(dismissals[0].method, 'PUT')
  assert.equal(dismissals[0].body.event, 'DISMISS')
  assert.match(dismissals[0].body.message, /delegated approval to @writer/u)
  assert.equal(state.reviews[0].state, 'DISMISSED')
  assert.equal(await readFile(box.output, 'utf8'), 'dismissed=true\n')
  assert.deepEqual(state.statuses.map(body => body.state), ['pending', 'success'])

  // The App-authored dismissal emits a review event, which the review-event workflow hands to the
  // publisher as a workflow_run. The dismissed review no longer supplies a dismissal target, and the
  // score is unchanged.
  const reentryPath = await box.writeEvent(eventFor(state, 'workflow_run'))
  const second = await runCli(stub, reentryPath)
  assert.equal(second.code, 0, second.stderr)
  assert.equal(stub.requests.filter(request => request.path.endsWith('/dismissals')).length, 1)
  assert.deepEqual(state.statuses.map(body => body.state), ['pending', 'success', 'pending', 'success'])
  assert.ok(stub.requests.every(request => request.rejected === undefined))
})

test('reads requested reviewers with the read token and requests them with the write token', async t => {
  const state = initialState()
  state.comments = [delegation('turtle1999', 'writer')]
  state.reviews = [human('turtle1999', 'APPROVED', 10)]
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'issue_comment'))
  const result = await runCli(stub, eventPath)
  assert.equal(result.code, 0, result.stderr)
  const lookup = stub.requests.find(request => request.method === 'GET' && request.path === '/pulls/7/requested_reviewers')
  assert.equal(lookup?.role, 'read')
  const request = stub.requests.find(entry => entry.method === 'POST' && entry.path === '/pulls/7/requested_reviewers')
  assert.equal(request?.role, 'write')
  assert.deepEqual(request?.body, { reviewers: ['writer'] })
  assert.deepEqual(state.requested, ['writer'])
  assert.deepEqual(state.statuses.map(body => body.state), ['pending', 'pending'])
})

test('updates only the decision App run owned by the check token', async t => {
  const state = initialState()
  state.reviews = [human('writer-a', 'APPROVED', 10), human('writer-b', 'APPROVED', 20)]
  state.checkRuns = [
    { id: 42, app: { slug: DECISION_APP_SLUG }, conclusion: 'action_required', external_id: 'weighted-approval-decision' },
    { id: 7, app: { slug: 'github-actions' }, conclusion: 'success', external_id: 'weighted-approval-decision' },
  ]
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const result = await runCli(stub, eventPath)
  assert.equal(result.code, 0, result.stderr)
  const patches = stub.requests.filter(request => request.method === 'PATCH')
  assert.deepEqual(patches.map(request => request.path), ['/check-runs/42'])
  assert.ok(patches.every(request => request.role === 'check'))
  assert.equal(stub.requests.filter(request => request.method === 'POST' && request.path === '/check-runs').length, 0)
})

test('keeps the success status when the decision check cannot be written', async t => {
  const state = initialState()
  state.reviews = [human('turtle2099', 'APPROVED', 10), human('writer', 'APPROVED', 20)]
  state.denyCheckWrite = true
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const result = await runCli(stub, eventPath)
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(state.statuses.map(body => body.state), ['pending', 'success'])
  assert.match(result.stdout, /Decision check run not published.*Resource not accessible by integration/u)
  assert.ok(stub.requests.filter(request => request.path === `/statuses/${SHA}`).every(request => request.role === 'write'))
  assert.ok(stub.requests.filter(request => request.path.includes('/check-runs')).every(request => request.role === 'check'))
})

test('refuses to run without READ_TOKEN even when GITHUB_TOKEN is present', async t => {
  const state = initialState()
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const result = await runCli(stub, eventPath, { READ_TOKEN: undefined, GITHUB_TOKEN: JOB_TOKEN })
  assert.notEqual(result.code, 0)
  assert.match(result.stderr, /READ_TOKEN is not set/u)
  assert.deepEqual(stub.requests, [])
})

test('refuses to run without LEGACY_WRITE_TOKEN even when GITHUB_TOKEN is present', async t => {
  const state = initialState()
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const result = await runCli(stub, eventPath, { LEGACY_WRITE_TOKEN: undefined, GITHUB_TOKEN: JOB_TOKEN })
  assert.notEqual(result.code, 0)
  assert.match(result.stderr, /LEGACY_WRITE_TOKEN is not set/u)
  assert.deepEqual(stub.requests, [])
})

test('revokes the pending status before a missing decision token is reported', async t => {
  const state = initialState()
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const result = await runCli(stub, eventPath, {
    DECISION_TOKEN: undefined,
    DECISION_APP_SLUG: undefined,
    GITHUB_TOKEN: JOB_TOKEN,
    GITHUB_OUTPUT: box.output,
  }, ['pending'])
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(state.statuses.map(body => body.state), ['pending'])
  assert.ok(stub.requests.filter(request => request.path === `/statuses/${SHA}`).every(request => request.role === 'write'))
  assert.ok(stub.requests.every(request => !request.path.includes('/check-runs')))
  assert.match(result.stdout, /DECISION_TOKEN and DECISION_APP_SLUG are not both set/u)
  assert.equal(await readFile(box.output, 'utf8'), 'active=true\n')
})

test('evaluates without a decision token and leaves the check unpublished', async t => {
  const state = initialState()
  state.reviews = [human('turtle2099', 'APPROVED', 10), human('writer', 'APPROVED', 20)]
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const result = await runCli(stub, eventPath, {
    DECISION_TOKEN: undefined,
    DECISION_APP_SLUG: undefined,
    GITHUB_TOKEN: JOB_TOKEN,
  })
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(state.statuses.map(body => body.state), ['pending', 'success'])
  assert.ok(stub.requests.every(request => !request.path.includes('/check-runs')))
  assert.ok(stub.requests.every(request => request.rejected === undefined))
  assert.match(result.stdout, /DECISION_TOKEN and DECISION_APP_SLUG are not both set/u)
})

test('publishes the error status without a decision token', async t => {
  const state = initialState()
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const result = await runCli(stub, eventPath, {
    DECISION_TOKEN: undefined,
    DECISION_APP_SLUG: undefined,
    GITHUB_TOKEN: JOB_TOKEN,
  }, ['error'])
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(state.statuses.map(body => body.state), ['error'])
  assert.ok(stub.requests.every(request => !request.path.includes('/check-runs')))
  assert.match(result.stdout, /DECISION_TOKEN and DECISION_APP_SLUG are not both set/u)
})

test('skips the check when only one decision credential is set', async t => {
  const state = initialState()
  const stub = await startStub(t, state)
  const box = await sandbox(t)
  const eventPath = await box.writeEvent(eventFor(state, 'pull_request_target'))
  const result = await runCli(stub, eventPath, { DECISION_APP_SLUG: undefined }, ['pending'])
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(state.statuses.map(body => body.state), ['pending'])
  assert.ok(stub.requests.every(request => !request.path.includes('/check-runs')))
  assert.match(result.stdout, /DECISION_TOKEN and DECISION_APP_SLUG are not both set/u)
})
