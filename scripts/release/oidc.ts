/**
 * Set up and check npm trusted publishing (GitHub OIDC) for a release family.
 *
 * npm accepts a trusted publisher only for a package name that exists, asks a
 * human for 2FA to add one, and drops it unless a publish succeeds through it
 * within 48 hours. Initialization therefore publishes empty `0.0.0-stage.N`
 * versions under the `stage` dist-tag, independent of the repository version:
 *
 *   check    CI     list packages that have never published through OIDC
 *   stage    CI     create missing names with `npm stage publish` (stage-only token)
 *   trust    local  add the trusted publisher to every package the waiting run listed (2FA)
 *   activate CI     publish one empty version per package through OIDC
 *   verify   CI     before a release, require npm to accept this job for every package
 *
 * Progress is read from the public registry each time, so every command can be
 * run again after a partial failure
 * ([rationale](../../.agents/notes/implemented/process/2026-12-27-npm-oidc-publication.md)).
 */

import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { compareVersions } from './bump.ts'
import { releaseFamily, type ReleaseMember } from './families.ts'
import { isTransientFailure } from './npm-errors.ts'
import { attemptEchoed, capture, isEntry, type CommandResult } from './process.ts'

const REGISTRY = 'https://registry.npmjs.org'

/** Publishing workflow of the dsh and vendor families. npm matches the file name, so each file initializes its own family. */
const PUBLISH_WORKFLOWS = ['release-publish.yml', 'release-vendor-publish.yml']

/** Job that waits for approval until `trust` is done. A run that already passed it waits to publish a release. */
const ACTIVATE_JOB = 'Activate npm OIDC'

/** Artifact, and the file in it, through which `check` tells `trust` which packages the run waits for. */
const PENDING_ARTIFACT = 'oidc-pending'
const PENDING_FILE = 'oidc-pending.json'

/** GitHub environment of the publishing jobs, which npm matches as well. */
const PUBLISH_ENVIRONMENT = 'npm-publish'

/** Dist-tag and version prefix of the empty versions. npm itself creates `0.0.0-stage` for a new name. */
const STAGE_TAG = 'stage'
const STAGE_VERSION = '0.0.0-stage'

/** First npm release with both `npm trust` and `npm stage`. */
const MINIMUM_NPM = '11.15.0'

/** Gap between two npm writes; npm recommends two seconds for bulk `npm trust`. */
export const WRITE_SPACING_MS = 2_000

const ATTEMPTS = 4

/** Publish failures after which `activate` stops, since npm had already accepted those packages. */
const MAX_PUBLISH_FAILURES = 3

/** How often, and how many times, to look for new names on npm: up to 30 minutes. */
const NAME_POLL_MS = 15_000
const NAME_POLLS = 120

/** What the public registry says about one package. */
interface PackageState {
  readonly name: string
  readonly exists: boolean
  readonly versions: readonly string[]
  /** Whether any version was published by a trusted publisher. */
  readonly oidc: boolean
  /** Version each dist-tag names. */
  readonly distTags: Readonly<Record<string, string>>
}

/** The registry fields read here. */
interface Packument {
  readonly versions: Readonly<Record<string, { readonly _npmUser?: { readonly trustedPublisher?: unknown } }>>
  readonly 'dist-tags'?: Readonly<Record<string, string>>
}

/**
 * Send one request and read its body, retrying connection failures, 429, and 5xx.
 * @param url - request URL.
 * @param init - request options, reused for every attempt.
 * @returns The status and body of the first settled response.
 */
async function request(url: string, init: RequestInit = {}): Promise<{ readonly status: number; readonly body: string }> {
  for (let tries = 1; ; tries += 1) {
    let failure: string
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) })
      const body = await response.text()
      if (response.status !== 429 && response.status < 500) return { status: response.status, body }
      failure = `HTTP ${String(response.status)}`
    } catch (error: unknown) {
      failure = String(error)
    }
    if (tries === ATTEMPTS) throw new Error(`${new URL(url).pathname}: ${failure}`)
    await sleep(WRITE_SPACING_MS * 2 ** (tries - 1))
  }
}

