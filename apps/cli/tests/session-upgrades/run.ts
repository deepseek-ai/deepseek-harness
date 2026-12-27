/** Contributor command for recording, auditing and continuing historical DSH Sessions. */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'
import { catalog, loadCase } from './catalog.ts'
import { record } from './record.ts'
import { caseId, scenarios, type Scenario } from './scenarios.ts'

const usage = `Usage: pnpm run session:upgrades <command> [options]

  record   Install npm writers and create new cases. Never replaces existing files.
  verify   Check original bytes and list observed tools. --json includes event types.
  inspect  Print the original JSONL for one --case, with a header for each Session.
  replay   Continue each Session twice with the built checkout. Uses loopback by default.
  chat     Chat with a disposable copy of one --case using DeepSeek. EOF discards the copy.

  --case <id>         Select a single case by its directory name.
  --version <version> Select all cases written by one exact release.
  --catalog <path>    Read or write a separate catalog.
  --live              Record or replay the real-provider cases with DEEPSEEK_API_KEY.
  --json              Emit one machine-readable report after all selected cases.
`

function describe(error: unknown): string {
  if (error instanceof AggregateError) return error.errors.map(describe).join(' / ')
  if (error instanceof Error) return error.message
  return String(error)
}

function detail(error: unknown, key?: string) {
  const message = describe(error)
  return (key ? message.replaceAll(key, '[redacted]') : message).slice(0, 1_200)
}

function observed(fixture: Awaited<ReturnType<typeof loadCase>>) {
  return {
    sessionId: fixture.root.header.id, format: fixture.root.header.version, sessions: fixture.logs.length,
    tools: fixture.logs.flatMap(log => log.tools.map(call => call.failed ? call.name + '!' : call.name)),
    events: [...new Set(fixture.logs.flatMap(log => log.events.map(event => event.type)))].sort(),
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      case: { type: 'string' }, version: { type: 'string' }, catalog: { type: 'string' },
      live: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  const [command] = positionals
  if (positionals.length !== 1 || !command || !['record', 'verify', 'inspect', 'replay', 'chat'].includes(command)) throw new Error(usage)
  const offline = command === 'verify' || command === 'inspect'
  if (process.platform === 'win32' && !offline) throw new Error('Use a POSIX host for this catalog of POSIX Session paths.')
  const directory = values.catalog ? resolve(values.catalog) : catalog
  if (values.live && offline) throw new Error(`${command} always runs offline`)
  if ((command === 'chat' || command === 'inspect') && (!values.case || values.json)) {
    throw new Error(`${command} requires --case and does not accept --json`)
  }
  const live = values.live || command === 'chat'
  const apiKey = live ? process.env.DEEPSEEK_API_KEY : undefined
  if (live && !apiKey) throw new Error('Set DEEPSEEK_API_KEY for live DeepSeek requests.')
  const selected = scenarios.filter(scenario =>
    (values.case === undefined || values.case === caseId(scenario)) &&
    (values.version === undefined || values.version === scenario.version) &&
    (command !== 'record' || Boolean(scenario.live) === live) &&
    (command !== 'replay' || !live || scenario.live || values.case !== undefined))
  if (!selected.length) throw new Error('No matching cases. Use verify to list the catalog. Live recordings require --live.')
  if (command === 'inspect') {
    const { files, logs } = await loadCase(directory, selected[0]!)
    for (const log of logs) {
      const bytes = files.get(log.path)!
      process.stdout.write(log.path.endsWith('.zstd') ? zstdDecompressSync(bytes) : bytes)
    }
    return
  }
  if (command === 'chat') {
    const { chat } = await import('./replay.ts')
    await chat(await loadCase(directory, selected[0]!), apiKey!)
    return
  }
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
  const writers = command === 'record' ? await mkdtemp(join(tmpdir(), 'dsh-writers-')) : undefined
  const results = []
  async function run(scenario: Scenario) {
    const name = caseId(scenario)
    let stage = writers ? 'record' : 'verify'
    let info: ReturnType<typeof observed> | undefined
    try {
      if (writers) await record(scenario, directory, writers, apiKey)
      stage = 'verify'
      const fixture = await loadCase(directory, scenario)
      info = observed(fixture)
      if (reader) {
        stage = 'replay'
        await reader.replay(fixture, apiKey)
      }
      if (!values.json) console.log(`PASS ${name}  V${info.format}  ${info.tools.join(' ')}`.trimEnd())
      return { name, writer: scenario.version, passed: true, ...info }
    } catch (error) {
      const reason = detail(error, apiKey)
      const retry = ['pnpm run session:upgrades', command, '--case', name]
      if (live) retry.push('--live')
      if (values.catalog) retry.push('--catalog', "'" + directory.replaceAll("'", "'\\''") + "'")
      if (!values.json) console.error(`FAIL ${name} (${stage})\n${reason}\n${retry.join(' ')}`)
      return { name, writer: scenario.version, passed: false, stage, reason, retry: retry.join(' '), ...info }
    }
  }
  try {
    for (const [i, scenario] of selected.entries()) {
      results.push(await run(scenario))
      if (writers && selected[i + 1]?.version !== scenario.version) {
        await rm(join(writers, scenario.version), { recursive: true, force: true })
      }
    }
  } finally {
    if (writers) await rm(writers, { recursive: true, force: true })
  }
  const passed = results.filter(result => result.passed).length
  const summary = { command, live, passed, total: results.length, issues }
  if (values.json) {
    console.log(JSON.stringify({ ...summary, candidate, results }, null, 2))
  } else {
    for (const issue of issues) console.error(issue)
    console.log(`${command}: ${passed}/${results.length} passed`)
  }
  if (issues.length || passed !== results.length) process.exitCode = 1
}

void main().catch((error: unknown) => {
  console.error(detail(error, process.env.DEEPSEEK_API_KEY))
  process.exitCode = 1
})
