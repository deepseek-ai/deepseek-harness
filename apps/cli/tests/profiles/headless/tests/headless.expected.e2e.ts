import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  normalizeSessionLog,
  normalizeSessionSnapshot,
  normalizeSessionSnapshots,
  REPLAY_CREDENTIAL_ENV,
  normalizeStdout,
  scrubModelRequestBulk,
  type NormalizeContext,
} from '@deepseek-ai/dsh-session-snapshot'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import {
  decompressZstdFrame,
  scanZstdFrames,
} from '@deepseek-ai/dsh-session-persistence-jsonl/src/zstd.ts'
import { describe, expect, it, onTestFinished } from 'vitest'
import { headlessOverlayPath, mockHeadlessArgs, nativePatch } from './fixtures/mock-headless.ts'

const goldensDir = fileURLToPath(new URL('./expected/', import.meta.url))
const goalScenarioDir = join(goldensDir, 'goal-tools')
const goalConfigPath = fileURLToPath(new URL('../goal-snapshot.patch.yml', import.meta.url))
const retryScenarioDir = join(goldensDir, 'provider-retry')
const retryConfigPath = fileURLToPath(new URL('../retry-snapshot.patch.yml', import.meta.url))
const credentialsScenarioDir = join(goldensDir, 'missing-credential')
const credentialsConfigPath = fileURLToPath(new URL('../credentials-snapshot.patch.yml', import.meta.url))
// Same keyless composition as the missing-credential scenario: the endpoint is
// never dialed either way, because a supplied-but-unusable key fails credential
// resolution exactly where an absent one does.
const invalidCredentialScenarioDir = join(goldensDir, 'invalid-credential')
const settlementScenarioDir = join(goldensDir, 'subagent-settlement')
const settlementConfigPath = fileURLToPath(new URL('../subagent-settlement-snapshot.patch.yml', import.meta.url))
const teamConfigPath = fileURLToPath(new URL('../team-snapshot.patch.yml', import.meta.url))
const startupFailureConfigPath = fileURLToPath(new URL('./fixtures/startup-activation-error/activation-error.patch.yml', import.meta.url))
const startupFailurePluginUrl = new URL('./fixtures/startup-activation-error/activation-error.mjs', import.meta.url).href
const startupFailureExpected = join(goldensDir, 'startup-activation-error', 'stderr.expected.txt')
const binScript = fileURLToPath(new URL('../../../../../../packages/test-support/loader-smoke/tests/fixtures/headless-driver.ts', import.meta.url))
const dshBinScript = fileURLToPath(new URL('../../../../src/bin.ts', import.meta.url))
const tsconfigPath = fileURLToPath(new URL('../../../../../../tsconfig.json', import.meta.url))
const reasoningConfigPath = fileURLToPath(new URL('./fixtures/cli.patch.yml', import.meta.url))
const deepseekDefaultsConfigPath = fileURLToPath(new URL('./fixtures/deepseek-defaults.patch.yml', import.meta.url))
const piAiDefaultsConfigPath = fileURLToPath(new URL('./fixtures/pi-ai-defaults.patch.yml', import.meta.url))
const piAiConversationUpdatesConfigPath = fileURLToPath(new URL('./fixtures/pi-ai-conversation-updates.patch.yml', import.meta.url))
const autoReviewOverlayPath = fileURLToPath(new URL('./fixtures/auto-review.patch.yml', import.meta.url))
const autoShutdownOverlayPath = fileURLToPath(new URL('./fixtures/auto-shutdown.patch.yml', import.meta.url))
const autoIntegrationPath = fileURLToPath(new URL('../../../../../../packages/experimental/auto-review/cordis.patch.yml', import.meta.url))
const headlessSessionExpected = join(goldensDir, 'headless-profile', 'session.expected.jsonl')
const headlessReasoningExpected = join(goldensDir, 'headless-profile', 'reasoning.stderr.expected.txt')
const headlessFailureExpected = join(goldensDir, 'headless-profile', 'stderr.expected.txt')
const refreshing = process.env.DSH_SNAPSHOT === 'refresh'
/** The shipped base bundle's title output cap, which marks a title request's `max_tokens`. */
const TITLE_MAX_TOKENS = 4096

interface JsonObject {
  [key: string]: unknown
}

/** Framed user text that distinguishes the auxiliary title request from a main request. */
const TITLE_PROMPT_MARKER = 'Generate the session title from this JSON array of human messages'

/** Whether one recorded request body is the auxiliary title request. */
function isTitleRequest(request: JsonObject): boolean {
  return JSON.stringify(request['messages'] ?? null).includes(TITLE_PROMPT_MARKER)
}

interface PersistedLog {
  readonly content: string
  readonly header: JsonObject
}

interface DeepSeekDefaultsServer {
  readonly url: string
  readonly requests: JsonObject[]
  readonly paths: string[]
  close(): Promise<void>
}

/** Compare one current Session with an older committed generation in memory. */
async function expectSessionSnapshot(
  actual: string,
  context: NormalizeContext,
  expectedPath: string,
): Promise<void> {
  const [normalizedActual] = normalizeSessionSnapshots([actual], context)
  const expected = await readFile(expectedPath, 'utf8')
  const [normalizedExpected] = normalizeSessionSnapshots([expected], context)
  expect(parseJsonl(normalizedActual ?? '')).toEqual(parseJsonl(normalizedExpected ?? ''))
}

/** Compare the complete current-writer headless notification sequence. */
async function expectHeadlessStream(normalized: string, expectedPath: string): Promise<void> {
  const expected = await readFile(expectedPath, 'utf8')
  expect(parseJsonl(normalized)).toEqual(parseJsonl(expected))
}

type DeepSeekReply = 'text' | { id: string; name: string; input: JsonObject }

function responseBlock(reply: DeepSeekReply) {
  if (reply === 'text') return {
    start: { type: 'text', text: '' },
    delta: { type: 'text_delta', text: 'DEFAULTS_OK' },
    stop: 'end_turn',
  }
  return {
    start: { type: 'tool_use', id: reply.id, name: reply.name, input: {} },
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) },
    stop: 'tool_use',
  }
}