/**
 * Repeat an npm write while it fails transiently. npm itself never retries the POST requests behind `stage` and `trust`.
 * @param write - runs the npm command once.
 * @param retryConflict - whether E409 is worth another attempt. For `stage` and `trust` it means the write already happened.
 * @returns The first result that succeeded or was rejected, or the last transient failure.
 */
export async function retryWrite(write: () => CommandResult, retryConflict = false): Promise<CommandResult> {
  for (let tries = 1; ; tries += 1) {
    const result = write()
    const settledConflict = !retryConflict && result.stderr.includes('code E409')
    if (result.status === 0 || settledConflict || tries === ATTEMPTS || !isTransientFailure(result.stderr)) return result
    const backoff = WRITE_SPACING_MS * 2 ** (tries - 1)
    console.log(`transient npm failure, retrying in ${String(backoff)}ms`)
    await sleep(backoff)
  }
}

/**
 * Run an operation for every item, eight at a time.
 * @param items - inputs of the operation.
 * @param operation - operation applied to each item.
 * @returns One result per item, in input order.
 */
export async function mapPackages<T, R>(items: readonly T[], operation: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  const queue = items.entries()
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (const [index, item] of queue) results[index] = await operation(item)
  }))
  return results
}

/**
 * Read what the public registry says about one package.
 * @param name - package name.
 * @returns Its state; `exists` is false for an unknown name.
 */
export async function packageState(name: string): Promise<PackageState> {
  const response = await request(`${REGISTRY}/${name.replace('/', '%2f')}`)
  if (response.status === 404) return { name, exists: false, versions: [], oidc: false, distTags: {} }
  if (response.status !== 200) throw new Error(`npm registry answered HTTP ${String(response.status)} for ${name}`)
  const packument = JSON.parse(response.body) as Packument
  return {
    name,
    exists: true,
    versions: Object.keys(packument.versions),
    oidc: Object.values(packument.versions).some(manifest => manifest._npmUser?.trustedPublisher !== undefined),
    distTags: packument['dist-tags'] ?? {},
  }
}

/**
 * Ask npm whether this job may publish a package as its trusted publisher.
 * The issued token is discarded, and asking does not extend the 48-hour limit. npm offers no way to ask whether the trust
 * also allows direct publishing: `trust` always grants that, and `activate` tests it with a direct publish.
 * @param name - package name.
 * @returns Undefined when npm accepts this job, or its reason for refusing.
 */
async function oidcRefusal(name: string): Promise<string | undefined> {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: endpoint, ACTIONS_ID_TOKEN_REQUEST_TOKEN: token } = process.env
  if (!endpoint || !token) throw new Error('No GitHub ID token: run in an Actions job with `id-token: write`')
  const issued = await request(`${endpoint}&audience=npm:registry.npmjs.org`, { headers: { authorization: `Bearer ${token}` } })
  if (issued.status !== 200) throw new Error(`GitHub refused an ID token: HTTP ${String(issued.status)}`)
  const { value } = JSON.parse(issued.body) as { value: string }
  const exchange = await request(`${REGISTRY}/-/npm/v1/oidc/token/exchange/package/${name.replace('/', '%2f')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${value}` },
  })
  return exchange.status < 300 ? undefined : `HTTP ${String(exchange.status)} ${exchange.body}`
}

