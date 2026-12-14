/** Merge-base production ownership for approval scoring; PR blobs are data, never programs. */
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
/** GitHub account syntax shared by policy and commit-author validation. */
export const LOGIN = /^[A-Za-z0-9-]+(?:\[bot\])?$/u
/** Full 40-character hexadecimal Git object SHA. */
export const SHA = /^[0-9a-f]{40}$/u
// Strip current and retired write-token names from the CLI and child environments.
// A runner may still supply a retired name; neither CLI uses it to authenticate.
const WRITE_CREDENTIAL_VARIABLES = ['APPROVAL_TOKEN', 'COMMENT_TOKEN', 'DELEGATION_TOKEN', 'DECISION_TOKEN', 'LEGACY_WRITE_TOKEN']
// Credentials that must not reach child environments. The git fetch receives the read token
// separately in its scoped http extraheader, never as a credential variable.
const CREDENTIAL_VARIABLES = [
  'READ_TOKEN', 'TEAM_READ_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', ...WRITE_CREDENTIAL_VARIABLES,
  'GITHUB_APP_PRIVATE_KEY', 'DSH_APPROVAL_APP_PRIVATE_KEY',
]

/**
 * Delete the write-scoped credentials from the environment once the publisher has read them.
 * @param {NodeJS.ProcessEnv} [environment] Process environment to clear.
 * @returns {void}
 */
export function purgeWriteCredentials(environment = process.env) {
  for (const name of WRITE_CREDENTIAL_VARIABLES) delete environment[name]
}

/**
 * Copy an environment with every repository and workflow credential variable removed.
 * @param {NodeJS.ProcessEnv} environment Base environment.
 * @returns {NodeJS.ProcessEnv} Credential-stripped environment for child processes.
 */
export function withoutCredentials(environment) {
  const child = { ...environment }
  for (const name of CREDENTIAL_VARIABLES) delete child[name]
  return child
}

/**
 * Build a credential-stripped Git environment carrying a scoped HTTP extraheader for `server`.
 * @param {NodeJS.ProcessEnv} childEnvironment Credential-stripped base environment.
 * @param {string} server Git server origin (for example `https://github.com`).
 * @param {string} token Read-only installation token.
 * @returns {NodeJS.ProcessEnv} Environment for authenticated Git fetch invocations.
 */
export function gitFetchEnvironment(childEnvironment, server, token) {
  return {
    ...childEnvironment,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${server}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  }
}

/**
 * Resolve GitHub author accounts for counted commits, retaining unknown authors in the denominator.
 * @param {{totalLines: number, commitLines: Record<string, number>}} measurement Local blame counts.
 * @param {string} repository Owner/name.
 * @param {(path: string, options: object) => Promise<unknown>} api GitHub API caller.
 * @returns {Promise<{totalLines: number, reviewerLines: Record<string, number>}>} Case-folded account counts.
 */
export async function resolveBlameAuthors(measurement, repository, api) {
  const entries = Object.entries(measurement.commitLines)
  if (!Number.isSafeInteger(measurement.totalLines) || measurement.totalLines < 0
    || entries.some(([sha, count]) => !SHA.test(sha) || !Number.isSafeInteger(count) || count <= 0)
    || entries.reduce((sum, [, count]) => sum + count, 0) !== measurement.totalLines) {
    throw new Error('invalid production blame counts')
  }
  const [owner, name] = repository.split('/')
  const reviewerLines = Object.create(null)
  for (let offset = 0; offset < entries.length; offset += 50) {
    const batch = entries.slice(offset, offset + 50)
    const fields = batch.map(([sha], index) => `c${index}: object(oid: "${sha}") { ... on Commit { author { user { login } } } }`)
    const response = await api('/graphql', {
      method: 'POST',
      body: {
        query: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields.join('\n')} } }`,
        variables: { owner, name },
      },
    })
    if (response.errors?.length || !response.data?.repository) throw new Error('GitHub blame author lookup failed')
    for (const [index, [, count]] of batch.entries()) {
      const author = response.data.repository[`c${index}`]?.author
      if (!author || !Object.hasOwn(author, 'user')) throw new Error('GitHub returned no blame commit author')
      if (author.user === null) continue
      const login = author.user.login
      if (typeof login !== 'string' || !LOGIN.test(login)) {
        throw new Error('GitHub returned an invalid blame author login')
      }
      const key = login.toLowerCase()
      reviewerLines[key] = (reviewerLines[key] ?? 0) + count
    }
  }
  return { totalLines: measurement.totalLines, reviewerLines }
}

/**
 * Fetch complete history without checking out the PR and measure its old production lines once.
 * Only the git fetch receives the read credential, and only inside its scoped
 * http.<server>/.extraheader configuration. Every other git command and the python classifier get
 * a credential-stripped environment, so write tokens and repository tokens stay in the publisher
 * process.
 * @param {{repository: string, number: number, headSha: string}} pull Reviewed pull request.
 * @param {(path: string, options?: object) => Promise<unknown>} api GitHub API caller.
 * @param {{token?: string, serverUrl?: string, environment?: NodeJS.ProcessEnv, run?: (file: string, args: string[], options?: object) => Promise<{stdout: string, stderr: string}>}} [options] Read token and child-process dependencies; token defaults to READ_TOKEN, serverUrl to GITHUB_SERVER_URL or github.com, environment to process.env, and run to the promisified execFile.
 * @returns {Promise<{totalLines: number, reviewerLines: Record<string, number>}>} Production ownership.
 */
export async function productionOwnership(pull, api, options = {}) {
  const environment = options.environment ?? process.env
  const token = options.token ?? environment.READ_TOKEN
  if (!token) throw new Error('READ_TOKEN is not set')
  const server = options.serverUrl ?? environment.GITHUB_SERVER_URL ?? 'https://github.com'
  const run = options.run ?? exec
  const childEnvironment = withoutCredentials(environment)
  const gitEnvironment = gitFetchEnvironment(childEnvironment, server, token)
  const current = await api(`/repos/${pull.repository}/pulls/${pull.number}`)
  if (current.head?.sha !== pull.headSha || !SHA.test(pull.headSha) || typeof current.base?.ref !== 'string') {
    throw new Error('pull request changed or has no valid base branch')
  }
  const baseRef = `refs/heads/${current.base.ref}`
  await run('git', ['check-ref-format', baseRef], { env: childEnvironment })
  const { stdout: shallow } = await run('git', ['rev-parse', '--is-shallow-repository'], { env: childEnvironment })
  await run('git', [
    'fetch', '--no-tags', ...(shallow.trim() === 'true' ? ['--unshallow'] : []),
    `${server}/${pull.repository}.git`, baseRef, pull.headSha,
  ], { env: gitEnvironment, maxBuffer: 16 * 1024 * 1024 })
  const { stdout: baseSha } = await run('git', ['rev-parse', 'FETCH_HEAD'], { env: childEnvironment })
  const { stdout } = await run('python3', [
    fileURLToPath(new URL('blame-production.py', import.meta.url)), baseSha.trim(), pull.headSha,
  ], { env: childEnvironment, maxBuffer: 16 * 1024 * 1024 })
  return resolveBlameAuthors(JSON.parse(stdout), pull.repository, api)
}