/** Retain request bodies and serve the scripted tool call or the default text response at each step. */
async function deepseekDefaultsServer(
  options: {
    waitForTitleRequest?: boolean
    piAiCompatibility?: true
    replies?: readonly DeepSeekReply[]
  } = {},
): Promise<DeepSeekDefaultsServer> {
  const requests: JsonObject[] = []
  const paths: string[] = []
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      requests.push(JSON.parse(body) as JsonObject)
      const reply = options.replies?.[requests.length - 1] ?? 'text'
      paths.push(request.url ?? '')
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      let keepAlives = 3
      const write = (): void => {
        // One-shot teardown may cancel background title work after the main response.
        if (keepAlives-- > 0
          || (options.waitForTitleRequest === true && !requests.some(isTitleRequest))) {
          response.write(': keep-alive\n\n')
          timer = setTimeout(write, 60)
          return
        }
        if (options.piAiCompatibility !== true) {
          const block = responseBlock(reply)
          response.end([
            { type: 'message_start', message: { id: 'defaults-response', model: 'deepseek-v4-flash', usage: { input_tokens: 3, output_tokens: 0 } } },
            { type: 'content_block_start', index: 0, content_block: block.start },
            { type: 'content_block_delta', index: 0, delta: block.delta },
            { type: 'content_block_stop', index: 0 },
            { type: 'message_delta', delta: { stop_reason: block.stop }, usage: { output_tokens: 1 } },
            { type: 'message_stop' },
          ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
          return
        }
        response.end([
          'data: {"choices":[{"delta":{"content":"DEFAULTS_OK"}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
          'data: [DONE]',
          '',
        ].join('\n\n'))
      }
      let timer = setTimeout(write, 60)
      response.once('close', () => { clearTimeout(timer) })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('DeepSeek defaults snapshot server has no port')
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    paths,
    close: () => new Promise(resolve => server.close(() => { resolve() })),
  }
}

/** Script Chat Completions responses in request order: `read`, then `snapshot_ping`, then text. */
async function piAiConversationServer(): Promise<DeepSeekDefaultsServer> {
  const requests: JsonObject[] = []
  const agentReplies = [
    { tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: { name: 'read', arguments: '{"file_path":"task.txt"}' } }] },
    { tool_calls: [{ index: 0, id: 'call_ping', type: 'function', function: { name: 'snapshot_ping', arguments: '{}' } }] },
    { content: 'DONE' },
  ]
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      requests.push(JSON.parse(body) as JsonObject)
      const delta = agentReplies[requests.length - 1] ?? { content: 'UNEXPECTED' }
      const finish = 'tool_calls' in delta ? 'tool_calls' : 'stop'
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end([
        `data: ${JSON.stringify({ choices: [{ delta }] })}`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 3, completion_tokens: 1 } })}`,
        'data: [DONE]',
        '',
      ].join('\n\n'))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('pi-ai conversation snapshot server has no port')
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    paths: [],
    close: () => new Promise(resolve => server.close(() => { resolve() })),
  }
}

/** Project one Chat Completions request to its fixture-owned declarations and message roles, tools, and prompt markers. */
function piAiTranscript(request: JsonObject): JsonObject {
  const names = (tools: unknown): string[] => Array.isArray(tools)
    ? tools.map(tool => ((tool as { function: { name: string } }).function.name))
    : []
  return {
    // Profile tools change independently of this scenario; only the fixture's tool is recorded.
    tools: names(request.tools).filter(name => name === 'snapshot_ping'),
    messages: (request.messages as JsonObject[]).map(message => ({
      role: message.role,
      ...message.tools === undefined ? {} : { tools: names(message.tools) },
      ...typeof message.content === 'string' && message.content.includes('Dynamic tool guidance') ? { guidance: true } : {},
    })),
  }
}

function parseJsonl(content: string): JsonObject[] {
  return content.split('\n')
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line) as JsonObject)
}

function contextFromLogs(contents: readonly string[]): NormalizeContext {
  const headers = contents.map(content => parseJsonl(content)[0])
  return {
    sessionIds: headers.flatMap(header => typeof header?.id === 'string' ? [header.id] : []),
    cwd: typeof headers[0]?.cwd === 'string' ? headers[0].cwd : '\0no-cwd\0',
  }
}

function normalizeHeadlessStream(rawStdout: string, cwd: string): string {
  const records = parseJsonl(rawStdout)
  if (records.length === 0) throw new Error('headless snapshot emitted no stream-json records')
  const final = records.at(-1)
  if (final?.type !== 'result') throw new Error('headless snapshot did not end with a result record')
  if (records.slice(0, -1).some(record => record.type !== 'session_event')) {
    throw new Error('headless snapshot emitted a non-event record before its result')
  }

  const sessionIds = [...new Set(records.flatMap(record => typeof record.sessionId === 'string' ? [record.sessionId] : []))]
  if (sessionIds.length !== 1) throw new Error(`headless snapshot streamed ${sessionIds.length} main session ids`)
  const context: NormalizeContext = { sessionIds, cwd }
  const events = records.slice(0, -1).map((record) => {
    if (record.event === null || typeof record.event !== 'object' || Array.isArray(record.event)) {
      throw new Error('headless snapshot emitted an invalid session event')
    }
    return record.event as JsonObject
  })
  const normalizedEvents = parseJsonl(scrubModelRequestBulk(normalizeSessionLog(
    `${events.map(event => JSON.stringify(event)).join('\n')}\n`,
    context,
  )))
  const normalizedRecords = records.map((record, index) => index < normalizedEvents.length
    ? { ...record, event: normalizedEvents[index] }
    : record)
  return normalizeStdout(`${normalizedRecords.map(record => JSON.stringify(record)).join('\n')}\n`, context)
}

/** Zero durable goal timestamps inside both metadata records and rendered XML JSON. */
function normalizeGoalTimestamps(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/("(?:createdAt|updatedAt|clearedAt)":)\d+/g, '$10')
  }
  if (Array.isArray(value)) return value.map(normalizeGoalTimestamps)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      ['createdAt', 'updatedAt', 'clearedAt'].includes(key) && typeof item === 'number'
        ? 0
        : normalizeGoalTimestamps(item),
    ]))
  }
  return value
}

/** Normalize the stream's durable goal timestamps after the shared scrubbers. */
function normalizeGoalStream(rawStdout: string, cwd: string): string {
  return parseJsonl(normalizeHeadlessStream(rawStdout, cwd))
    .map(record => JSON.stringify(normalizeGoalTimestamps(record)))
    .join('\n') + '\n'
}

async function scenarioPrompt(dir: string, label: string): Promise<string> {
  const input = JSON.parse(await readFile(join(dir, 'input.json'), 'utf8')) as {
    steps?: { op?: unknown; text?: unknown }[]
  }
  const prompt = input.steps?.find(step => step.op === 'prompt')?.text
  if (typeof prompt !== 'string') throw new Error(`${label} input has no prompt step`)
  return prompt
}

async function readPersistedLog(file: string): Promise<string> {
  const content = await readFile(file)
  if (!file.endsWith('.zstd')) return content.toString('utf8')
  const scan = scanZstdFrames(content)
  if (scan.tornStart !== undefined) throw new Error(`persisted snapshot log has a torn Zstandard frame: ${file}`)
  const decoded: Buffer[] = []
  for (const frame of scan.frames) {
    decoded.push(await decompressZstdFrame(content.subarray(frame.start, frame.end)))
  }
  return Buffer.concat(decoded).toString('utf8')
}

async function persistedLogs(cwd: string, root: string = join(cwd, '.sessions')): Promise<PersistedLog[]> {
  const files = (await readdir(root, { recursive: true }))
    .filter(file => file.endsWith('.jsonl') || file.endsWith('.jsonl.zstd'))
  return Promise.all(files.map(async (file) => {
    const content = await readPersistedLog(join(root, file))
    return { content, header: parseJsonl(content)[0] ?? {} }
  }))
}

describe('headless stream-json snapshots', () => {

  it('preserves Auto through shutdown and requires its integration when reopening', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'headless-auto-shutdown-'))
    const options = {
      cwd,
      binScript: dshBinScript,
      configPath: autoShutdownOverlayPath,
      tsconfigPath,
      env: { DSH_TELEMETRY_DISABLED: '1' },
    }
    const args = ['headless', '--patch', nativePatch, '--patch', autoShutdownOverlayPath]
    let sessionId = ''
    try {
      for (const wake of [1, 2]) {
        const result = await runLoaderSmoke({
          ...options,
          label: `Auto shutdown wake ${wake}`,
          binArgs: [
            ...args, '--patch', autoIntegrationPath, '--json',
            ...wake === 1 ? ['--permission-mode', 'auto'] : ['--session-id', sessionId],
            'Record this wake without calling tools.',
          ],
          inspect: async () => {
            const logs = await persistedLogs(cwd, join(cwd, '.dsh', 'sessions'))
            expect(logs).toHaveLength(1)
            const log = logs[0]!
            expect(typeof log.header.id).toBe('string')
            sessionId = log.header.id as string
            const events = parseJsonl(log.content)
            expect(events.filter(event => event.type === 'permission/preset').at(-1)?.data)
              .toEqual({ preset: 'auto' })
            expect(events.filter(event => event.type === 'approval/policy').at(-1)?.data)
              .toEqual({ policy: 'ask' })
            expect(events.filter(event => event.type === 'turn/end')).toHaveLength(wake)
          },
        })
        expect(parseJsonl(result.stdout).at(-1)).toMatchObject({
          type: 'final', sessionId, reason: { kind: 'completed' }, text: 'AUTO_SHUTDOWN_OK',
        })
      }
      const beforeRejectedRestore = (await persistedLogs(cwd, join(cwd, '.dsh', 'sessions')))[0]!.content
      const unavailable = await runLoaderSmoke({
        ...options,
        label: 'Auto restore without its integration',
        expectedExitCode: 1,
        binArgs: [...args, '--json', '--session-id', sessionId, '--permission-mode', 'read-only', 'Continue.'],
      })
      expect(unavailable.stderr).toContain('cannot restore preset "auto" without its active integration')
      expect(parseJsonl(unavailable.stdout).some(event => event.type === 'final')).toBe(false)
      const afterRejectedRestore = (await persistedLogs(cwd, join(cwd, '.dsh', 'sessions')))[0]!.content
      expect(afterRejectedRestore.startsWith(beforeRejectedRestore)).toBe(true)
      // Restore records its seed boundary before live publication validates the saved permission.
      const appended = parseJsonl(afterRejectedRestore.slice(beforeRejectedRestore.length))
      expect(appended).toHaveLength(1)
      const { time, ...marker } = appended[0]!
      expect(typeof time).toBe('number')
      expect(marker).toEqual({
        type: 'session/end-seed',
        seq: parseJsonl(beforeRejectedRestore).length - 1,
        data: {},
      })
      await runLoaderSmoke({
        ...options,
        label: 'Change restored Auto to Read only with its integration',
        binArgs: [
          ...args, '--patch', autoIntegrationPath, '--json',
          '--session-id', sessionId, '--permission-mode', 'read-only', 'Continue.',
        ],
        inspect: async () => {
          const log = (await persistedLogs(cwd, join(cwd, '.dsh', 'sessions')))[0]!
          const restored = parseJsonl(log.content)
          expect(restored.filter(event => event.type === 'permission/preset').at(-1)?.data)
            .toEqual({ preset: 'read-only' })
          expect(restored.filter(event => event.type === 'turn/end')).toHaveLength(3)
        },
      })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }, LOADER_SMOKE_TEST_TIMEOUT_MS * 4)

  it.each(['src', 'lib'] as const)('runs one task through the product headless profile command (%s)', async (mode) => {
    const task = 'Prove the product headless profile path with one real tool round trip.'
    const result = await runLoaderSmoke({
      label: 'product headless profile snapshot',
      mode,
      sourceImport: 'tsx/esm',
      tempDirPrefix: 'headless-snapshot-profile-',
      binScript: dshBinScript,
      configPath: headlessOverlayPath,
      binArgs: ['headless', ...mockHeadlessArgs, task],
      tsconfigPath,
      env: {
        ...REPLAY_CREDENTIAL_ENV,
        DSH_PERMISSION_MODE: 'danger-full-access',
        DSH_TELEMETRY_DISABLED: '1',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
      inspect: async (cwd) => {
        const logs = await persistedLogs(cwd, join(cwd, '.dsh', 'sessions'))
        expect(logs).toHaveLength(1)
        const actual = logs[0]
        if (actual === undefined) throw new Error('the headless profile did not persist its session')
        const context = contextFromLogs([actual.content])
        const session = normalizeSessionSnapshot(actual.content, context)
        const titleRequest = parseJsonl(session).find(event => event.type === 'session/title-llm-request')
        expect(titleRequest?.data).toMatchObject({ reasoningEffort: 'off', maxTokens: TITLE_MAX_TOKENS })
        if (refreshing) await writeFile(headlessSessionExpected, session)
        await expectSessionSnapshot(session, context, headlessSessionExpected)
        expect(session).toContain(task)
        expect(session).toContain('CLI tool round trip complete: CLI_TOOL_ROUND_TRIP')
      },
    })

    expect(result.stdout).toBe('CLI tool round trip complete: CLI_TOOL_ROUND_TRIP\n')
    if (refreshing) await writeFile(headlessReasoningExpected, result.stderr)
    expect(result.stderr).toBe(await readFile(headlessReasoningExpected, 'utf8'))
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('projects the same run as JSON events under a generated session identity', async () => {
    const task = 'Prove the machine-readable product headless profile path.'
    const result = await runLoaderSmoke({
      label: 'product headless profile json snapshot',
      tempDirPrefix: 'headless-snapshot-profile-json-',
      binScript: dshBinScript,
      configPath: headlessOverlayPath,
      binArgs: [
        '--profile', 'headless', ...mockHeadlessArgs,
        '--permission-mode', 'workspace-write',
        ...process.platform === 'win32' ? [] : ['--add-dir', await realpath(tmpdir())],
        '--json', task,
      ],
      tsconfigPath,
      env: {
        DSH_PERMISSION_MODE: 'danger-full-access',
        DSH_TELEMETRY_DISABLED: '1',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
      inspect: async (cwd) => {
        const logs = await persistedLogs(cwd, join(cwd, '.dsh', 'sessions'))
        const content = logs[0]?.content ?? ''
        const modes = parseJsonl(content).filter(event => event.type === 'sandbox/mode')
        expect(modes.at(-1)?.data).toEqual({ mode: 'workspace-write' })
        if (process.platform !== 'win32') expect(content).toContain('Additional writable directories:')
      },
    })

    const events = result.stdout.trim().split('\n').map(line => JSON.parse(line) as JsonObject)
    expect(events[0]).toMatchObject({ type: 'session' })
    expect(events[0]?.sessionId).toMatch(/^session-/)
    expect(typeof events[0]?.cwd).toBe('string')
    expect(events.at(-1)).toMatchObject({ type: 'final', sessionId: events[0]?.sessionId, reason: { kind: 'completed' }, text: 'CLI tool round trip complete: CLI_TOOL_ROUND_TRIP' })
    expect(events.map(event => event.type)).toContain('thinking')
    expect(events.map(event => event.type)).toContain('tool_call')
    expect(events.map(event => event.type)).toContain('tool_result')
    expect(events.filter(event => event.type === 'tool_result').every(event => event.status === 'completed')).toBe(true)
    expect(events.map(event => event.type)).not.toContain('error')
    expect(result.stderr).toBe('')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('fails the JSON run when --session-id names no stored Session', async () => {
    const result = await runLoaderSmoke({
      label: 'product headless profile unknown session',
      tempDirPrefix: 'headless-snapshot-profile-unknown-session-',
      binScript: dshBinScript,
      configPath: headlessOverlayPath,
      binArgs: [
        '--profile', 'headless', ...mockHeadlessArgs,
        '--json', '--session-id', 'headless-unknown-session', 'Continue the conversation.',
      ],
      tsconfigPath,
      expectedExitCode: 1,
      env: {
        DSH_TELEMETRY_DISABLED: '1',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
    })

    const events = result.stdout.trim().split('\n').map(line => JSON.parse(line) as JsonObject)
    expect(events).toEqual([{
      type: 'error',
      message: 'session "headless-unknown-session" does not exist; omit --session-id to start a new Session',
    }])
    expect(result.stderr).toContain('omit --session-id to start a new Session')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('resumes one persisted Session across two real --session-id wakes', async () => {
    const firstTask = 'Record the first wake of the resume proof.'
    const secondTask = 'Continue from the first wake of the resume proof.'
    const env = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      DSH_TELEMETRY_DISABLED: '1',
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
    }
    const cwd = await mkdtemp(join(tmpdir(), 'headless-session-resume-'))
    try {
      const first = await runLoaderSmoke({
        label: 'product headless profile resume first wake',
        cwd,
        binScript: dshBinScript,
        configPath: headlessOverlayPath,
        binArgs: ['--profile', 'headless', ...mockHeadlessArgs, '--json', firstTask],
        tsconfigPath,
        env,
      })
      const firstEvents = first.stdout.trim().split('\n').map(line => JSON.parse(line) as JsonObject)
      expect(firstEvents[0]).toMatchObject({ type: 'session' })
      const sessionId = firstEvents[0]?.sessionId
      if (typeof sessionId !== 'string') throw new Error('the first wake reported no Session identity')

      const second = await runLoaderSmoke({
        label: 'product headless profile resume second wake',
        cwd,
        binScript: dshBinScript,
        configPath: headlessOverlayPath,
        binArgs: [
          '--profile', 'headless', ...mockHeadlessArgs,
          '--json', '--permission-mode', 'read-only', '--session-id', sessionId, secondTask,
        ],
        tsconfigPath,
        env,
        inspect: async (inspected) => {
          const logs = await persistedLogs(inspected, join(inspected, '.dsh', 'sessions'))
          expect(logs).toHaveLength(1)
          const content = logs[0]?.content ?? ''
          expect(content).toContain(firstTask)
          expect(content).toContain(secondTask)
          const modes = parseJsonl(content).filter(event => event.type === 'sandbox/mode')
          expect(modes.at(-1)?.data).toEqual({ mode: 'read-only' })
        },
      })
      const secondEvents = second.stdout.trim().split('\n').map(line => JSON.parse(line) as JsonObject)
      expect(secondEvents[0]).toMatchObject({ type: 'session', sessionId })
      expect(secondEvents.at(-1)).toMatchObject({
        type: 'final',
        sessionId,
        reason: { kind: 'completed' },
        text: 'CLI tool round trip complete: CLI_TOOL_ROUND_TRIP',
      })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }, LOADER_SMOKE_TEST_TIMEOUT_MS * 2)

  it.each(['allow', 'deny', 'malformed', 'failed'])('runs Auto mode with noninteractive %s results', async (mode) => {
    const result = await runLoaderSmoke({
      label: `headless Auto mode ${mode}`,
      tempDirPrefix: 'headless-auto-',
      binScript: dshBinScript,
      configPath: autoReviewOverlayPath,
      binArgs: [
        '--profile', 'headless', ...mockHeadlessArgs, '--patch', autoReviewOverlayPath,
        '--permission-mode', 'auto', '--approval-policy', 'never', '--json', 'Run the CLI probe.',
      ],
      tsconfigPath,
      env: { DSH_AUTO_REVIEW_TEST_MODE: mode, DSH_TELEMETRY_DISABLED: '1' },
      inspect: async (cwd) => {
        const logs = await persistedLogs(cwd, join(cwd, '.dsh', 'sessions'))
        expect(logs).toHaveLength(1)
        const events = parseJsonl(logs[0]!.content)
        expect(events.find(event => event.type === 'user/message')?.data).toMatchObject({
          source: { kind: 'user' },
        })
        expect(events.some(event => event.type === 'approval/asked')).toBe(false)
        expect(events.filter(event => event.type === 'approval/policy').at(-1)?.data).toEqual({ policy: 'never' })
        const records = events.filter(event => event.type === 'plugin:auto-review/review')
        expect(records).toHaveLength(1)
        const record = records[0]?.data as JsonObject | undefined
        if (mode === 'allow') {
          expect(record).toMatchObject({ kind: 'reviewed', attempts: 1, calls: [{ outcome: 'allow' }] })
          expect((record?.calls as JsonObject[] | undefined)?.[0]).not.toHaveProperty('index')
        } else if (mode === 'deny') {
          expect(record).toMatchObject({
            kind: 'reviewed',
            calls: [{ risk: 'medium', userApproval: null, outcome: 'deny', rationale: 'The caller did not authorize this target.' }],
          })
        } else {
          expect(record).toMatchObject({
            kind: 'failed',
            attended: false,
            failure: { code: mode === 'malformed' ? 'INVALID_VERDICT' : 'SERVER' },
          })
        }
      },
    })
    const events = parseJsonl(result.stdout)
    const tool = events.find(event => event.type === 'tool_result')
    if (mode === 'allow') {
      expect(tool?.status).toBe('completed')
      expect(tool?.result).toContain('CLI_TOOL_ROUND_TRIP')
      expect(tool).not.toHaveProperty('error')
    } else if (mode === 'deny') {
      expect(tool).toMatchObject({
        status: 'error',
        error: { code: 'AUTO_REVIEW_DENIED', reason: 'The caller did not authorize this target.' },
      })
      expect(tool?.result).toContain('The auto-permission reviewer rejected call 1 of your response, so it was not executed. Risk: medium.')
      expect(tool?.result).not.toContain('CLI_TOOL_ROUND_TRIP')
    } else {
      expect(tool).toMatchObject({ status: 'error', error: { code: 'AUTO_REVIEW_FAILED' } })
      expect(tool?.result).toContain('The auto-permission reviewer couldn\'t review call 1 of your response, so it was not executed:')
      expect(tool?.result).toContain('wrap up your work and stop')
      expect(tool?.result).not.toContain('CLI_TOOL_ROUND_TRIP')
    }
    expect(events.at(-1)).toMatchObject({ type: 'final', reason: { kind: 'completed' } })
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('rejects Auto selection without the experimental integration', async () => {
    const result = await runLoaderSmoke({
      label: 'headless absent Auto integration', tempDirPrefix: 'headless-auto-absent-',
      binScript: dshBinScript, configPath: headlessOverlayPath,
      binArgs: ['--profile', 'headless', ...mockHeadlessArgs, '--permission-mode', 'auto', '--json', 'Do it.'],
      tsconfigPath, expectedExitCode: 1, env: { DSH_TELEMETRY_DISABLED: '1' },
    })
    const events = parseJsonl(result.stdout)
    expect(events).toHaveLength(1)
    expect(events[0]?.type).toBe('error')
    expect(events[0]?.message).toContain('auto')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('resumes an Auto denial with caller attribution and saved policy', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'headless-auto-resume-'))
    const args = ['--profile', 'headless', ...mockHeadlessArgs, '--patch', autoReviewOverlayPath, '--json']
    try {
      const first = await runLoaderSmoke({
        label: 'headless Auto denied wake', cwd, binScript: dshBinScript, configPath: autoReviewOverlayPath,
        binArgs: [...args, '--permission-mode', 'auto', '--approval-policy', 'never', 'Run the CLI probe.'], tsconfigPath,
        env: { DSH_AUTO_REVIEW_TEST_MODE: 'deny', DSH_TELEMETRY_DISABLED: '1' },
      })
      const sessionId = parseJsonl(first.stdout)[0]?.sessionId
      if (typeof sessionId !== 'string') throw new Error('missing Auto Session identity')
      expect(parseJsonl(first.stdout).find(event => event.type === 'tool_result')).toMatchObject({
        error: { code: 'AUTO_REVIEW_DENIED' },
      })
      const second = await runLoaderSmoke({
        label: 'headless Auto authorized wake', cwd, binScript: dshBinScript, configPath: autoReviewOverlayPath,
        binArgs: [...args, '--session-id', sessionId, 'I authorize the exact CLI probe. Retry it.'], tsconfigPath,
        env: { DSH_AUTO_REVIEW_TEST_MODE: 'allow', DSH_TELEMETRY_DISABLED: '1' },
        inspect: async (directory) => {
          const logs = await persistedLogs(directory, join(directory, '.dsh', 'sessions'))
          expect(logs).toHaveLength(1)
          const events = parseJsonl(logs[0]!.content)
          const sources = events.filter(event => event.type === 'user/message')
            .map(event => (event.data as { source: { kind: string } }).source)
            .filter(source => source.kind === 'user')
          expect(sources).toEqual([{ kind: 'user' }, { kind: 'user' }])
          expect(events.filter(event => event.type === 'permission/preset').at(-1)?.data).toEqual({ preset: 'auto' })
          expect(events.some(event => event.type === 'approval/asked')).toBe(false)
        },
      })
      expect(parseJsonl(second.stdout).at(-1)).toMatchObject({
        type: 'final', sessionId, reason: { kind: 'completed' },
        text: 'CLI tool round trip complete: CLI_TOOL_ROUND_TRIP',
      })
    } finally { await rm(cwd, { recursive: true, force: true }) }
  }, LOADER_SMOKE_TEST_TIMEOUT_MS * 2)

  it('reviews run_code once before direct and nested writes on new and resumed unattended Auto sessions', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'headless-auto-ptc-'))
    onTestFinished(() => rm(cwd, { recursive: true, force: true }))
    const modelPatch = fileURLToPath(new URL('./fixtures/auto-review-model.patch.yml', import.meta.url))
    const modes = ['deny', 'failed', 'allow'] as const
    const input = {
      code: [
        'await (await import("node:fs/promises")).writeFile("direct.txt", "approved", { flag: "wx" })',
        'await tools.write({ file_path: "nested.txt", content: "approved" })',
      ].join('\n'),
      description: 'Write both approved files.',
    }
    const server = await deepseekDefaultsServer({
      replies: modes.flatMap<DeepSeekReply>(mode => [{ id: `write-${mode}`, name: 'run_code', input }, 'text']),
    })
    onTestFinished(() => server.close())

    let sessionId: string | undefined
    for (const mode of modes) {
      const selection = sessionId === undefined
        ? ['--permission-mode', 'auto', '--approval-policy', 'never']
        : ['--session-id', sessionId]
      const result = await runLoaderSmoke({
        label: `headless run_code Auto ${mode}`, cwd, binScript: dshBinScript, configPath: autoReviewOverlayPath, tsconfigPath,
        binArgs: [
          'headless', '--patch', modelPatch, '--patch', autoReviewOverlayPath,
          '--json', ...selection, 'Write direct.txt and nested.txt.',
        ],
        env: {
          DEEPSEEK_API_KEY: 'headless-auto-test', DEEPSEEK_BASE_URL: server.url,
          DSH_AUTO_REVIEW_TEST_MODE: mode, DSH_TELEMETRY_DISABLED: '1',
        },
      })
      const stream = parseJsonl(result.stdout)
      const id = stream[0]?.sessionId
      if (typeof id !== 'string') throw new Error('missing Auto Session identity')
      sessionId ??= id
      expect(stream[0]).toMatchObject({ type: 'session', sessionId })
      expect(stream.at(-1)).toMatchObject({ type: 'final', sessionId, reason: { kind: 'completed' }, text: 'DEFAULTS_OK' })
      const tools = stream.filter(event => event.type === 'tool_call' || event.type === 'tool_result')
      expect(tools).toMatchObject([
        { type: 'tool_call', tool: 'run_code', callId: `write-${mode}`, input },
        { type: 'tool_result', callId: `write-${mode}`, status: mode === 'allow' ? 'completed' : 'error' },
      ])
      if (mode === 'deny') {
        expect(tools[1]?.error).toMatchObject({ code: 'AUTO_REVIEW_DENIED', reason: 'The caller did not authorize this target.' })
      } else if (mode === 'failed') {
        expect(tools[1]?.error).toMatchObject({ code: 'AUTO_REVIEW_FAILED' })
        expect(tools[1]?.error).toHaveProperty('reason', expect.stringContaining('review provider unavailable'))
      } else {
        expect(tools[1]).not.toHaveProperty('error')
      }
      for (const name of ['direct.txt', 'nested.txt']) {
        const file = readFile(join(cwd, name), 'utf8')
        if (mode === 'allow') await expect(file).resolves.toBe('approved')
        else await expect(file).rejects.toMatchObject({ code: 'ENOENT' })
      }
    }

    expect(server.requests).toHaveLength(2 * modes.length)
    expect(server.requests[0]).toMatchObject({ tools: [{ name: 'run_code' }] })
    const logs = await persistedLogs(cwd, join(cwd, '.dsh', 'sessions'))
    expect(logs).toHaveLength(1)
    const events = parseJsonl(logs[0]!.content)
    expect(events.filter(event => event.type === 'permission/preset').at(-1)?.data).toEqual({ preset: 'auto' })
    expect(events.filter(event => event.type === 'approval/policy').at(-1)?.data).toEqual({ policy: 'never' })
    expect(events.some(event => event.type === 'approval/asked')).toBe(false)
    expect(events.filter(event => event.type === 'plugin:auto-review/review').map(event => event.data)).toMatchObject([
      { kind: 'reviewed', attempts: 1, calls: [{ callId: 'write-deny', name: 'run_code', outcome: 'deny' }] },
      { kind: 'failed', attended: false, calls: [{ callId: 'write-failed', name: 'run_code' }], failure: { code: 'SERVER' } },
      { kind: 'reviewed', attempts: 1, calls: [{ callId: 'write-allow', name: 'run_code', outcome: 'allow' }] },
    ])
    const nested = { rootCallId: 'write-allow', name: 'write' }
    expect(events.filter(event => event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch')).toMatchObject([
      { type: 'tool/ptc-dispatch-start', data: nested },
      { type: 'tool/ptc-dispatch', data: { ...nested, isError: false } },
    ])
  }, LOADER_SMOKE_TEST_TIMEOUT_MS * 3)

  it('prints a terminal model failure through the product headless profile command', async () => {
    const result = await runLoaderSmoke({
      label: 'product headless profile model failure snapshot',
      tempDirPrefix: 'headless-snapshot-profile-failure-',
      binScript: dshBinScript,
      configPath: headlessOverlayPath,
      binArgs: ['--profile', 'headless', ...mockHeadlessArgs, 'Trigger the keyless model failure.'],
      tsconfigPath,
      expectedExitCode: 1,
      env: {
        DSH_CLI_MOCK_FAILURE: '1',
        DSH_TELEMETRY_DISABLED: '1',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
    })

    expect(result.stdout).toBe('\n')
    await expect(result.stderr).toMatchFileSnapshot(headlessFailureExpected)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('warns about an unrelated activation error and completes the headless task', async () => {
    const result = await runLoaderSmoke({
      label: 'headless best-effort startup snapshot',
      tempDirPrefix: 'headless-snapshot-startup-error-',
      binScript: dshBinScript,
      configPath: startupFailureConfigPath,
      binArgs: [
        '--profile', 'headless',
        ...mockHeadlessArgs,
        '--patch', startupFailureConfigPath,
        'Complete the task despite the unrelated startup failure.',
      ],
      tsconfigPath,
      env: {
        DSH_PERMISSION_MODE: 'danger-full-access',
        DSH_TELEMETRY_DISABLED: '1',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
    })
    expect(result.stdout).toBe('CLI tool round trip complete: CLI_TOOL_ROUND_TRIP\n')
    await expect(result.stderr.replaceAll(startupFailurePluginUrl, './activation-error.mjs'))
      .toMatchFileSnapshot(startupFailureExpected)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('retries a transient provider failure through the one-shot app', async () => {
    const prompt = await scenarioPrompt(retryScenarioDir, 'provider-retry')
    const streamExpected = join(retryScenarioDir, 'stream-json.expected.jsonl')
    let runCwd = ''
    const result = await runLoaderSmoke({
      label: 'provider retry headless stream-json snapshot',
      tempDirPrefix: 'headless-snapshot-provider-retry-',
      binScript,
      libBinScript: binScript,
      configPath: retryConfigPath,
      binArgs: [retryConfigPath, prompt],
      tsconfigPath,
      env: {
        ...REPLAY_CREDENTIAL_ENV,
        DSH_SNAPSHOT: 'replay',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
      prepare: (cwd) => { runCwd = cwd },
      inspect: async (cwd) => {
        const logs = await persistedLogs(cwd)
        expect(logs).toHaveLength(1)
        const records = parseJsonl(logs[0]?.content ?? '')
        const retries = records.filter(record => record.type === 'llm/retry')
        expect(retries).toHaveLength(1)
        expect(retries[0]?.data).toMatchObject({
          provider: 'deepseek-official',
          mode: 'normal',
          policyKey: '["normal",1,["RATE_LIMIT"],1,1,0]',
          retry: 1,
          maxRetries: 1,
          delayMs: 1,
          failure: { message: 'snapshot transient failure', code: 'RATE_LIMIT', status: 429 },
        })
      },
    })

    expect(result.stderr).toBe('')
    const normalized = normalizeHeadlessStream(result.stdout, runCwd)
    if (refreshing) await writeFile(streamExpected, normalized)
    await expectHeadlessStream(normalized, streamExpected)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('logs actionable missing-credential guidance through the one-shot app', async () => {
    const streamExpected = join(credentialsScenarioDir, 'stream-json.expected.jsonl')
    let runCwd = ''
    const result = await runLoaderSmoke({
      label: 'missing-credential headless stream-json snapshot',
      tempDirPrefix: 'headless-snapshot-missing-credential-',
      binScript,
      libBinScript: binScript,
      configPath: credentialsConfigPath,
      binArgs: [credentialsConfigPath, 'say pong'],
      tsconfigPath,
      env: {
        // First-run posture: no key in the environment, none under ./.dsh.
        DEEPSEEK_API_KEY: '',
        DEEPSEEK_BASE_URL: '',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
      prepare: (cwd) => { runCwd = cwd },
    })

    // The failure reaches the caller through the stream, not stderr; the
    // recorded transcript below pins the guidance text itself, which names
    // both places a credential can come from and nothing else.
    expect(result.stderr).toBe('')
    const normalized = normalizeHeadlessStream(result.stdout, runCwd)
    if (refreshing) await writeFile(streamExpected, normalized)
    await expectHeadlessStream(normalized, streamExpected)
    // The durable failure leads with the credential store — the path that
    // keeps the secret out of configuration files — then names the launching
    // environment, and stops there: configuration carries the reference, so
    // there is no literal-key escape hatch left to offer.
    expect(normalized).toContain(
      'store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it),',
    )
    expect(normalized).toContain('or export DEEPSEEK_API_KEY in the launching environment')
    expect(normalized).not.toContain('as a last resort')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('logs actionable invalid-credential guidance through the one-shot app', async () => {
    const streamExpected = join(invalidCredentialScenarioDir, 'stream-json.expected.jsonl')
    let runCwd = ''
    const result = await runLoaderSmoke({
      label: 'invalid-credential headless stream-json snapshot',
      tempDirPrefix: 'headless-snapshot-invalid-credential-',
      binScript,
      libBinScript: binScript,
      configPath: credentialsConfigPath,
      binArgs: [credentialsConfigPath, 'say pong'],
      tsconfigPath,
      env: {
        // A key that exists but no HTTP header can carry — the paste the
        // credential guard exists for: without it, `fetch` refuses to build
        // the header and the turn ends on a retried ByteString TypeError.
        DEEPSEEK_API_KEY: 'sk-\u{1F600}pasted-from-a-chat-window',
        DEEPSEEK_BASE_URL: '',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
      prepare: (cwd) => { runCwd = cwd },
    })

    expect(result.stderr).toBe('')
    const normalized = normalizeHeadlessStream(result.stdout, runCwd)
    if (refreshing) await writeFile(streamExpected, normalized)
    await expectHeadlessStream(normalized, streamExpected)
    // The durable failure names the reference to correct and the writer that
    // usually owns it, and stays true in a composition that mounts no Models
    // page at all.
    expect(normalized).toContain('the API key resolved from DEEPSEEK_API_KEY contains characters')
    expect(normalized).toContain('the web Models page writes it')
    // Neither the key nor its transport-level symptom (the ByteString error)
    // may reach the user: the code point of one character is still the key.
    expect(normalized).not.toContain('pasted-from-a-chat-window')
    expect(normalized).not.toContain('ByteString')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('logs the model default and a dynamic next-step reasoning effort', async () => {
    const result = await runLoaderSmoke({
      label: 'reasoning effort headless stream-json snapshot',
      tempDirPrefix: 'headless-snapshot-reasoning-effort-',
      binScript,
      libBinScript: binScript,
      configPath: reasoningConfigPath,
      binArgs: [reasoningConfigPath, 'prove dynamic reasoning effort'],
      tsconfigPath,
    })

    expect(result.stderr).toBe('')
    const headers = parseJsonl(result.stdout)
      .map(record => record.event)
      .filter((event): event is JsonObject => (
        event !== null
        && typeof event === 'object'
        && !Array.isArray(event)
        && 'type' in event
        && event.type === 'request/header'
      ))
      .map((event) => {
        const data = event.data as JsonObject
        return (data.header as JsonObject).config
      })
    expect(headers).toMatchInlineSnapshot(`
      [
        {
          "model": "cli-mock",
          "provider": "cli-mock",
          "reasoningEffort": "high",
        },
        {
          "model": "cli-mock",
          "provider": "cli-mock",
          "reasoningEffort": "off",
        },
      ]
    `)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('keeps provider comments alive and sends DeepSeek defaults through the one-shot app', async () => {
    const server = await deepseekDefaultsServer()
    try {
      const result = await runLoaderSmoke({
        label: 'DeepSeek adapter defaults headless stream-json snapshot',
        tempDirPrefix: 'headless-snapshot-deepseek-defaults-',
        binScript,
        libBinScript: binScript,
        configPath: deepseekDefaultsConfigPath,
        binArgs: [
          deepseekDefaultsConfigPath,
          'return the deterministic response',
        ],
        tsconfigPath,
        env: {
          // Configuration carries only the reference; the key rides the
          // launching environment, which is the whole credential plane here.
          DEEPSEEK_API_KEY: 'snapshot-key',
          DSH_SNAPSHOT_BASE_URL: server.url,
          NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
        },
      })

      expect(result.stderr).toBe('')
      expect(server.requests).toHaveLength(2)
      expect(server.paths).toEqual(['/v1/messages', '/v1/messages'])
      const agentRequest = server.requests.find(request => request.max_tokens === 256_000)
      const titleRequest = server.requests.find(isTitleRequest)
      expect(titleRequest?.max_tokens).toBe(TITLE_MAX_TOKENS)
      expect(agentRequest?.output_config).toEqual({ effort: 'low' })
      expect(titleRequest).toBeDefined()
      const header = (parseJsonl(result.stdout)
        .map(record => record.event)
        .find((event): event is JsonObject => (
          event !== null
          && typeof event === 'object'
          && !Array.isArray(event)
          && 'type' in event
          && event.type === 'request/header'
        ))?.data as JsonObject | undefined)?.header as JsonObject | undefined
      expect(header?.config).toMatchInlineSnapshot(`
        {
          "maxTokens": 256000,
          "model": "deepseek-v4-flash",
          "provider": "deepseek-official",
          "reasoningEffort": "low",
        }
      `)
      expect(header?.adapterDefaults).toEqual({
        maxTokens: true,
        reasoningEffort: true,
      })
    } finally {
      await server.close()
    }
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('keeps the compatibility stream open until the title request arrives', async () => {
    const server = await deepseekDefaultsServer({ waitForTitleRequest: true, piAiCompatibility: true })
    try {
      const response = await fetch(server.url, {
        method: 'POST',
        body: JSON.stringify({ max_tokens: 1024 }),
      })
      const reader = response.body!.getReader()
      try {
        const decoder = new TextDecoder()
        let body = ''
        // Four heartbeats cross the ordinary fixture's three-heartbeat response.
        while (body.split(': keep-alive\n\n').length < 5) {
          const chunk = await reader.read()
          expect(chunk.done).toBe(false)
          body += decoder.decode(chunk.value)
          expect(body).not.toContain('data:')
        }
        const title = await fetch(server.url, {
          method: 'POST',
          body: JSON.stringify({
            max_tokens: TITLE_MAX_TOKENS,
            messages: [{ role: 'user', content: [{ type: 'text', text: TITLE_PROMPT_MARKER }] }],
          }),
        })
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          body += decoder.decode(chunk.value)
        }
        expect(body).toContain('data: [DONE]')
        expect(await title.text()).toContain('data: [DONE]')
      } finally {
        await reader.cancel()
      }
    } finally {
      await server.close()
    }
  })

  it('sends pi-ai DeepSeek compatibility through the one-shot app', async () => {
    const server = await deepseekDefaultsServer({ waitForTitleRequest: true, piAiCompatibility: true })
    try {
      const result = await runLoaderSmoke({
        label: 'pi-ai DeepSeek compatibility headless stream-json snapshot',
        tempDirPrefix: 'headless-snapshot-pi-ai-defaults-',
        binScript,
        libBinScript: binScript,
        configPath: piAiDefaultsConfigPath,
        binArgs: [
          piAiDefaultsConfigPath,
          'return the deterministic response',
        ],
        tsconfigPath,
        env: {
          DEEPSEEK_API_KEY: 'snapshot-key',
          DSH_SNAPSHOT_BASE_URL: server.url,
          NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
        },
      })

      expect(result.stderr).toBe('')
      expect(server.requests).toHaveLength(2)
      const agentRequest = server.requests.find(request => !isTitleRequest(request))
      const titleRequest = server.requests.find(isTitleRequest)
      expect(agentRequest).not.toHaveProperty('max_completion_tokens')
      expect(titleRequest?.max_tokens).toBe(TITLE_MAX_TOKENS)
      const header = (parseJsonl(result.stdout)
        .map(record => record.event)
        .find((event): event is JsonObject => (
          event !== null
          && typeof event === 'object'
          && !Array.isArray(event)
          && 'type' in event
          && event.type === 'request/header'
        ))?.data as JsonObject | undefined)?.header as JsonObject | undefined
      expect(header?.config).toMatchInlineSnapshot(`
        {
          "maxTokens": 1024,
          "model": "deepseek-flash",
          "provider": "deepseek",
          "reasoningEffort": "low",
        }
      `)
      expect(header?.adapterDefaults).toEqual({
        maxTokens: true,
        reasoningEffort: true,
      })
    } finally {
      await server.close()
    }
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('sends pi-ai Kimi prompt and tool updates in conversation history', async () => {
    const server = await piAiConversationServer()
    try {
      const result = await runLoaderSmoke({
        label: 'pi-ai Kimi conversation updates headless stream-json snapshot',
        tempDirPrefix: 'headless-snapshot-pi-ai-conversation-updates-',
        binScript,
        libBinScript: binScript,
        configPath: piAiConversationUpdatesConfigPath,
        binArgs: [
          piAiConversationUpdatesConfigPath,
          'read task.txt and follow it',
        ],
        tsconfigPath,
        prepare: cwd => writeFile(join(cwd, 'task.txt'), 'Call snapshot_ping once.\n'),
        env: {
          MOONSHOT_API_KEY: 'snapshot-key',
          DSH_SNAPSHOT_BASE_URL: server.url,
          NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
        },
      })

      expect(result.stderr).toBe('')
      expect(parseJsonl(result.stdout).at(-1)).toMatchObject({ type: 'result', output: 'DONE' })
      expect(server.requests.map(piAiTranscript)).toMatchInlineSnapshot(`
        [
          {
            "messages": [
              {
                "role": "system",
              },
              {
                "role": "user",
              },
              {
                "role": "user",
              },
            ],
            "tools": [],
          },
          {
            "messages": [
              {
                "role": "system",
              },
              {
                "role": "user",
              },
              {
                "role": "user",
              },
              {
                "role": "assistant",
              },
              {
                "role": "tool",
              },
              {
                "guidance": true,
                "role": "system",
              },
              {
                "role": "system",
                "tools": [
                  "snapshot_ping",
                ],
              },
            ],
            "tools": [],
          },
          {
            "messages": [
              {
                "role": "system",
              },
              {
                "role": "user",
              },
              {
                "role": "user",
              },
              {
                "role": "assistant",
              },
              {
                "role": "tool",
              },
              {
                "guidance": true,
                "role": "system",
              },
              {
                "role": "assistant",
              },
              {
                "role": "tool",
              },
            ],
            "tools": [],
          },
        ]
      `)
    } finally {
      await server.close()
    }
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('runs a keyless Agent Team with described teammates, sibling messages, dependent tasks, waiting, and Lead aggregation', async () => {
    let projection: unknown
    const result = await runLoaderSmoke({
      label: 'Agent Teams headless snapshot',
      tempDirPrefix: 'headless-snapshot-agent-team-',
      binScript,
      libBinScript: binScript,
      configPath: teamConfigPath,
      binArgs: [
        teamConfigPath,
        '请使用 Agent Teams 把调研和实现拆给两个 teammate，等待完成后汇总。',
      ],
      tsconfigPath,
      processTimeoutMs: 60_000,
      env: {
        DSH_SNAPSHOT: 'team',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
      inspect: async (cwd) => {
        const logs = await persistedLogs(cwd)
        const parent = logs.find(log => typeof log.header.parentSession !== 'string')
        if (parent === undefined) throw new Error('Agent Teams snapshot did not persist its Lead')
        const rows = parseJsonl(parent.content)
        const teammates = rows.filter(row => row.type === 'subagent/catalog')
          .flatMap(row => typeof (row.data as JsonObject).label === 'string' && ((row.data as JsonObject).label as string).startsWith('Own deterministic ') ? [(row.data as JsonObject).label as string] : [])
        const tasks = rows.filter(row => row.type === 'team/task')
          .map(row => ((row.data as JsonObject).task as JsonObject))
        const latestTasks = Object.values(Object.fromEntries(tasks.map(task => [String(task.subject), task])))
        const implementer = logs.find(log => typeof log.header.parentSession === 'string'
          && parseJsonl(log.content).some((row) => {
            if (row.type !== 'user/message') return false
            const content: unknown = (row.data as JsonObject).content
            return Array.isArray(content) && content.some((block: unknown) => (
              typeof block === 'object' && block !== null && !Array.isArray(block)
              && (block as JsonObject).type === 'text'
              && typeof (block as JsonObject).text === 'string'
              && ((block as JsonObject).text as string).includes('IMPLEMENTER_MARK')
            ))
          }))
        if (implementer === undefined) throw new Error('Agent Teams snapshot did not persist the implementer')
        const implementerRows = parseJsonl(implementer.content)
        const steeredInboxIndex = implementerRows.findIndex((row) => {
          if (row.type !== 'agent/inbox/spliced') return false
          const data = row.data as JsonObject
          const inserted: unknown = data.inserted
          return data.target === 'next-step' && Array.isArray(inserted)
            && inserted.some((message: unknown) => {
              if (typeof message !== 'object' || message === null || Array.isArray(message)) return false
              const source = (message as JsonObject).source
              return typeof source === 'object' && source !== null && !Array.isArray(source)
                && (source as JsonObject).kind === 'agent-message'
            })
        })
        const steeredMessageIndex = implementerRows.findIndex((row) => {
          if (row.type !== 'user/message') return false
          const source = (row.data as JsonObject).source
          return typeof source === 'object' && source !== null && !Array.isArray(source)
            && (source as JsonObject).kind === 'agent-message'
            && (source as JsonObject).senderSessionId !== parent.header.id
        })
        const openTurnStart = implementerRows.findLastIndex((row, index) => (
          index < steeredMessageIndex && row.type === 'turn/start'
        ))
        const openTurnEnd = implementerRows.findLastIndex((row, index) => (
          index < steeredMessageIndex && row.type === 'turn/end'
        ))
        const completionAfterSteer = implementerRows.some((row, index) => {
          if (index <= steeredMessageIndex || row.type !== 'tool/call') return false
          const data = row.data as JsonObject
          if (data.name !== 'team_task_update' || typeof data.arguments !== 'string') return false
          return (JSON.parse(data.arguments) as JsonObject).action === 'complete'
        })
        const identities = logs.flatMap((log) => {
          if (log === parent) return []
          const initial = parseJsonl(log.content).find(row => row.type === 'user/message'
            && ((row.data as JsonObject).source as JsonObject).kind === 'agent-message')
          if (initial === undefined) throw new Error('Teammate Session has no initial task')
          const content = (initial.data as JsonObject).content as JsonObject[]
          expect(content).toHaveLength(3)
          expect(content[0]).toEqual({ type: 'text', text: 'Agent lead sent a message: ' })
          const context = parseJsonl(log.content).find(row => row.type === 'user/message'
            && ((row.data as JsonObject).source as JsonObject).kind === 'runtime-context')
          const source = (context?.data as JsonObject)?.source as JsonObject
          const sections = source?.sections as JsonObject[] | undefined
          const leadId = parent.header.id as string
          const text = (name: string) => {
            const value = sections?.find(section => section.name === name)?.text
            if (typeof value !== 'string') throw new Error(`Teammate runtime context has no ${name}`)
            return value.replaceAll(log.header.id as string, '<self>').replaceAll(leadId, '<lead>')
          }
          expect(sections?.some(section => section.name === 'team:identity')).toBe(false)
          return [text('subagent:identity')]
        }).sort()
        const allRows = logs.flatMap(log => parseJsonl(log.content))
        const messageSources = allRows.flatMap((row) => {
          const data = row.data as JsonObject
          if (row.type === 'user/message') return [(data.source as JsonObject).kind]
          if (row.type === 'agent/inbox/spliced') {
            return (data.inserted as JsonObject[]).map(message => (message.source as JsonObject).kind)
          }
          return []
        })
        expect(messageSources).not.toContain('team-task-change')
        const waitIds = new Set(allRows.filter(row => row.type === 'tool/call'
          && (row.data as JsonObject).name === 'wait_agent').map(row => (row.data as JsonObject).callId))
        const waitResults = allRows.filter((row) => {
          if (row.type !== 'tool/result') return false
          const message = (row.data as JsonObject).message as JsonObject
          return waitIds.has((message.source as JsonObject).callId)
        })
        expect(waitResults).toHaveLength(waitIds.size)
        for (const row of waitResults) {
          const message = (row.data as JsonObject).message as JsonObject
          expect(message.isError).not.toBe(true)
          const content = message.content as JsonObject[]
          expect(JSON.parse(content.filter(block => block.type === 'text').map(block => block.text).join('')))
            .toEqual({ timedOut: false })
        }
        projection = {
          sessions: logs.length,
          identities,
          teammates: [...teammates].sort(),
          tasks: latestTasks.map(task => ({
            subject: task.subject,
            revision: task.revision,
            status: task.status,
          })).sort((left, right) => String(left.subject).localeCompare(String(right.subject))),
          queuedMessages: rows.filter(row => row.type === 'team/message/queued').length,
          deliveredMessages: rows.filter(row => row.type === 'team/message/delivered').length,
          waited: rows.some(row => row.type === 'tool/call'
            && (row.data as JsonObject).name === 'wait_agent'),
          checkedAgents: rows.some(row => row.type === 'tool/call'
            && (row.data as JsonObject).name === 'list_agents'),
          steerEvidence: {
            nextStepInbox: steeredInboxIndex >= 0,
            messageEntered: steeredMessageIndex > steeredInboxIndex,
            enteredOpenTurn: openTurnStart > openTurnEnd,
            completedAfterMessage: completionAfterSteer,
          },
        }
      },
    })
    expect(result.stderr).toBe('')
    expect(parseJsonl(result.stdout).at(-1)).toMatchObject({
      type: 'result',
      output: 'TEAM_TASKS_OK: both teammates and dependent tasks completed.',
    })
    expect(projection).toMatchInlineSnapshot(`
      {
        "checkedAgents": true,
        "deliveredMessages": 0,
        "identities": [
          "You are a subagent delegated by agent "lead".
      Your name is "agent-1".
      The root agent of your collaboration tree is "lead".

      To message other agents, use send_message({ agent: "<agent-name>", message: "..." }).
      Use list_agents({}) to find your collaborator agents and their names.",
          "You are a subagent delegated by agent "lead".
      Your name is "agent-2".
      The root agent of your collaboration tree is "lead".

      To message other agents, use send_message({ agent: "<agent-name>", message: "..." }).
      Use list_agents({}) to find your collaborator agents and their names.",
        ],
        "queuedMessages": 0,
        "sessions": 3,
        "steerEvidence": {
          "completedAfterMessage": true,
          "enteredOpenTurn": true,
          "messageEntered": true,
          "nextStepInbox": true,
        },
        "tasks": [
          {
            "revision": 3,
            "status": "completed",
            "subject": "Implementation",
          },
          {
            "revision": 3,
            "status": "completed",
            "subject": "Research",
          },
        ],
        "teammates": [
          "Own deterministic implementation.",
          "Own deterministic research.",
        ],
        "waited": true,
      }
    `)
  }, 75_000)

  it('replays persisted goal tools through the one-shot app', async () => {
    const prompt = await scenarioPrompt(goalScenarioDir, 'goal-tools')
    const streamExpected = join(goalScenarioDir, 'stream-json.expected.jsonl')
    let runCwd = ''
    const result = await runLoaderSmoke({
      label: 'goal tools headless stream-json snapshot',
      tempDirPrefix: 'headless-snapshot-goal-tools-',
      binScript,
      libBinScript: binScript,
      configPath: goalConfigPath,
      binArgs: [goalConfigPath, prompt],
      tsconfigPath,
      env: {
        ...REPLAY_CREDENTIAL_ENV,
        DSH_SNAPSHOT: 'replay',
        DSH_SNAPSHOT_FILE: join(goalScenarioDir, 'session.jsonl'),
        DSH_SNAPSHOT_OVERRIDE: join(goalScenarioDir, 'replay.override.json'),
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
      prepare: (cwd) => { runCwd = cwd },
      inspect: async (cwd) => {
        const logs = await persistedLogs(cwd)
        expect(logs).toHaveLength(1)
        const records = parseJsonl(logs[0]?.content ?? '')
        const calls = records.filter(record => record.type === 'tool/call')
          .map(record => (record.data as JsonObject | undefined)?.name)
        expect(calls).toEqual(['update_goal', 'create_goal', 'get_goal'])
        const probeResult = records.find((record) => {
          if (record.type !== 'tool/result') return false
          const data = record.data as JsonObject | undefined
          const message = data?.message as JsonObject | undefined
          const source = message?.source as JsonObject | undefined
          return source?.callId === 'call_goal_probe'
        })
        const probeData = probeResult?.data as JsonObject | undefined
        const probeMessage = probeData?.message as JsonObject | undefined
        expect(probeMessage?.isError).toBe(true)
        expect((probeData?.error as JsonObject | undefined)?.code).toBe('GOAL_NOT_FOUND')
        const goalChanges = records.filter(record => record.type === 'goal/change')
        expect(goalChanges).toHaveLength(1)
        const data = goalChanges[0]?.data as JsonObject | undefined
        const goal = data?.goal as JsonObject | undefined
        expect(data?.operation).toBe('create')
        expect(goal).toMatchObject({
          objective: 'Finish the headless goal-tool snapshot proof',
          phase: 'active',
          maxGoalRounds: 7,
        })
      },
    })

    expect(result.stderr).toBe('')
    const normalized = normalizeGoalStream(result.stdout, runCwd)
    if (refreshing) await writeFile(streamExpected, normalized)
    await expectHeadlessStream(normalized, streamExpected)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('notifies the parent when a continuable child settles without polling', async () => {
    const parentReplay = join(settlementScenarioDir, 'parent.replay.jsonl')
    const parentOverride = join(settlementScenarioDir, 'parent.override.json')
    const childReplay = join(settlementScenarioDir, 'child.replay.jsonl')
    const childExpected = join(settlementScenarioDir, 'child.expected.jsonl')
    const streamExpected = join(settlementScenarioDir, 'stream-json.expected.jsonl')
    const task = 'Start one continuable subagent and acknowledge its completion notice. Do not call list_agents or send_message.'
    let runCwd = ''
    const result = await runLoaderSmoke({
      label: 'continuable settlement headless stream-json snapshot',
      tempDirPrefix: 'headless-snapshot-subagent-settlement-',
      binScript,
      libBinScript: binScript,
      configPath: settlementConfigPath,
      binArgs: [settlementConfigPath, task],
      tsconfigPath,
      env: {
        ...REPLAY_CREDENTIAL_ENV,
        // The override fully supplies the parent script; the child fixture
        // remains separate so replay binds it to the fresh child Session.
        DSH_SNAPSHOT_FILE: parentReplay,
        DSH_SNAPSHOT_OVERRIDE: parentOverride,
        DSH_SNAPSHOT_CHILD_FILES: childReplay,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
      },
      prepare: (cwd) => { runCwd = cwd },
      inspect: async (cwd) => {
        const logs = await persistedLogs(cwd)
        expect(logs).toHaveLength(2)
        const parent = logs.find(log => typeof log.header.parentSession !== 'string')
        const child = logs.find(log => typeof log.header.parentSession === 'string')
        if (parent === undefined || child === undefined) throw new Error('missing persisted parent or child log')

        const parentRecords = parseJsonl(parent.content)
        const calls = parentRecords.filter(record => record.type === 'tool/call')
        expect(calls.map(record => (record.data as JsonObject | undefined)?.name)).toEqual(['subagent'])
        const callArguments = (calls[0]?.data as JsonObject | undefined)?.arguments
        if (typeof callArguments !== 'string') throw new Error('subagent call did not persist its arguments')
        expect(JSON.parse(callArguments)).not.toHaveProperty('run_in_background')

        const notices = parentRecords.flatMap((record) => {
          if (record.type !== 'agent/inbox/spliced') return []
          const inserted = (record.data as JsonObject | undefined)?.inserted
          if (!Array.isArray(inserted)) return []
          return (inserted as JsonObject[]).filter((message) => {
            const source = message.source as JsonObject | undefined
            return source?.kind === 'subagent-settled'
          })
        })
        expect(notices).toHaveLength(1)
        expect(notices[0]).toMatchObject({
          source: { kind: 'subagent-settled', form: 'notice', senderSessionId: child.header.id },
        })
        expect(JSON.stringify(notices[0])).toContain('finished and will do no further work unless you send it more.')
        expect(JSON.stringify(notices[0])).toContain('CHILD_RESULT')

        const context = contextFromLogs([parent.content, child.content])
        const normalizedChild = normalizeSessionSnapshot(child.content, context)
        if (refreshing) await writeFile(childExpected, normalizedChild)
        await expectSessionSnapshot(normalizedChild, context, childExpected)
        expect(normalizedChild).toContain('CHILD_RESULT')
        expect(normalizedChild).not.toContain('"name":"report"')
      },
    })

    expect(result.stderr).toBe('')
    const records = parseJsonl(result.stdout)
    expect(records.at(-1)).toMatchObject({
      type: 'result',
      output: 'PARENT_RECEIVED_SETTLEMENT_NOTICE',
    })
    const normalized = normalizeHeadlessStream(result.stdout, runCwd)
    if (refreshing) await writeFile(streamExpected, normalized)
    await expectHeadlessStream(normalized, streamExpected)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