/** Write an empty package and hand its directory to an npm command. */
function withEmptyPackage<T>(name: string, version: string, run: (directory: string) => T): T {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-npm-stage-'))
  try {
    writeFileSync(join(directory, 'package.json'), `${JSON.stringify({
      name,
      version,
      description: 'Empty version that sets up trusted publishing for this package. Install a released version instead.',
      license: 'MIT',
      repository: { type: 'git', url: 'git+https://github.com/deepseek-ai/deepseek-harness.git' },
      publishConfig: { access: 'public' },
    }, null, 2)}\n`)
    return run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/**
 * The next unused `0.0.0-stage.N`, starting at 1 because `stage` uploads take 0.
 * @param versions - versions the registry lists.
 * @returns The number N.
 */
export function nextStageNumber(versions: readonly string[]): number {
  const used = versions.flatMap((version) => {
    const match = /^0\.0\.0-stage\.(\d+)$/u.exec(version)
    return match === null ? [] : [Number(match[1])]
  })
  return Math.max(0, ...used) + 1
}

/**
 * Format package names for a diagnostic.
 * @param names - one entry per line.
 * @returns The indented lines.
 */
export function bulletList(names: readonly string[]): string {
  return names.map(name => `  ${name}`).join('\n')
}

/**
 * Append to a file through which a step talks to GitHub Actions. Does nothing outside Actions.
 * @param variable - environment variable that names the file.
 * @param text - text to append.
 */
export function writeActionsFile(variable: 'GITHUB_OUTPUT' | 'GITHUB_STEP_SUMMARY', text: string): void {
  const path = process.env[variable]
  if (path) appendFileSync(path, text)
}

/**
 * Select the packages that still need initialization.
 * @param members - release members of the family.
 * @param forced - explicit package names, which are selected even when already initialized.
 * @returns Registry state of each selected package.
 */
async function pendingPackages(members: readonly ReleaseMember[], forced: readonly string[]): Promise<PackageState[]> {
  if (forced.length > 0) return mapPackages(forced, packageState)
  return (await mapPackages(members.map(member => member.name), packageState)).filter(state => !state.oidc)
}

/**
 * Report pending packages as job outputs, a summary, and the file `trust` downloads.
 * @param members - release members of the family.
 * @param forced - explicit package names.
 * @param requireReady - fail when any package is pending, instead of preparing its initialization.
 */
export async function check(members: readonly ReleaseMember[], forced: readonly string[], requireReady: boolean): Promise<void> {
  const pending = await pendingPackages(members, forced)
  const missing = pending.filter(state => !state.exists)
  writeActionsFile('GITHUB_OUTPUT', `pending=${String(pending.length)}\nmissing=${String(missing.length)}\n`)
  console.log(`release oidc: ${String(pending.length)} of ${String(members.length)} package(s) need initialization, ${String(missing.length)} not on npm yet`)
  if (pending.length === 0) return
  const names = pending.map(state => state.name)
  console.log(bulletList(names))
  if (requireReady) {
    throw new Error(`${String(names.length)} package(s) have never published through OIDC. Run this workflow in oidc-init mode, then re-run the failed jobs of this run:\n${bulletList(names)}`)
  }
  if (process.env.GITHUB_OUTPUT) writeFileSync(PENDING_FILE, `${JSON.stringify(names, null, 2)}\n`)
  writeActionsFile('GITHUB_STEP_SUMMARY', [
    `## ${String(names.length)} 个包需要初始化 OIDC（其中 ${String(missing.length)} 个是新包）`,
    '',
    ...missing.length > 0 ? ['1. 批准 `npm-stage`，等占位 job 创建完新包。', ''] : [],
    `1. 等本次运行停在 \`${PUBLISH_ENVIRONMENT}\` 审批，先不要批准，在本地终端登录 npm 并执行：`,
    '',
    '   ```sh',
    '   pnpm run release:oidc trust',
    '   ```',
    '',
    `1. 回到本次运行，批准 \`${PUBLISH_ENVIRONMENT}\`。必须在 trust 后 48 小时内完成。`,
    '',
    `<details><summary>包列表</summary>\n\n${names.map(name => `- \`${name}\``).join('\n')}\n\n</details>`,
    '',
  ].join('\n'))
}

/**
 * Create every missing package name, then wait once until npm shows all of them, because `trust` needs existing names.
 * Fails when any name is left, so that re-running the failed jobs continues with it; created names keep, because their
 * 48 hours only start at `trust`.
 * @param members - release members of the family.
 * @param forced - explicit package names.
 */
export async function stage(members: readonly ReleaseMember[], forced: readonly string[]): Promise<void> {
  const missing = (await pendingPackages(members, forced)).filter(state => !state.exists)
  let created = 0
  for (const { name } of missing) {
    if (created > 0) await sleep(WRITE_SPACING_MS)
    const result = await retryWrite(() => withEmptyPackage(name, `${STAGE_VERSION}.0`, directory =>
      attemptEchoed('npm', ['stage', 'publish', directory, '--tag', STAGE_TAG])))
    if (result.status !== 0) {
      const output = `${result.stdout}${result.stderr}`
      // npm limits new names per account and day; about 25 were reported.
      if (output.includes('code E429')) {
        throw new Error(`npm refuses more new package names after ${String(created)} of ${String(missing.length)}. Re-run the failed jobs tomorrow to create the rest`)
      }
      // A name created by an earlier attempt can take minutes to become readable, and staging it twice conflicts.
      if (!output.includes('code E409')) throw new Error(`npm stage publish ${name} failed:\n${output}`)
    }
    created += 1
    console.log(`release oidc: [${String(created)}/${String(missing.length)}] created ${name}`)
  }

  let hidden = missing.map(state => state.name)
  for (let poll = 0; ; poll += 1) {
    hidden = (await mapPackages(hidden, packageState)).filter(state => !state.exists).map(state => state.name)
    if (hidden.length === 0) return
    if (poll === NAME_POLLS) throw new Error(`npm still does not show these new packages; re-run the failed jobs later:\n${bulletList(hidden)}`)
    console.log(`release oidc: waiting until npm shows ${String(hidden.length)} new package(s)`)
    await sleep(NAME_POLL_MS)
  }
}

/**
 * Find the run that waits for `trust`.
 * @param repository - repository that runs the publishing workflows.
 * @returns The run id; fails when no run waits, or when several do.
 */
function waitingRun(repository: string): string {
  const idOf = (line: string): string => String(Number.parseInt(line, 10))
  const waiting = PUBLISH_WORKFLOWS.flatMap(workflow => capture('gh', [
    'api', `repos/${repository}/actions/workflows/${workflow}/runs?status=waiting`,
    '--jq', `.workflow_runs[] | "\\(.id)  ${workflow}  \\(.head_branch)"`,
  ]).split('\n'))
    .filter(line => line !== '' && capture('gh', [
      'api', `repos/${repository}/actions/runs/${idOf(line)}/jobs`, '--jq', '.jobs[] | select(.status == "waiting") | .name',
    ]).split('\n').includes(ACTIVATE_JOB))
  const [selected, ...others] = waiting
  if (selected === undefined) {
    throw new Error(`no publishing run waits for trust. If one is running, approve npm-stage when it asks, then wait until its job "${ACTIVATE_JOB}"`
      + ' asks for approval. Otherwise start one in oidc-init mode')
  }
  if (others.length > 0) throw new Error(`several runs wait for trust; choose one with --run <id>:\n${bulletList(waiting)}`)
  return idOf(selected)
}

/**
 * Read what a run waits for.
 * @param repository - repository that runs the publishing workflows.
 * @param run - run id.
 * @returns The package names it lists, and its workflow file, which npm must trust.
 */
function pendingOfRun(repository: string, run: string): { readonly names: readonly string[]; readonly workflow: string } {
  const workflow = basename(capture('gh', ['api', `repos/${repository}/actions/runs/${run}`, '--jq', '.path']))
  if (!PUBLISH_WORKFLOWS.includes(workflow)) throw new Error(`run ${run} belongs to ${workflow}, which publishes nothing to npm`)
  const directory = mkdtempSync(join(tmpdir(), 'dsh-npm-trust-'))
  try {
    capture('gh', ['run', 'download', run, '--repo', repository, '--name', PENDING_ARTIFACT, '--dir', directory])
    return { names: JSON.parse(readFileSync(join(directory, PENDING_FILE), 'utf8')) as string[], workflow }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/**
 * Add the trusted publisher to every package a waiting run listed, from a terminal logged in to npm and gh.
 * @param selectedRun - run id, or undefined to find the waiting run.
 * @param dryRun - print what npm would record without contacting npm accounts.
 */
export async function trust(selectedRun: string | undefined, dryRun: boolean): Promise<void> {
  const version = capture('npm', ['--version'])
  if (compareVersions(version, MINIMUM_NPM) < 0) throw new Error(`npm ${version} has no \`npm trust\`: run \`npm install -g npm@^${MINIMUM_NPM}\``)
  if (!dryRun) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('npm asks for 2FA only in an interactive terminal; run this command directly in one')
    console.log(`release oidc: logged in to npm as ${capture('npm', ['whoami'])}`)
  }

  const repository = capture('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'])
  const run = selectedRun ?? waitingRun(repository)
  const { names, workflow } = pendingOfRun(repository, run)
  const states = await mapPackages(names, packageState)
  const missing = states.filter(state => !state.exists).map(state => state.name)
  const existing = states.filter(state => state.exists).map(state => state.name)
  console.log(`release oidc: run https://github.com/${repository}/actions/runs/${run} waits for ${String(names.length)} package(s)`)
  console.log(`release oidc: trusting ${repository} ${workflow} (${PUBLISH_ENVIRONMENT}) for ${String(existing.length)} package(s)`)
  console.log('release oidc: at the 2FA page, choose to skip 2FA for the next 5 minutes; npm asks again when that ends')
  const alreadyTrusted: string[] = []
  for (const [index, name] of existing.entries()) {
    if (index > 0 && !dryRun) await sleep(WRITE_SPACING_MS)
    // npm needs the terminal on stdin and stdout for 2FA; only its errors are captured.
    const result = await retryWrite(() => {
      const spawned = spawnSync('npm', [
        'trust', 'github', name, '--repo', repository, '--file', workflow, '--env', PUBLISH_ENVIRONMENT, '--allow-publish', '--yes',
        ...dryRun ? ['--dry-run'] : [],
      ], { stdio: ['inherit', 'inherit', 'pipe'], encoding: 'utf8' })
      if (spawned.error !== undefined) throw spawned.error
      return { status: spawned.status, stdout: '', stderr: spawned.stderr }
    })
    if (result.status !== 0) {
      // npm answers E409 when an earlier run already added a publisher.
      if (!result.stderr.includes('code E409')) {
        throw new Error(`npm trust stopped at ${name} (${String(index)} of ${String(existing.length)} done). Run the same command again to continue.\n${result.stderr}`)
      }
      alreadyTrusted.push(name)
    }
    console.log(`release oidc: [${String(index + 1)}/${String(existing.length)}] ${name}`)
  }
  if (alreadyTrusted.length > 0) {
    console.log(`release oidc: ${String(alreadyTrusted.length)} package(s) already had this publisher. If the workflow still reports one as refused, its 48 hours have passed:`
      + ' delete the publisher in the package settings on npmjs.com, then run this again.')
  }
  if (dryRun) return
  // A new name can take minutes to become readable, or npm's daily limit left it for the next run.
  if (missing.length > 0) {
    throw new Error(`not on npm yet, so not trusted. Run this again in a few minutes, before approving ${PUBLISH_ENVIRONMENT}:\n${bulletList(missing)}`)
  }
  console.log(`release oidc: done. Approve ${PUBLISH_ENVIRONMENT} within 48 hours: https://github.com/${repository}/actions/runs/${run}`)
}

