import assert from 'node:assert/strict'
import test from 'node:test'

import { productionOwnership, purgeWriteCredentials, resolveBlameAuthors } from './blame-ownership.mjs'

const sha = number => number.toString(16).padStart(40, '0')

test('combines commit author accounts and retains unlinked authors in the denominator', async () => {
  const result = await resolveBlameAuthors({
    totalLines: 10, commitLines: { [sha(1)]: 2, [sha(2)]: 3, [sha(3)]: 5 },
  }, 'owner/repo', async (path, { body }) => {
    assert.equal(path, '/graphql')
    assert.deepEqual(body.variables, { owner: 'owner', name: 'repo' })
    assert.equal(body.query, `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${[1, 2, 3].map((number, index) => `c${index}: object(oid: "${sha(number)}") { ... on Commit { author { user { login } } } }`).join('\n')} } }`)
    return { data: { repository: {
      c0: { author: { user: { login: 'Writer' } } },
      c1: { author: { user: { login: 'writer' } } },
      c2: { author: { user: null } },
    } } }
  })
  assert.equal(result.totalLines, 10)
  assert.deepEqual({ ...result.reviewerLines }, { writer: 5 })
})

test('batches author lookup and skips zero-line changes', async () => {
  let calls = 0
  await resolveBlameAuthors({
    totalLines: 51, commitLines: Object.fromEntries(Array.from({ length: 51 }, (_, index) => [sha(index), 1])),
  }, 'owner/repo', async (path, { body }) => {
    const offset = calls * 50
    const length = calls++ === 0 ? 50 : 1
    for (let index = 0; index < length; index++) {
      assert.ok(body.query.includes(`c${index}: object(oid: "${sha(offset + index)}") { ... on Commit { author { user { login } } } }`))
    }
    assert.equal((body.query.match(/object\(oid:/gu) ?? []).length, length)
    return { data: { repository: Object.fromEntries(Array.from({ length }, (_, index) =>
      [`c${index}`, { author: { user: null } }])) } }
  })
  assert.equal(calls, 2)
  await resolveBlameAuthors({ totalLines: 0, commitLines: {} }, 'owner/repo', async () => {
    throw new Error('empty changes must not query authors')
  })
})

test('rejects incomplete or failed author lookups rather than lowering the denominator', async () => {
  for (const response of [{ errors: [{ message: 'rate limited' }] }, { data: { repository: { c0: null } } }]) {
    await assert.rejects(resolveBlameAuthors({ totalLines: 1, commitLines: { [sha(1)]: 1 } },
      'owner/repo', async () => response), /author/u)
  }
  await assert.rejects(resolveBlameAuthors({ totalLines: 2, commitLines: { [sha(1)]: 1 } },
    'owner/repo', async () => { throw new Error('invalid counts must not reach GitHub') }), /invalid production/u)
})

test('fetches history with READ_TOKEN and strips credential variables from child environments', async () => {
  const baseSha = sha(1)
  const headSha = sha(2)
  const calls = []
  const run = async (file, args, options = {}) => {
    calls.push({ file, args, options })
    if (file === 'python3') return { stdout: JSON.stringify({ totalLines: 1, commitLines: { [baseSha]: 1 } }), stderr: '' }
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { stdout: 'false\n', stderr: '' }
    if (args[0] === 'rev-parse') return { stdout: `${baseSha}\n`, stderr: '' }
    return { stdout: '', stderr: '' }
  }
  const environment = {
    PATH: '/usr/bin',
    HOME: '/tmp/dsh-ownership-home',
    READ_TOKEN: 'app-read-token',
    TEAM_READ_TOKEN: 'app-team-read-token',
    GITHUB_TOKEN: 'job-token',
    GH_TOKEN: 'gh-token',
    APPROVAL_TOKEN: 'machine-pat',
    COMMENT_TOKEN: 'comment-token',
    DECISION_TOKEN: 'decision-token',
    DELEGATION_TOKEN: 'delegation-token',
    LEGACY_WRITE_TOKEN: 'legacy-write-token',
    GITHUB_APP_PRIVATE_KEY: 'generic-private-key',
    DSH_APPROVAL_APP_PRIVATE_KEY: 'approval-app-private-key',
  }
  const apiCalls = []
  const api = async (path, options) => {
    apiCalls.push({ path, options })
    if (path.endsWith('/pulls/42')) return { head: { sha: headSha }, base: { ref: 'master' } }
    assert.equal(path, '/graphql')
    return { data: { repository: { c0: { author: { user: { login: 'Writer' } } } } } }
  }
  const result = await productionOwnership(
    { repository: 'owner/repo', number: 42, headSha },
    api,
    { environment, run },
  )
  assert.deepEqual({ ...result.reviewerLines }, { writer: 1 })
  assert.equal(apiCalls[0].path, '/repos/owner/repo/pulls/42')
  assert.equal(apiCalls.at(-1).path, '/graphql')

  const fetch = calls.find(call => call.file === 'git' && call.args[0] === 'fetch')
  assert.ok(fetch)
  assert.deepEqual(fetch.args, [
    'fetch', '--no-tags', 'https://github.com/owner/repo.git', 'refs/heads/master', headSha,
  ])
  assert.ok(!fetch.args.join(' ').includes('app-read-token'))
  assert.equal(fetch.options.env.GIT_CONFIG_COUNT, '1')
  assert.equal(fetch.options.env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader')
  assert.equal(fetch.options.env.GIT_CONFIG_VALUE_0,
    `AUTHORIZATION: basic ${Buffer.from('x-access-token:app-read-token').toString('base64')}`)
  assert.equal(fetch.options.env.GIT_TERMINAL_PROMPT, '0')

  for (const call of calls) {
    assert.ok(call.options.env, `${call.file} ${call.args[0]} has no environment`)
    for (const name of ['READ_TOKEN', 'TEAM_READ_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'APPROVAL_TOKEN', 'COMMENT_TOKEN', 'DELEGATION_TOKEN', 'DECISION_TOKEN', 'LEGACY_WRITE_TOKEN', 'GITHUB_APP_PRIVATE_KEY', 'DSH_APPROVAL_APP_PRIVATE_KEY']) {
      assert.equal(call.options.env[name], undefined, `${call.file} ${call.args[0]} inherited ${name}`)
    }
  }
  assert.equal(calls.at(-1).file, 'python3')
  assert.equal(calls.at(-1).options.env.PATH, '/usr/bin')
})

test('removes every write credential from the process environment', () => {
  const environment = {
    READ_TOKEN: 'app-read-token',
    GITHUB_TOKEN: 'job-token',
    APPROVAL_TOKEN: 'machine-pat',
    COMMENT_TOKEN: 'comment-token',
    DECISION_TOKEN: 'decision-token',
    DELEGATION_TOKEN: 'delegation-token',
    LEGACY_WRITE_TOKEN: 'legacy-write-token',
  }
  purgeWriteCredentials(environment)
  assert.deepEqual(environment, { READ_TOKEN: 'app-read-token', GITHUB_TOKEN: 'job-token' })
})

test('requires READ_TOKEN for history ownership without a GITHUB_TOKEN fallback', async () => {
  let apiCalls = 0
  const run = async () => {
    throw new Error('a missing read token must fail before any child process')
  }
  await assert.rejects(productionOwnership(
    { repository: 'owner/repo', number: 42, headSha: sha(2) },
    async () => {
      apiCalls++
      return { head: { sha: sha(2) }, base: { ref: 'master' } }
    },
    { environment: { GITHUB_TOKEN: 'job-token' }, run },
  ), /READ_TOKEN is not set/u)
  assert.equal(apiCalls, 0)
})
