/** Contributor command for recording, auditing and continuing historical DSH Sessions. */
import { access, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { constants, existsSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { catalog, decoded, loadCase } from './catalog.ts'
import { record } from './record.ts'
import { inventory, observed, saveReport, type UpgradeResult } from './report.ts'
import { fuzzSelector, mixed } from './fuzz.ts'
import { caseId, profileOf, scenarios, validateScenario, type Scenario } from './scenarios.ts'
import { detail } from './process.ts'
import { liveModel } from './workspace.ts'

const usage = `Usage: pnpm run session:upgrades <command> [options]

  record   Install npm writers and create new cases. Never replaces existing files.
  verify   Check original bytes and list observed tools. --json includes event types.
  inspect  Print the original JSONL for one --case, with a header for each Session.
  replay   Continue each Session twice with the built checkout. Uses loopback by default.
  chat     Chat with a disposable copy of one --case using DeepSeek. EOF discards the copy.

  --case <id>         Select a single case by its directory name.
  --version <version> Select all cases written by one exact release.
  --catalog <path>    Read or write a separate catalog.
  --live              Use DEEPSEEK_API_KEY and the optional DEEPSEEK_BASE_URL.
  --html <file>       Write replay or verification coverage to a new HTML file.
  --jobs <n>          Run up to 8 keyless replay cases at once. Defaults to 1.
  --json              Print a JSON report for record, verify or replay.
  -h, --help          Show these commands and options.
`

function requireBuild(reader: boolean) {
  const entries = ['../../../../packages/sdk/client/lib/index.js']
  if (reader) entries.push('../../lib/bin.js')
  for (const entry of entries) {
    if (!existsSync(fileURLToPath(new URL(entry, import.meta.url)))) {
      throw new Error('Missing built CLI or SDK client. Run pnpm run build:artifacts first.')
    }
  }
}

async function checkDirectory(directory: string, writable: boolean) {
  const option = writable ? '--html parent' : '--catalog'
  try {
    if (!(await stat(directory)).isDirectory()) throw new Error('Expected a directory')
    await access(directory, writable ? constants.W_OK : constants.R_OK)
  } catch (error) {
    throw new Error(`Cannot access ${option} directory ${directory}`, { cause: error })
  }
}

async function inspect(fixture: Awaited<ReturnType<typeof loadCase>>) {
  const logs = fixture.logs.map(log => decoded(log.path, fixture.files.get(log.path)!))
  try {
    await pipeline(logs, process.stdout, { end: false })
  } catch (error) {
    // A pager or head can close its read side as soon as it has enough output.
    if (!(error instanceof Error && 'code' in error && error.code === 'EPIPE')) throw error
  }
}

async function main(signal: AbortSignal) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      case: { type: 'string' }, version: { type: 'string' }, catalog: { type: 'string' }, jobs: { type: 'string' },
      html: { type: 'string' }, live: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  const command = positionals[0] ?? ''
  if (positionals.length !== 1 || !['record', 'verify', 'inspect', 'replay', 'chat'].includes(command)) throw new Error(usage)
  if (values.html !== undefined && (!values.html || (command !== 'replay' && command !== 'verify'))) {
    throw new Error('Use --html <new-file> with replay or verify')
  }
  const offline = command === 'verify' || command === 'inspect'
  if (process.platform === 'win32' && !offline) throw new Error('Use a POSIX host for this catalog of POSIX Session paths.')
  if (values.catalog !== undefined && !values.catalog.trim()) throw new Error('--catalog requires a directory name')
  const directory = values.catalog ? resolve(values.catalog) : catalog
  if (values.live && offline) throw new Error(`${command} always runs offline`)
  if (command === 'chat' || command === 'inspect') {
    if (!values.case || values.version !== undefined) throw new Error(`${command} requires --case and does not accept --version`)
    if (values.json) throw new Error(`${command} does not accept --json`)
  }
  const live = values.live || command === 'chat'
  if (values.jobs !== undefined && (command !== 'replay' || live || !/^[1-8]$/.test(values.jobs))) {
    throw new Error('Use --jobs 1 through 8 with keyless replay only')
  }
  const concurrency = Number(values.jobs ?? '1')
  let options = scenarios
  const adhoc = values.case && fuzzSelector.exec(values.case)
  if (adhoc && !scenarios.some(s => caseId(s) === values.case)) {
    const writer = scenarios.find(s => s.version === adhoc[1])
    if (!writer) throw new Error('Unsupported mixed-case writer. Use verify to list the published versions.')
    if (directory === catalog) throw new Error('Use --catalog with a scratch directory for a new seed.')
    options = [mixed(writer, adhoc[2]!)]
  }
  const matches = options.filter(scenario =>
    (values.case === undefined || values.case === caseId(scenario)) &&
    (values.version === undefined || values.version === scenario.version))
  if (!matches.length) throw new Error('Unknown --case or --version. Use verify to list the catalog.')
  const selected = matches.filter(scenario =>
    (command !== 'record' || Boolean(scenario.live) === live) &&
    (command !== 'replay' || !live || scenario.live || values.case !== undefined))
  if (!selected.length) {
    if (command === 'record' && !live) throw new Error('No matching scripted recording. Use --live for a live case.')
    if (live && command !== 'chat') throw new Error('No live recordings matched. Use verify to list available versions.')
    throw new Error('Unknown --case or --version. Use verify to list the catalog.')
  }
  // Keep one npm installation for every scenario from a release and discard it before the next one.
  const order = new Map(inventory.map((row, index) => [row.version, index]))
  selected.sort((a, b) => order.get(a.version)! - order.get(b.version)!)
  for (const scenario of selected) validateScenario(scenario)
  if (command !== 'record') await checkDirectory(directory, false)
  if (values.html) {
    if (existsSync(values.html)) throw new Error(`--html needs a new file. ${values.html} already exists.`)
    await checkDirectory(dirname(resolve(values.html)), true)
  }
  const provider = live ? liveModel(process.env) : undefined
  if (command === 'replay' || command === 'chat') requireBuild(true)
  if (command === 'record' && selected.some(s => profileOf(s).startsWith('sdk'))) requireBuild(false)
  const reader = command === 'replay' ? await import('./replay.ts') : undefined
  const candidate = reader?.candidateVersion()
  if (candidate && !values.json) console.log(`Built dsh ${candidate} · SDK profile`)
  const issues: string[] = []
  if (!values.case && !values.version && !live && command !== 'record') {
    const known = new Set(scenarios.map(caseId))
    if (known.size !== scenarios.length) throw new Error('Duplicate upgrade case ID')
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && !known.has(entry.name)) issues.push(`Unlisted case ${entry.name}`)
    }
  }
  const writers = command === 'record' ? await mkdtemp('/tmp/dsh-writers-') : undefined
  await using _cleanup = {
    async [Symbol.asyncDispose]() {
      if (writers) await rm(writers, { recursive: true, force: true })
    },
  }
  const results: UpgradeResult[] = []
  async function run(scenario: Scenario) {
    const name = caseId(scenario)
    function reproduce(operation: string) {
      const retry = ['pnpm run session:upgrades', operation, '--case', name]
      if (live && operation !== 'verify' && operation !== 'chat') retry.push('--live')
      if (values.catalog) retry.push('--catalog', "'" + directory.replaceAll("'", "'\\''") + "'")
      return retry.join(' ')
    }
    let stage = writers ? 'record' : 'verify'
    let info: ReturnType<typeof observed> | undefined
    try {
      if (writers) await record(scenario, directory, writers, provider, signal)
      stage = 'verify'
      const fixture = await loadCase(directory, scenario)
      info = observed(fixture)
      if (command === 'inspect') {
        stage = command
        await inspect(fixture)
      }
      if (command === 'chat') {
        stage = command
        const { chat } = await import('./replay.ts')
        await chat(fixture, provider!, signal)
      }
      if (reader) {
        stage = 'replay'
        await reader.replay(fixture, provider, signal)
      }
      if (!values.json && command !== 'inspect' && command !== 'chat') console.log(`PASS ${name}  V${info.format}  ${info.tools.join(' ')}`.trimEnd())
      return { name, writerVersion: scenario.version, passed: true, retry: reproduce(writers ? 'verify' : command), ...info }
    } catch (error) {
      signal.throwIfAborted()
      const reason = detail(error, provider?.apiKey, provider?.baseURL)
      const recorded = writers && existsSync(join(directory, name))
      const operation = recorded ? 'verify' : command
      const retry = reproduce(operation)
      if (!values.json) console.error(`FAIL ${name} (${stage})\n${reason}\n${retry}`)
      return { name, writerVersion: scenario.version, passed: false, stage, reason, retry, ...info }
    }
  }
  const work = selected.entries()
  async function worker() {
    for (const [i, scenario] of work) {
      signal.throwIfAborted()
      results[i] = await run(scenario)
      if (writers && selected[i + 1]?.version !== scenario.version) {
        await rm(join(writers, scenario.version), { recursive: true, force: true })
      }
    }
  }
  const workers = await Promise.allSettled(Array.from({ length: concurrency }, worker))
  signal.throwIfAborted()
  const failures = workers.filter(row => row.status === 'rejected')
  if (failures.length) throw new AggregateError(failures.map((row): unknown => row.reason), 'Runner failed')
  if (command === 'inspect' || command === 'chat') {
    if (!results[0]?.passed) process.exitCode = 1
    return
  }
  const passed = results.filter(result => result.passed).length
  const summary = { command, live, passed, total: results.length, issues, candidate, results }
  if (values.html) {
    try {
      await saveReport(values.html, summary)
      if (!values.json) console.log(`Report written to ${values.html}`)
    } catch (error) {
      issues.push(`Could not write --html report: ${detail(error)}`)
    }
  }
  if (values.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    for (const issue of issues) console.error(issue)
    console.log(`${command}: ${passed}/${results.length} passed`)
  }
  if (issues.length || passed !== results.length) process.exitCode = 1
}

async function launch() {
  const controller = new AbortController()
  const stop = (signal: NodeJS.Signals) => { controller.abort(new Error(signal)) }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await main(controller.signal)
  } catch (error) {
    const reason = detail(error, process.env.DEEPSEEK_API_KEY, process.env.DEEPSEEK_BASE_URL)
    if (process.argv.includes('--json') && !controller.signal.aborted) {
      console.log(JSON.stringify({ passed: 0, total: 0, issues: [reason], results: [] }))
    } else {
      console.error(reason)
    }
    process.exitCode = 1
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    if (controller.signal.aborted) {
      const reason: unknown = controller.signal.reason
      process.exitCode = reason instanceof Error && reason.message === 'SIGINT' ? 130 : 143
    }
  }
}

void launch()