/**
 * Publish one empty version through OIDC.
 * @param state - registry state of an existing package.
 * @returns The published version, or npm's error.
 */
async function publishEmpty(state: PackageState): Promise<{ readonly version: string } | { readonly error: string }> {
  const first = nextStageNumber(state.versions)
  for (let tries = 0; ; tries += 1) {
    // A failed attempt may still have taken its number, so every attempt uses the next one.
    const version = `${STAGE_VERSION}.${String(first + tries)}`
    const result = withEmptyPackage(state.name, version, directory =>
      attemptEchoed('npm', ['publish', directory, '--tag', STAGE_TAG]))
    if (result.status === 0) return { version }
    if (tries === ATTEMPTS - 1) return { error: /npm error (?!code)(.+)/u.exec(result.stderr)?.[1] ?? 'npm publish failed' }
    await sleep(WRITE_SPACING_MS * 2 ** tries)
  }
}

/**
 * Publish an empty version of every trusted pending package, then fail if any package is still not initialized.
 * @param members - release members of the family.
 * @param forced - explicit package names, which get another empty version even when already initialized.
 */
export async function activate(members: readonly ReleaseMember[], forced: readonly string[]): Promise<void> {
  const pending = await pendingPackages(members, forced)
  const refusals = await mapPackages(pending, async (state) => {
    if (!state.exists) return 'not on npm yet; npm may still be creating it'
    const refusal = await oidcRefusal(state.name)
    return refusal && `npm refuses this workflow (${refusal}); run \`pnpm run release:oidc trust --run ${process.env.GITHUB_RUN_ID ?? '<id>'}\``
  })
  const failures = new Map<string, string>()
  const ready: PackageState[] = []
  for (const [index, state] of pending.entries()) {
    const refusal = refusals[index]
    if (refusal === undefined) ready.push(state)
    else failures.set(state.name, refusal)
  }

  // Trusted packages are published even when others are not ready, because their 48 hours are already running.
  // npm scans a version for some minutes before showing it, so only the result of the command counts.
  let published = 0
  let publishFailures = 0
  for (const [index, state] of ready.entries()) {
    if (publishFailures === MAX_PUBLISH_FAILURES) {
      failures.set(state.name, `not attempted after ${String(MAX_PUBLISH_FAILURES)} publish failures`)
      continue
    }
    if (index > 0) await sleep(WRITE_SPACING_MS)
    const result = await publishEmpty(state)
    if ('version' in result) {
      published += 1
      console.log(`release oidc: [${String(index + 1)}/${String(ready.length)}] ${state.name}@${result.version} published`)
    } else {
      failures.set(state.name, result.error)
      publishFailures += 1
    }
  }

  if (failures.size > 0) {
    throw new Error(`${String(failures.size)} of ${String(pending.length)} package(s) are not initialized. Resolve the reasons below, then re-run the failed jobs:\n`
      + [...failures].map(([name, reason]) => `  ${name}: ${reason}`).join('\n'))
  }
  console.log(`release oidc: ${String(published)} package(s) initialized`)
}

