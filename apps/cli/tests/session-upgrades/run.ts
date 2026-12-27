/** Contributor command for recording, auditing and continuing historical DSH Sessions. */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { catalog, decoded, loadCase } from './catalog.ts'
import { record } from './record.ts'
import { inventory, observed, saveReport, type UpgradeResult } from './report.ts'
import { fuzzSelector, mixed } from './fuzz.ts'
import { caseId, scenarios, type Scenario } from './scenarios.ts'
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
  --json              Emit one machine-readable report after all selected cases.
`

function requireBuild() {
  for (const entry of ['../../lib/bin.js', '../../../../packages/sdk/client/lib/index.js']) {
    if (!existsSync(fileURLToPath(new URL(entry, import.meta.url)))) {
      throw new Error('Missing built CLI or SDK client. Run pnpm run build:artifacts first.')
    }
  }
}

async function main(signal: AbortSignal) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      case: { type: 'string' }, version: { type: 'string' }, catalog: { type: 'string' },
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
  const directory = values.catalog ? resolve(values.catalog) : catalog
  if (values.live && offline) throw new Error(`${command} always runs offline`)
  if ((command === 'chat' || command === 'inspect') && (!values.case || values.json)) {
    throw new Error(`${command} requires --case and does not accept --json`)
  }
  const live = values.live || command === 'chat'
  let options = scenarios
  const adhoc = values.case && fuzzSelector.exec(values.case)
  if (adhoc && !scenarios.some(s => caseId(s) === values.case)) {
    const writer = scenarios.find(s => s.version === adhoc[1])
    if (!writer) throw new Error('Unsupported mixed-case writer. Use verify to list the published versions.')
    if (directory === catalog) throw new Error('Use --catalog with a scratch directory for a new seed.')
    options = [mixed(writer, adhoc[2]!)]
  }
  const selected = options.filter(scenario =>
    (values.case === undefined || values.case === caseId(scenario)) &&
    (values.version === undefined || values.version === scenario.version) &&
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
  const provider = live ? liveModel(process.env) : undefined
  if (command === 'replay' || command === 'chat' ||
    (command === 'record' && selected.some(s => s.sdkFollowups || (s.profile && s.profile !== 'web')))) requireBuild()
  const reader = command === 'replay' ? await import('./replay.ts') : undefined
  const candidate = reader?.candidateVersion()
  if (candidate && !values.json) console.log(`Built dsh ${candidate} · SDK profile`)
  const issues: string[] = []
  if (!values.case && !values.version && !live && command !== 'record') {
    const known = new Set(scenarios.map(caseId))
    if (known.size !== scenarios.length) throw new Error('Duplicate upgrade case ID')
    for (const name of await readdir(directory)) {
      if (!known.has(name)) issues.push(`Unlisted case ${name}`)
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
        for (const log of fixture.logs) process.stdout.write(decoded(log.path, fixture.files.get(log.path)!))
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
      const reason = detail(error, provider?.apiKey)
      const recorded = writers && existsSync(join(directory, name))
      const operation = recorded ? 'verify' : command
      const retry = reproduce(operation)
      if (!values.json) console.error(`FAIL ${name} (${stage})\n${reason}\n${retry}`)
      return { name, writerVersion: scenario.version, passed: false, stage, reason, retry, ...info }
    }
  }
  for (const [i, scenario] of selected.entries()) {
    signal.throwIfAborted()
    results.push(await run(scenario))
    if (writers && selected[i + 1]?.version !== scenario.version) {
      await rm(join(writers, scenario.version), { recursive: true, force: true })
    }
  }
  if (command === 'inspect' || command === 'chat') {
    if (!results[0]?.passed) process.exitCode = 1
    return
  }
  const passed = results.filter(result => result.passed).length
  const summary = { command, live, passed, total: results.length, issues, candidate, results }
  if (values.html) await saveReport(values.html, summary)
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
    console.error(detail(error, process.env.DEEPSEEK_API_KEY))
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