/**
 * Require npm to accept this job for every package before a release publishes any of them.
 * @param members - release members of the family.
 */
export async function verify(members: readonly ReleaseMember[]): Promise<void> {
  const refused = (await mapPackages(members, async member => ({ name: member.name, reason: await oidcRefusal(member.name) })))
    .filter(result => result.reason !== undefined)
  if (refused.length > 0) {
    throw new Error(`npm refuses OIDC publishing for ${String(refused.length)} package(s); nothing was published. Run this workflow in oidc-init mode with these packages:\n`
      + refused.map(result => `  ${result.name}: ${String(result.reason)}`).join('\n'))
  }
  console.log(`release oidc: npm accepts this job for all ${String(members.length)} package(s)`)
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: {
      family: { type: 'string' },
      packages: { type: 'string', default: '' },
      'require-ready': { type: 'boolean', default: false },
      run: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  })
  const [command] = positionals
  if (command === 'trust') return trust(values.run, values['dry-run'])

  if (values.family === undefined) throw new Error('usage: oidc.ts trust [--run id] | <check|stage|activate|verify> --family <dsh|vendor> [--packages a,b]')
  const members = releaseFamily(values.family).members(process.cwd())
  const forced = values.packages.split(/[\s,]+/u).filter(name => name !== '')
  const unknown = forced.filter(name => !members.some(member => member.name === name))
  if (unknown.length > 0) throw new Error(`not published by release family ${values.family}:\n${bulletList(unknown)}`)

  switch (command) {
    case 'check': return check(members, forced, values['require-ready'])
    case 'stage': return stage(members, forced)
    case 'activate': return activate(members, forced)
    case 'verify': return verify(members)
    default: throw new Error(`unknown command ${String(command)}`)
  }
}

if (isEntry(import.meta.url)) await main()
