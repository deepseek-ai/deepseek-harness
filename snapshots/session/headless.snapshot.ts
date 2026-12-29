/** Recorded-session replay through the shipped headless `dsh` profile. */

import { startHttpMcpFixture } from '../../packages/mcp/mcp-client/tests/http-fixture.ts'
import { chmod, cp, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import { deriveEventMessage, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { foldSurface } from '@deepseek-ai/dsh-session-store'
import { releasedV0SessionFormatCodec } from '@deepseek-ai/dsh-session-format-v0-to-v1'
import type { SessionFormatEvent, SessionFormatMigrationContext } from '@deepseek-ai/dsh-session-format'
import { assertWorkspaceOutsideTemp, outsideTempWorkspaceParent } from '../../scripts/snapshot-workspace-parent.ts'
import {
  assertPersistedSessionVersion,
  assertSessionFixtureVersion,
  captureExpectedWorkspaceSnapshot,
  captureWorkspaceSnapshot,
  fixtureContext,
  formatSystemPromptSnapshot,
  formatToolSchemasSnapshot,
  latestPersistedSessionPaths,
  materializeProfilePatch,
  normalizeSessionSnapshots,
  normalizedHeaders,
  normalizedSystemPrompts,
  normalizedToolSchemas,
  parseSnapshotManifest,
  parseSessionFixtureName,
  parseToolSchemasSnapshot,
  redactSessionSnapshotIds,
  refreshFixtureReplacements,
  REPLAY_CREDENTIAL_ENV,
  restorePinnedToolSchemas,
  scrubSessionSnapshot,
  scrubSystemPrompts,
  scrubToolSchemas,
  sessionFixtureName,
  systemPromptPrecedesRequests,
  sessionFixtureNames,
  sessionHeaderVersion,
  writerSnapshotName,
  snapshotSpillRoot,
  stabilizeFixtureMessageIds,
  stabilizeRefreshLog,
  tokenizeSessionFixtureCwd,
  writesCurrentSessionFixtures,
  type HarvestedLog,
  type NormalizeContext,
  type SnapshotManifest,
  type WorkspaceSnapshotEntry,
} from '@deepseek-ai/dsh-session-snapshot'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, resolveExampleMode, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import { resolvePwshPath } from '@deepseek-ai/dsh-pwsh-local'
import { parseSessionLog, prepareSessionSnapshotFixtureForComparison } from '@deepseek-ai/dsh-llm-replay'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const snapshotsRoot = fileURLToPath(new URL('./', import.meta.url))
const dshBin = join(repoRoot, 'apps/cli/src/bin.ts')
const tsconfigPath = join(repoRoot, 'tsconfig.json')

type SnapshotMode = 'replay' | 'record' | 'refresh'

function snapshotMode(value: string | undefined): SnapshotMode {
  switch (value) {
    case undefined:
    case '':
    case 'replay': return 'replay'
    case 'record': return 'record'
    case 'refresh': return 'refresh'
    default: throw new Error(`unknown DSH_SNAPSHOT mode: ${value}`)
  }
}

const mode = snapshotMode(process.env.DSH_SNAPSHOT)
const RUNTIME_WORKSPACE_ENTRIES = ['.agents', '.dsh', '.snapshot-patches'] as const

interface JsonObject {
  [key: string]: unknown
}

interface HeadlessScenario {
  readonly name: string
  readonly dir: string
  readonly manifest: SnapshotManifest & {
    composition: string
    recording: 'live' | 'authored'
    header: NonNullable<SnapshotManifest['header']>
  }
}

interface SessionLog {
  readonly content: string
  readonly header: JsonObject
}

/** The recorded size of a scenario's JSON-quoted cwd text, in the unit that scenario's output counts. */
interface FixedCwdLength {
  readonly length: number
  /** `chars` for UTF-16 code units; `utf8` for UTF-8 bytes. */
  readonly unit: 'chars' | 'utf8'
}

/**
 * Scenarios whose recorded output counts the bytes of text that serializes the
 * cwd, with the JSON-quoted cwd length each was recorded at. Compaction prices
 * the runtime context in characters. The session-reference spill records the
 * UTF-8 byte size of a transcript that serializes the source's cwd verbatim;
 * its 360-byte preview budget holds the source's whole latest message beside a
 * cwd of at most 176 bytes, so 128 keeps that preview intact while covering
 * every CI temporary root.
 */
const FIXED_CWD_LENGTHS: ReadonlyMap<string, FixedCwdLength> = new Map([
  ['compaction-recovery', { length: 192, unit: 'chars' }],
  ['session-reference-spill', { length: 128, unit: 'utf8' }],
])

/**
 * Keep the JSON-quoted cwd text at one recorded size, independent of the platform's temporary-root length.
 * @param fixed - the recorded size of the JSON-quoted cwd and its unit.
 * @returns the temporary-directory parent and padded prefix for `runLoaderSmoke`.
 */
async function fixedCwdLengthWorkspaceOptions(fixed: FixedCwdLength): Promise<{ tempDirParent: string; tempDirPrefix: string }> {
  const tempDirParent = await realpath(tmpdir())
  const prefix = 'dsh-log-snap-'
  // mkdtemp appends six characters; JSON quoting is part of the runtime-context text.
  const quoted = JSON.stringify(join(tempDirParent, `${prefix}XXXXXX`))
  const unpaddedLength = fixed.unit === 'utf8' ? Buffer.byteLength(quoted, 'utf8') : quoted.length
  // The ASCII padding adds one byte per character under either unit.
  const paddingLength = fixed.length - unpaddedLength
  if (paddingLength < 0) throw new Error('snapshot temporary root exceeds its fixed cwd text length')
  return { tempDirParent, tempDirPrefix: prefix + '-'.repeat(paddingLength) }
}

function propertyName(node: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text
  return undefined
}

function bindsOsAssignedPort(argument: ts.Expression | undefined): boolean {
  if (argument === undefined) return false
  if (ts.isNumericLiteral(argument)) return Number(argument.text) === 0
  if (!ts.isObjectLiteralExpression(argument)) return false
  if (argument.properties.some(property => !ts.isSpreadAssignment(property) && propertyName(property.name) === 'path')
    && argument.properties.every(property => !ts.isSpreadAssignment(property) && propertyName(property.name) !== 'port')) return true
  let portIsZero: boolean | undefined
  for (const property of argument.properties) {
    if (ts.isSpreadAssignment(property)) {
      portIsZero = undefined
      continue
    }
    if (propertyName(property.name) !== 'port') continue
    portIsZero = ts.isPropertyAssignment(property)
      && ts.isNumericLiteral(property.initializer)
      && Number(property.initializer.text) === 0
  }
  return portIsZero === true
}

function listenerPortViolations(path: string, sourceText: string): string[] {
  const source = ts.createSourceFile(path, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const violations: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'listen'
      && !bindsOsAssignedPort(node.arguments[0])) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      const received = node.arguments[0]?.getText(source) ?? '<missing>'
      violations.push(
        `${path}:${line}: listener port ${received} must use listen(0, ...) or listen({ port: 0, ... })`,
      )
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return violations
}

function harvested(log: SessionLog): HarvestedLog {
  return {
    id: String(log.header.id),
    createdAt: Number(log.header.createdAt),
    ...(typeof log.header.parentSession === 'string' ? { parentSession: log.header.parentSession } : {}),
    content: log.content,
  }
}

function records(log: string): JsonObject[] {
  return log.split(/\r?\n/)
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as JsonObject)
}

/** Compare deterministic recorded tool output with raw writer fields; only message ids are volatile. */
function verifyToolResultWriterParity(fixture: string, actual: string): void {
  expect(sessionHeaderVersion(fixture, 'retained tool-result input')).toBe(3)
  expect(sessionHeaderVersion(actual, 'raw tool-result writer')).toBe(SESSION_FORMAT_VERSION)
  const withoutMessageId = (message: object): JsonObject => Object.fromEntries(
    Object.entries(message).filter(([key]) => key !== 'id'),
  )
  const expected = parseSessionLog(fixture).flatMap(event => event.type === 'tool/result'
    ? [withoutMessageId(event.data.message)] : [])
  const written = records(actual).flatMap(event => event.type === 'tool/result'
    ? [withoutMessageId((event.data as JsonObject).message as JsonObject)] : [])
  expect(expected.length, 'recorded stock tool results').toBeGreaterThan(0)
  expect(written, 'native tool-result messages match migration output').toEqual(expected)
}

function headerOf(log: string): JsonObject {
  return records(log)[0] ?? {}
}

function contextOf(logs: readonly string[]): NormalizeContext {
  const headers = logs.map(headerOf)
  const cwd = typeof headers[0]?.cwd === 'string' ? headers[0].cwd : '\0missing-cwd\0'
  return {
    sessionIds: headers.flatMap(header => typeof header.id === 'string' ? [header.id] : []),
    cwd,
    cwdAliases: [cwd.split(sep).join('/')],
  }
}

/**
 * Read every persisted Session of a run, primary first. The primary is the
 * root Session carrying `task`, the scenario's user task; a scenario that
 * seeds other root Sessions before its conversation (the session-list tools)
 * lists them after it as child roles in creation order. Without `task` the
 * earliest root Session is the primary.
 * @param cwd - the run's working directory.
 * @param task - the scenario task text that identifies the primary Session.
 * @returns the persisted logs in fixture-role order.
 */
async function persistedSessions(cwd: string, task?: string): Promise<SessionLog[]> {
  const root = join(cwd, '.dsh', 'sessions')
  const files = latestPersistedSessionPaths(await readdir(root, { recursive: true }))
  const logs = await Promise.all(files.map(async (file): Promise<SessionLog> => {
    const content = await readFile(join(root, file), 'utf8')
    expect(assertPersistedSessionVersion(basename(file), content), `${file}: current writer`).toBe(SESSION_FORMAT_VERSION)
    return { content, header: headerOf(content) }
  }))
  // Siblings bind to fixture roles by catalog publication order; concurrent
  // provider startup can publish an older Session after a newer one.
  const catalogOrders = new Map(logs.map(log => [log.header.id, new Map(
    records(log.content)
      .filter(event => event.type === 'subagent/catalog')
      .map((event, index) => [(event.data as JsonObject).childId, index]),
  )]))
  return logs.sort((left, right) => {
    const leftChild = typeof left.header.parentSession === 'string'
    const rightChild = typeof right.header.parentSession === 'string'
    if (leftChild !== rightChild) return leftChild ? 1 : -1
    if (left.header.parentSession === right.header.parentSession) {
      const catalogOrder = catalogOrders.get(left.header.parentSession)
      const childOrder = (catalogOrder?.get(left.header.id) ?? Infinity) - (catalogOrder?.get(right.header.id) ?? Infinity)
      if (childOrder) return childOrder
    }
    const leftPrimary = task !== undefined && taskFromSession(left.content) === task
    const rightPrimary = task !== undefined && taskFromSession(right.content) === task
    if (leftPrimary !== rightPrimary) return leftPrimary ? -1 : 1
    return Number(left.header.createdAt) - Number(right.header.createdAt)
  })
}

async function fixtureSessions(scenario: HeadlessScenario, selectedFiles?: readonly string[]): Promise<string[]> {
  const files = selectedFiles ?? sessionFixtureNames(await readdir(scenario.dir))
  return Promise.all(files.map(async (file) => {
    const content = await readFile(join(scenario.dir, file), 'utf8')
    assertSessionFixtureVersion(file, content)
    return content
  }))
}

/** First live recordings use manifest input and the composition's model until a Session exists. */
function recordingFixtureNames(names: readonly string[], recordingMode: SnapshotMode): string[] {
  const hasFixtures = names.some(name => parseSessionFixtureName(name) !== undefined)
  return recordingMode === 'record' && !hasFixtures ? [] : sessionFixtureNames(names)
}

async function primaryFixtureFile(dir: string): Promise<string> {
  const [primary] = sessionFixtureNames(await readdir(dir))
  if (primary === undefined) throw new Error(`${dir}: missing parent Session fixture`)
  const content = await readFile(join(dir, primary), 'utf8')
  assertSessionFixtureVersion(primary, content)
  return primary
}

async function writeSessionFixtures(
  scenario: HeadlessScenario,
  actualLogs: readonly SessionLog[],
  existing: readonly string[],
  ctx: NormalizeContext,
): Promise<string[]> {
  const names = actualLogs.map((log, index) => scenario.manifest.sessionFormat === undefined
    ? sessionFixtureName(index, sessionHeaderVersion(log.content, `harvested Session ${index}`))
    : writerSnapshotName(index))
  const prior = names.map((_, index) => existing[index] ?? '')
  const replacements = mode === 'refresh'
    ? refreshFixtureReplacements(actualLogs.map(harvested), prior)
    : []
  for (const replacement of [...replacements]) {
    if (replacement.from === ctx.cwd) replacements.push({ from: ctx.cwd.split(sep).join('/'), to: replacement.to })
  }
  const fresh = actualLogs.map((log, index) => {
    const stable = tokenizeSessionFixtureCwd(mode === 'refresh'
      ? stabilizeRefreshLog(log.content, prior[index] as string, replacements, ctx)
      : log.content)
    return scrubSessionSnapshot(prepareSessionSnapshotFixtureForComparison(stable))
  })
  const output = redactSessionSnapshotIds(stabilizeFixtureMessageIds(fresh, prior))
  await Promise.all(output.map((content, index) => writeFile(join(scenario.dir, names[index] as string), content)))
  return output
}

/**
 * Write prompt and tool-schema sidecars independently of Session-generation retention.
 * @param scenario - scenario and sidecar ownership metadata.
 * @param actualLogs - current run's primary-first Session logs.
 * @param ctx - volatile run values used by header normalization.
 */
async function writeHeaderSidecars(
  scenario: HeadlessScenario,
  actualLogs: readonly SessionLog[],
  ctx: NormalizeContext,
): Promise<void> {
  if (scenario.manifest.header.pin === true
    || [...headerPins.values()].some(pin => pin.manifest.header.systemPromptSource === scenario.name
      || pin.manifest.header.toolSchemasSource === scenario.name)) {
    const primary = actualLogs[0]
    if (primary === undefined) throw new Error(`${scenario.name}: write-back has no primary session`)
    const prompts = normalizedSystemPrompts(primary.content, ctx)
    const schemas = normalizedToolSchemas(primary.content, ctx)
    const promptOwner = scenario.manifest.header.systemPromptSource ?? scenario.name
    const schemaOwner = scenario.manifest.header.toolSchemasSource ?? scenario.name
    if (promptOwner === scenario.name) {
      await writeFile(
        join(scenario.dir, 'system-prompt.expected.md'),
        formatSystemPromptSnapshot(prompts[0] as string, prompts.slice(1)),
      )
    }
    if (schemaOwner === scenario.name) {
      await writeFile(
        join(scenario.dir, 'tool-schemas.expected.json'),
        formatToolSchemasSnapshot(schemas[0] as unknown[], schemas.slice(1)),
      )
    }
  }
  for (const index of scenario.manifest.header.childSystemPrompts ?? []) {
    const child = actualLogs[index]
    if (child === undefined) throw new Error(`${scenario.name}: write-back has no child ${index} prompt`)
    const prompts = normalizedSystemPrompts(child.content, ctx)
    await writeFile(
      join(scenario.dir, `system-prompt.${index}.expected.md`),
      formatSystemPromptSnapshot(prompts[0] as string, prompts.slice(1)),
    )
  }
  for (const index of scenario.manifest.header.childToolSchemas ?? []) {
    const child = actualLogs[index]
    if (child === undefined) throw new Error(`${scenario.name}: write-back has no child ${index} schemas`)
    const schemas = normalizedToolSchemas(child.content, ctx)
    await writeFile(
      join(scenario.dir, `tool-schemas.${index}.expected.json`),
      formatToolSchemasSnapshot(schemas[0] as unknown[], schemas.slice(1)),
    )
  }
}

function taskFromSession(log: string): string | undefined {
  const text = (value: unknown): string | undefined => {
    if (value === null || typeof value !== 'object') return undefined
    const message = value as JsonObject
    const source = message.source as JsonObject | undefined
    if (source?.kind !== 'user' || !Array.isArray(message.content)) return undefined
    const blocks = message.content as JsonObject[]
    return blocks.length === 1 && blocks[0]?.type === 'text' && typeof blocks[0].text === 'string'
      ? blocks[0].text
      : undefined
  }
  // Inbox text retains canonical mentions that pre-step renders as readable labels.
  for (const record of records(log)) {
    if (record.type !== 'agent/inbox/spliced') continue
    const data = record.data as JsonObject | undefined
    if (!Array.isArray(data?.inserted)) continue
    for (const message of data.inserted) {
      const task = text(message)
      if (task !== undefined) return task
    }
  }
  for (const record of records(log)) {
    if (record.type !== 'user/message') continue
    const task = text(record.data)
    if (task !== undefined) return task
  }
  return undefined
}

function finalTextFromSession(log: string): string {
  const messages = records(log).flatMap((record) => {
    if (record.type !== 'assistant/message') return []
    const data = record.data as JsonObject | undefined
    const message = data?.message as JsonObject | undefined
    return message === undefined ? [] : [message]
  })
  const content = messages.at(-1)?.content
  if (!Array.isArray(content)) return ''
  return (content as JsonObject[])
    .flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
    .join('')
}

function turnReasonFromSession(log: string): JsonObject | undefined {
  const endings = records(log).flatMap((record) => {
    if (record.type !== 'turn/end') return []
    const data = record.data as JsonObject | undefined
    return data?.reason !== null && typeof data?.reason === 'object'
      ? [data.reason as JsonObject]
      : []
  })
  return endings.at(-1)
}

function stderrFromSession(log: string): string {
  let output = ''
  let started = false
  let open = false
  let endsWithNewline = true
  const appendReasoning = (text: string): void => {
    if (text === '') return
    if (!open) {
      output += 'dsh: reasoning:\n'
      open = true
    }
    output += text
    endsWithNewline = text.endsWith('\n')
  }
  const close = (): void => {
    if (!open) return
    if (!endsWithNewline) output += '\n'
    open = false
    endsWithNewline = true
  }
  const consume = (type: unknown, data: JsonObject | undefined): void => {
    if (type === 'reasoning-chunks') {
      if (!Array.isArray(data?.texts) || data.texts.some(text => typeof text !== 'string')) {
        throw new Error('headless snapshot reasoning chunks have invalid text')
      }
      for (const text of data.texts as string[]) appendReasoning(text)
      return
    }
    if (type === 'text-chunks' || type === 'tool-call-chunks') {
      close()
      return
    }
    if (type !== 'assistant/chunk' && type !== 'chunk') return
    const chunk = data?.chunk as JsonObject | undefined
    switch (chunk?.type) {
      case 'reasoning-delta':
        if (typeof chunk.text !== 'string') throw new Error('headless snapshot reasoning delta has invalid text')
        appendReasoning(chunk.text)
        break
      case 'block-start':
        if (chunk.blockType !== 'reasoning') close()
        break
      case 'block-end': {
        const block = chunk.block as JsonObject | undefined
        if (block?.type !== 'reasoning') close()
        break
      }
      case 'usage':
        break
      case 'text-delta':
      case 'tool-call-delta':
      case 'finish':
        close()
        break
    }
  }
  for (const record of records(log)) {
    if (record.type === 'turn/start') {
      close()
      started = true
      continue
    }
    if (!started) continue
    const data = record.data as JsonObject | undefined
    if ((record.type === 'assistant/message' || record.type === 'assistant/attempt')
      && Array.isArray(data?.stream)) {
      for (const entry of data.stream) {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error('headless snapshot embedded stream has an invalid entry')
        }
        const streamRecord = entry as JsonObject
        consume(streamRecord.type, streamRecord)
      }
      close()
      continue
    }
    consume(record.type, data)
  }
  close()
  const reason = turnReasonFromSession(log)
  if (reason?.kind !== 'error') return output
  const error = reason.error as JsonObject | undefined
  if (typeof error?.code !== 'string' || typeof error.message !== 'string') {
    throw new Error('headless snapshot error reason has no code and message')
  }
  return `${output}dsh: ${error.code}: ${error.message}\n`
}

function modelFromSession(log: string): { provider: string; model: string } {
  for (const record of records(log)) {
    if (record.type !== 'request/header') continue
    const data = record.data as JsonObject | undefined
    const header = data?.header as JsonObject | undefined
    const config = header?.config as JsonObject | undefined
    if (typeof config?.provider === 'string' && typeof config.model === 'string') {
      return { provider: config.provider, model: config.model }
    }
  }
  throw new Error('headless snapshot session has no request model')
}

async function seedWorkspace(scenario: HeadlessScenario, cwd: string): Promise<void> {
  const source = join(scenario.dir, 'workspace')
  if (existsSync(source)) {
    for (const entry of await readdir(source)) {
      await cp(join(source, entry), join(cwd, entry), { recursive: true, verbatimSymlinks: true })
    }
  }
  const setup = scenario.manifest.workspace?.setup
  if (setup === undefined) return
  const prepare = workspaceSetups[setup]
  if (prepare === undefined) throw new Error(`${scenario.name}: unknown workspace setup ${setup}`)
  await prepare(cwd)
}

const WORKTREE_CHECKOUT_FILTER = "printf 'FILTERED CHECKOUT CONTENT\\n'"
const WORKTREE_CHECKOUT_ATTRIBUTES = 'tracked.txt filter=dsh-snapshot-checkout\n'
/** The `.git` file of a checkout in the default worktree pool. */
const WORKTREE_GIT_POINTER = /^\.agents\/worktrees\/[^/]+\/\.git$/

const workspaceSetups: Record<string, (cwd: string) => Promise<void>> = {
  async 'readonly-patch-directory'(cwd) {
    const directory = join(cwd, 'locked')
    await mkdir(directory)
    await chmod(directory, 0o555)
  },
  async 'cua-script-guidance'(cwd) {
    // Keep the real prompt's bridge URL under the fixture workspace on every host.
    const source = join(repoRoot, 'packages/computer-use/cua')
    const target = join(cwd, 'cua-runtime')
    const face = resolveExampleMode() === 'lib' ? 'lib' : 'src'
    const extension = face === 'lib' ? 'js' : 'ts'
    const guidanceDirectory = face === 'lib' ? 'lib/types' : 'src'
    await cp(join(source, face), join(target, face), { recursive: true })
    await copyFile(join(source, 'package.json'), join(target, 'package.json'))
    await symlink(join(source, 'node_modules'), join(target, 'node_modules'), 'dir')
    const macos = join(repoRoot, 'packages/computer-use/cua-macos', guidanceDirectory)
    for (const module of ['guidance', 'input-gap']) {
      const filename = `${module}.${extension}`
      await copyFile(join(macos, filename), join(target, filename))
    }
  },
  async 'dsh-doc-resources'(cwd) {
    await cp(join(repoRoot, 'packages/preset/agent-preset/skills/dsh-doc'), join(cwd, '.dsh/skills/dsh-doc'), { recursive: true })
  },
  async 'windows-acl-skill'(cwd) {
    const target = join(cwd, '.dsh', 'skills', 'diagnose-windows-sandbox-acl', 'SKILL.md')
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(repoRoot, 'packages/sandbox/sandbox-windows-acl/assets/diagnose-windows-sandbox-acl/SKILL.md'), target)
  },
  async 'office-skills'(cwd) {
    await cp(join(repoRoot, 'packages/skill/skill-office/assets'), join(cwd, 'office-skills'), { recursive: true })
  },
  async 'office-retired-ptc'(cwd) {
    await workspaceSetups['office-skills']!(cwd)
    // A copied macOS Node binary cannot find its adjacent libnode.dylib.
    const nodePath = process.execPath.replaceAll("'", "'\\''")
    await writeFile(join(cwd, 'office-node'), `#!/bin/sh\nexec '${nodePath}' "$@"\n`, { mode: 0o755 })
    // Keep the removed-tool error without process-specific stack locations.
    await writeFile(join(cwd, 'office-ptc-node'), '#!/bin/sh\nexec "$(dirname "$0")/office-node" --stack-trace-limit=0 "$@"\n', { mode: 0o755 })
  },
  async 'git-worktree'(cwd) {
    snapshotGit(cwd, ['init', '--initial-branch=main', '--object-format=sha1'])
    snapshotGit(cwd, ['config', 'core.autocrlf', 'false'])
    snapshotGit(cwd, ['add', 'tracked.txt'])
    snapshotGit(cwd, ['commit', '-m', 'Snapshot seed'])
    await writeFile(join(cwd, '.git', 'info', 'attributes'), WORKTREE_CHECKOUT_ATTRIBUTES)
    snapshotGit(cwd, ['config', 'filter.dsh-snapshot-checkout.smudge', WORKTREE_CHECKOUT_FILTER])
    await copyFile(join(cwd, '.git', 'config'), join(cwd, '.git', 'config.before-worktree'))
    await writeFile(join(cwd, '.git', 'info', 'exclude'), '/.dsh/\n/.snapshot-patches/\n')
    await writeFile(join(cwd, 'tracked.txt'), 'DIRTY SOURCE\n')
    await writeFile(join(cwd, 'local.txt'), 'UNTRACKED SOURCE\n')
  },
  async 'skill-root-isolation'(cwd) {
    const target = join(cwd, '.dsh', 'skills', 'editing-cordis-compositions', 'SKILL.md')
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(snapshotsRoot, 'skill-load/workspace/.dsh/skills/editing-cordis-compositions/SKILL.md'), target)
    // A symlink loop produces a real, non-absence read error without relying on chmod or root privileges.
    await symlink('broken-skills', join(cwd, 'broken-skills'))
  },
  async 'delimiter-path'(cwd) {
    const dir = join(cwd, 'scope</system-reminder>')
    await mkdir(dir, { recursive: true })
    await Promise.all([
      writeFile(join(dir, 'AGENTS.md'), 'Delimiter path snapshot instruction.\n'),
      writeFile(join(dir, 'task.txt'), 'delimiter path snapshot task\n'),
    ])
  },
  async 'fixed-search-mtimes'(cwd) {
    const tree = join(cwd, 'tree')
    const files = [
      join('archive', 'a.ts'),
      join('archive', 'b.ts'),
      join('archive', 'c.ts'),
      join('docs', 'guide.md'),
      join('src', 'index.ts'),
      join('test', 'spec.ts'),
      'top.txt',
      'notes.md',
    ]
    for (const [index, relative] of files.entries()) {
      const target = join(tree, relative)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, 'fixture\n')
      const mtime = new Date(2000, 0, 1, 0, 0, 0, index + 1)
      await utimes(target, mtime, mtime)
    }
  },
}

async function collectScenarios(): Promise<HeadlessScenario[]> {
  const scenarios: HeadlessScenario[] = []
  for (const entry of await readdir(snapshotsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(snapshotsRoot, entry.name)
    const manifestPath = join(dir, 'snapshot.yml')
    if (!existsSync(manifestPath)) continue
    const manifest = parseSnapshotManifest(await readFile(manifestPath, 'utf8'), manifestPath)
    if (manifest.profile !== 'headless' || manifest.composition === undefined) continue
    if (manifest.recording === undefined || manifest.header === undefined) {
      throw new Error(`${entry.name}: a headless corpus manifest needs recording and header metadata`)
    }
    scenarios.push({
      name: entry.name,
      dir,
      manifest: { ...manifest, composition: manifest.composition, recording: manifest.recording, header: manifest.header },
    })
  }
  return scenarios.sort((left, right) => left.name.localeCompare(right.name))
}

const scenarios = await collectScenarios()
const hasPwsh = spawnSync(
  resolvePwshPath(),
  ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$true'],
  { encoding: 'utf8' },
).status === 0
const scenarioByName = new Map(scenarios.map(scenario => [scenario.name, scenario]))
const compositionOwners = new Map<string, HeadlessScenario>()
const headerPins = new Map<string, HeadlessScenario>()
for (const scenario of scenarios) {
  const { composition, header } = scenario.manifest
  if (existsSync(join(scenario.dir, 'cordis.yml'))) {
    if (compositionOwners.has(composition)) throw new Error(`headless composition ${composition} has multiple patch owners`)
    compositionOwners.set(composition, scenario)
  }
  if (header.pin === true) {
    const key = `${composition}/${header.class}`
    if (headerPins.has(key)) throw new Error(`headless header class ${key} has multiple pins`)
    headerPins.set(key, scenario)
  }
}

function ownerOf(scenario: HeadlessScenario): HeadlessScenario {
  const owner = compositionOwners.get(scenario.manifest.composition)
  if (owner === undefined) throw new Error(`${scenario.name}: composition has no cordis.yml owner`)
  return owner
}

function pinOf(scenario: HeadlessScenario): HeadlessScenario {
  const { composition, header } = scenario.manifest
  const pin = headerPins.get(`${composition}/${header.class}`)
  if (pin === undefined) throw new Error(`${scenario.name}: composition/header class has no pin`)
  return pin
}

/** The stored `reference-source` fixture is the scenario's second Session role, so id redaction names it `{{session:2}}`. */
const SPILL_SOURCE_ID = '{{session:2}}'

function spillReferenceSource(events: readonly JsonObject[], label: string, sourceId: string): JsonObject {
  const messages = events.filter((event) => {
    const source = (event.data as JsonObject | undefined)?.source as JsonObject | undefined
    return event.type === 'user/message' && source?.kind === 'session-reference'
  })
  expect(messages, `${label}: reference message count`).toHaveLength(1)
  const source = (messages[0]!.data as JsonObject).source as JsonObject
  expect(source).toMatchObject({ kind: 'session-reference', form: 'recall', version: 1 })
  const references = source.references as JsonObject[]
  expect(references, `${label}: referenced Session count`).toHaveLength(1)
  expect(references[0]?.sessionId, `${label}: referenced Session id`).toBe(sourceId)
  return references[0]!
}

function sessionReferenceSpillExpected(
  actual: readonly JsonObject[], expectedLog: string, recordedVersion: number, sourceId: string,
): JsonObject[] {
  const expected = records(expectedLog)
  const actualReference = spillReferenceSource(actual, 'actual session-reference-spill', sourceId)
  const expectedReference = spillReferenceSource(expected, 'expected session-reference-spill', sourceId)
  // source-session.ts builds reference-source anew through Session data for each run.
  expect(actualReference.capturedFormatVersion, 'fresh reference-source generation').toBe(SESSION_FORMAT_VERSION)
  expect(expectedReference.capturedFormatVersion, 'recorded reference-source generation').toBe(recordedVersion)
  expectedReference.capturedFormatVersion = SESSION_FORMAT_VERSION
  return expected
}

/** Require successful verification and the complete canonical event before refresh can write a fixture. */
async function verifySessionQuerySpill(log: string, spillRoot: string, locatorRoot: string): Promise<void> {
  const events = parseSessionLog(log)
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  const readResult = results.find(result => result.toolCallId === 'call_session_query_spill')
  const verification = results.find(result => result.toolCallId === 'call_verify_session_query_spill')
  expect(readResult?.isError).toBe(false)
  expect(verification).toMatchObject({
    isError: false,
    content: [{ type: 'text', text: 'SPILL_CANONICAL_OK\n' }],
  })
  const preview = readResult?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  const locator = preview?.match(/Full formatted result stored at: (.+-session_event_read\.txt)\. Use read/)
  expect(locator).not.toBeNull()
  expect(locator?.[1]).toBeDefined()
  expect(locator![1]!.startsWith(locatorRoot + sep)).toBe(true)
  const full = await readFile(join(spillRoot, relative(locatorRoot, locator![1]!)), 'utf8')
  const json = full.match(/```json\n([\s\S]+)\n```/)
  expect(json).not.toBeNull()
  const header = events.find(event => event.type === 'request/header')
  expect(header).toBeDefined()
  expect(JSON.parse(json![1]!)).toEqual(header)
  expect(full).toContain('session_event_search')
}

/** Require cross-tree communication and target-only restoration with an offline creator. */
function verifyTeamTreeMessage(logs: readonly SessionLog[]): void {
  expect(logs).toHaveLength(3)
  const leaf = parseSessionLog(logs[2]!.content)
  const results = leaf.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(2)
  expect(results.every(result => result.isError === false)).toBe(true)
  const rootResults = parseSessionLog(logs[0]!.content).flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(rootResults.map(result => ({ id: result.toolCallId, error: result.isError, content: result.content })))
    .toEqual(expect.arrayContaining([expect.objectContaining({ id: 'root-resume-leaf', error: false })]))
  const branch = parseSessionLog(logs[1]!.content)
  expect(branch.filter(event => event.type === 'turn/start')).toHaveLength(1)
  expect(branch.some(event => event.type === 'session/end-seed')).toBe(false)
  expect(leaf.filter(event => event.type === 'turn/start')).toHaveLength(2)
  expect(leaf.some(event => event.type === 'assistant/message'
    && event.data.message.content.some(block => block.type === 'text' && block.text === 'LEAF_RESUMED'))).toBe(true)
  const deliveries = parseSessionLog(logs[0]!.content).flatMap(event => event.type === 'user/message'
    && event.data.source.kind === 'agent-message' ? [{
      sender: event.data.source.senderSessionId,
      text: event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(''),
    }] : [])
  expect(deliveries).toEqual([{
    sender: logs[2]!.header.id,
    text: expect.stringContaining('The nested reviewer can see and contact the Lead.'),
  }])
}

/** Task commits leave inbox waits pending until timeout without inserting input. */
function verifyTeamTaskInbox(logs: readonly SessionLog[]): void {
  expect(logs).toHaveLength(2)
  const root = parseSessionLog(logs[0]!.content)
  const child = parseSessionLog(logs[1]!.content)
  const tasks = root.flatMap(event => event.type === 'team/task' ? [event.data.task] : [])
  expect(tasks).toMatchObject([
    { id: 'task-1', revision: 1, status: 'pending' },
    { id: 'task-1', revision: 2, status: 'in_progress', ownerId: logs[1]!.header.id },
    { id: 'task-1', revision: 3, status: 'completed', ownerId: logs[1]!.header.id },
  ])
  const sources = [...root, ...child].flatMap(event => event.type === 'user/message'
    ? [event.data.source.kind]
    : event.type === 'agent/inbox/spliced' ? event.data.inserted.map(message => message.source.kind) : [])
  expect(sources).not.toContain('team-task-change')
  for (const id of ['wait-past-change', 'wait-current-change']) {
    const start = root.findIndex(event => event.type === 'tool/call' && event.data.callId === id)
    const end = root.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === id)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    expect(root.slice(start, end).some(event => event.type === 'user/message'
      || event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)).toBe(false)
  }
  const results = [...root, ...child].flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(7)
  expect(results.every(result => result.isError === false)).toBe(true)
  expect(results.find(result => result.toolCallId === 'wait-past-change')?.content)
    .toEqual([{ type: 'text', text: '{"timedOut":true}' }])
  expect(results.find(result => result.toolCallId === 'wait-current-change')?.content)
    .toEqual([{ type: 'text', text: '{"timedOut":true}' }])
}

/** Check native and programmatic tools plus two sequential child activations. */
function verifyAdvancedToolchain(logs: readonly SessionLog[]): void {
  expect(logs).toHaveLength(3)
  const events = parseSessionLog(logs[0]!.content)
  const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  expect(calls).toEqual(['cordis_inspect', 'run_code', 'subagent', 'subagent', 'cordis_inspect'])
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(5)
  expect(results.every(result => result.isError === false)).toBe(true)
  const dispatches = events.flatMap(event => event.type === 'tool/ptc-dispatch' ? [event.data] : [])
  expect(dispatches).toEqual([expect.objectContaining({ name: 'cordis_inspect', isError: false })])
  const textOf = (index: number) => results[index]!.content
    .flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  expect(JSON.parse(textOf(1))).toEqual(['Service', 'Event', 'Config', 'Runtime', 'Tool'])
  expect(textOf(2)).toBe('started subagent agent-1')
  expect(events.filter(event => event.type === 'subagent/catalog').map(event => event.data))
    .toContainEqual(expect.objectContaining({ childId: logs[1]!.header.id, name: 'agent-1' }))
  const completions = events.flatMap(event => event.type === 'user/message'
    && event.data.source.kind === 'subagent-settled' ? [{
      sender: event.data.source.senderSessionId,
      text: event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'),
    }] : [])
  expect(completions).toEqual([
    { sender: logs[1]!.header.id, text: expect.stringContaining('DIRECT_CHILD_OK') },
    { sender: logs[2]!.header.id, text: expect.stringContaining('SECOND_CHILD_OK') },
  ])
  expect(textOf(3)).toBe('started subagent agent-2')
  expect(finalTextFromSession(logs[1]!.content)).toBe('DIRECT_CHILD_OK')
  expect(finalTextFromSession(logs[2]!.content)).toBe('SECOND_CHILD_OK')
  const headers = events.flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
  expect(headers).toHaveLength(3)
  expect(headers[1]!.tools?.map(tool => tool.name)).toEqual(['run_code'])
  for (const header of [headers[0]!, headers[2]!]) {
    const names = header.tools?.map(tool => tool.name) ?? []
    expect(names).toEqual(expect.arrayContaining(['cordis_inspect', 'subagent']))
    expect(names).not.toContain('workflow')
    expect(names).not.toContain('run_code')
  }
}

/** Require real resource results and the expected server instructions before recording or replay succeeds. */
function verifyMcpResources(log: string, ptc: boolean, instructions: string): void {
  const events = parseSessionLog(log)
  const nativeResults = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  const dispatches = events.flatMap(event => event.type === 'tool/ptc-dispatch' ? [event.data] : [])
  const results = ptc ? dispatches : nativeResults
  expect(results.length).toBeGreaterThanOrEqual(5)
  expect(results.every(result => !result.isError)).toBe(true)
  const calls = ptc ? dispatches.map(dispatch => dispatch.name)
    : events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  expect(calls).toEqual(expect.arrayContaining(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']))
  const text = results.flatMap(result => result.content
    .flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n')
  expect(text).toContain('memo://text')
  expect(text).toContain('memo://greeting/{name}')
  expect(text).toContain('MCP resource text with {{braces}} intact.')
  expect(text).toContain('binary resource')
  expect(text).toContain('Hello, reader.')
  if (ptc) {
    const output = nativeResults.flatMap(result => result.content
      .flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n')
    expect(output).toMatch(/"binaryAvailable"\s*:\s*true/)
  }
  expect(log).not.toContain('bWNwLXJlc291cmNlLWJpbmFyeQ==')
  expect(normalizedSystemPrompts(log, contextOf([log])).join('\n'))
    .toContain(instructions)
  expect(normalizedSystemPrompts(log, contextOf([log])).join('\n'))
    .toContain('server argument: ["catalog"]')
}

function verifyMcpError(log: string, secret: string, oauth: boolean): void {
  const events = parseSessionLog(log)
  const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  expect(calls).toEqual(['mcp__protected__ping'])
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({ isError: true })
  const diagnostic = results[0]!.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  expect(diagnostic).toBe(oauth
    ? 'Error: MCP OAuth requires authorization: scope'
    : 'Error: MCP fixture rejected Bearer [redacted]')
  expect(log).not.toContain(secret)
  const resultIndex = events.findIndex(event => event.type === 'tool/result')
  const nextRequest = events.findIndex((event, index) => index > resultIndex && event.type === 'assistant/message')
  expect(nextRequest).toBeGreaterThan(resultIndex)
  const prefix = events.slice(0, nextRequest)
  const surface = foldSurface(prefix)
  const messages = surface.nodes.map(seq => deriveEventMessage(prefix[seq]!, surface.projectedMessages))
  expect(messages).toContainEqual(results[0])
  expect(JSON.stringify(messages)).not.toContain(secret)
  if (oauth) {
    const headers = prefix.flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
    expect(headers[0]?.tools?.some(tool => tool.name === 'mcp__protected__ping')).toBe(true)
    expect(headers.at(-1)?.tools?.some(tool => tool.name === 'mcp__protected__ping')).toBe(false)
    const system = messages.filter(message => message?.role === 'system')
    expect(system).toHaveLength(2)
    expect(JSON.stringify(system[0])).toContain('MCP_AUTHORIZED_INSTRUCTION')
    // Losing authorization keeps the server's section registered with empty text, admitted under its notice.
    const update = system[1]!
    const section = update.source.sections?.find(candidate => candidate.name === 'mcp:protected')
    expect(section).toMatchObject({ state: 'active', noticeIndex: [expect.any(Number)] })
    expect(update.content.map(block => block.type === 'text' ? block.text : undefined))
      .toEqual(['The earlier instructions supplied by MCP server "protected" no longer apply.', ''])
  }
}

function verifyNoMcpServers(log: string, ptc: boolean): void {
  const events = parseSessionLog(log)
  const headers = events.flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
  const prompts = events.flatMap(event => event.type === 'system/message'
    ? [event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('')] : [])
  expect(headers.length).toBeGreaterThan(0)
  expect(prompts.length).toBeGreaterThan(0)
  for (const header of headers) {
    const names = header.tools?.map(tool => tool.name) ?? []
    expect(names.filter(name => name.includes('mcp'))).toEqual([])
    if (ptc) expect(names).toEqual(['run_code'])
    else expect(names).toContain('bash')
  }
  for (const prompt of prompts) {
    expect(prompt).not.toMatch(/\bMCP\b|mcp__/)
    expect(prompt).not.toMatch(/list_mcp_resources|list_mcp_resource_templates|read_mcp_resource/)
    if (ptc) expect(prompt).toContain('tools.bash: (args:')
  }
}

/** Require an admitted failed job and zero process allocations before updating its recorded oracle. */
async function verifyBackgroundConfinementFailure(log: string, cwd: string): Promise<void> {
  const events = parseSessionLog(log)
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  const started = results.find(result => result.toolCallId === 'async-confinement-start')
  const inspected = results.find(result => result.toolCallId === 'async-confinement-result')
  const registered = events.find(event => event.type === 'job/registered')
  if (registered?.type !== 'job/registered') throw new Error('missing registered job')
  expect(registered.data.jobId).toMatch(/^bash-[0-9a-f]{16}$/)
  expect(started).toMatchObject({
    isError: false, content: [{ type: 'text', text: `started background job ${registered.data.jobId}` }],
  })
  expect(inspected?.isError).toBe(false)
  const text = inspected?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  expect(text).toContain('[status: failed,')
  expect(text).toContain('fixture asynchronous confinement refused')
  expect(JSON.parse(await readFile(join(cwd, 'confinement-audit.json'), 'utf8'))).toEqual({ confineCalls: 1, spawnCalls: 0 })
}

/** Run fixture Git with deterministic commit identity and no user hooks or configuration. */
function snapshotGit(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 'DSH Snapshot', GIT_COMMITTER_NAME: 'DSH Snapshot',
      GIT_AUTHOR_EMAIL: 'snapshot@example.invalid', GIT_COMMITTER_EMAIL: 'snapshot@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
  })
  if (result.status !== 0) throw new Error(`snapshot Git failed: ${result.stderr}`)
  return result.stdout.trim()
}

/** Verify Git-owned state independently of the Session, and the directory changes and notices of entering, leaving, and losing a worktree. */
async function verifyWorktree(log: string, cwd: string): Promise<void> {
  const checkout = join(cwd, '.agents', 'worktrees', 'isolated')
  expect(await readFile(join(cwd, '.git', 'config'))).toEqual(await readFile(join(cwd, '.git', 'config.before-worktree')))
  expect(await readFile(join(cwd, '.git', 'info', 'attributes'), 'utf8')).toBe(WORKTREE_CHECKOUT_ATTRIBUTES)
  expect(snapshotGit(cwd, ['config', 'filter.dsh-snapshot-checkout.smudge'])).toBe(WORKTREE_CHECKOUT_FILTER)
  expect(await readFile(join(checkout, 'tracked.txt'), 'utf8')).toBe('COMMITTED CONTENT\n')
  expect(await readFile(join(checkout, 'result.txt'), 'utf8')).toBe('WORKTREE RESULT\n')
  expect(existsSync(join(checkout, 'local.txt'))).toBe(false)
  expect(await readFile(join(cwd, '.agents', 'worktrees', '.gitignore'), 'utf8')).toBe('*\n')
  expect(snapshotGit(cwd, ['branch', '--show-current'])).toBe('main')
  expect(snapshotGit(checkout, ['branch', '--show-current'])).toBe('isolated')
  expect(snapshotGit(checkout, ['rev-parse', 'HEAD'])).toBe(snapshotGit(cwd, ['rev-parse', 'HEAD']))
  expect(snapshotGit(cwd, ['worktree', 'list', '--porcelain'])).toContain(`worktree ${checkout}`)
  expect(snapshotGit(cwd, ['check-ignore', '.agents/worktrees/isolated/result.txt'])).toBe('.agents/worktrees/isolated/result.txt')
  // The second worktree is removed while the Session works in it; its branch stays and the Session recovers to the source checkout.
  const removed = join(cwd, '.agents', 'worktrees', 'doomed')
  expect(existsSync(removed)).toBe(false)
  expect(snapshotGit(cwd, ['worktree', 'list', '--porcelain'])).not.toContain(`worktree ${removed}`)
  expect(snapshotGit(cwd, ['rev-parse', '--verify', 'refs/heads/doomed'])).toBe(snapshotGit(cwd, ['rev-parse', 'HEAD']))
  const events = records(log)
  expect(events.filter(event => event.type === 'workspace-root/change').map(event => event.data))
    .toEqual([checkout, cwd, checkout, cwd, removed, cwd].map(directory => ({ cwd: directory })))
  expect(events.filter(event => event.type === 'system/message')).toHaveLength(1)
  const notices = events.filter(event => event.type === 'user/message').map(event => event.data as JsonObject)
    .filter(message => (message.source as JsonObject).kind === 'working-directory')
    .map(message => (message.content as JsonObject[]).map(block => block.text).join(''))
  expect(notices).toEqual([
    `The working directory changed from ${JSON.stringify(cwd)} to ${JSON.stringify(checkout)}.`,
    `The working directory changed from ${JSON.stringify(checkout)} to ${JSON.stringify(cwd)}.`,
    // enter_worktree returns the Session to the first worktree, and exit_worktree leaves it again.
    `The working directory changed from ${JSON.stringify(cwd)} to ${JSON.stringify(checkout)}.`,
    `The working directory changed from ${JSON.stringify(checkout)} to ${JSON.stringify(cwd)}.`,
    `The working directory changed from ${JSON.stringify(cwd)} to ${JSON.stringify(removed)}.`,
    `The working directory ${JSON.stringify(removed)} is unavailable. The working directory is now ${JSON.stringify(cwd)}.`,
  ])
}

/** Verify in Git that the Session's commit landed on the worktree's branch and left the source checkout's branch where it was. */
function verifyWorktreeCommit(cwd: string): void {
  const checkout = join(cwd, '.agents', 'worktrees', 'committing')
  expect(snapshotGit(checkout, ['log', '-1', '--format=%s'])).toBe('Add note')
  expect(snapshotGit(cwd, ['show', '--format=', '--name-only', 'refs/heads/committing'])).toBe('note.txt')
  expect(snapshotGit(cwd, ['rev-parse', 'refs/heads/committing~1'])).toBe(snapshotGit(cwd, ['rev-parse', 'refs/heads/main']))
  expect(snapshotGit(checkout, ['status', '--porcelain=v1'])).toBe('')
}

/** Exercise provider-cwd adoption through the shipped launcher without normalizing away the observation. */
async function verifyProviderCwdResume(
  scenario: HeadlessScenario,
  cwd: string,
  initial: readonly SessionLog[],
  patches: readonly string[],
  model: { provider: string; model: string },
  fixture: string,
  task: string,
): Promise<void> {
  const providerCwd = scenario.manifest.environment?.DSH_SNAPSHOT_PROVIDER_CWD
  const primary = initial[0]
  expect(providerCwd).toBeDefined()
  expect(primary?.header.cwd).toBe(providerCwd)
  expect(primary?.header.cwd).not.toBe(cwd)
  const otherHostCwd = await mkdtemp(join(tmpdir(), 'dsh-provider-resume-'))
  const env = {
    ...REPLAY_CREDENTIAL_ENV,
    DSH_HOME: join(cwd, '.dsh'),
    DSH_SNAPSHOT: 'replay',
    DSH_SNAPSHOT_FILE: fixture,
    DSH_SNAPSHOT_PROVIDER: model.provider,
    DSH_SNAPSHOT_MODEL: model.model,
    DSH_PERMISSION_MODE: 'read-only',
    DSH_TELEMETRY_DISABLED: '1',
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
  }
  const launch = {
    cwd: otherHostCwd,
    binScript: dshBin,
    configPath: patches[0] as string,
    tsconfigPath,
    binArgs: [
      '--profile', 'headless',
      ...patches.flatMap(file => ['--patch', isAbsolute(file) ? file : join(cwd, file)]),
      '--session-id', String(primary?.header.id), task,
    ],
  }
  try {
    const refused = await runLoaderSmoke({
      ...launch, label: 'provider-cwd mismatched resume', expectedExitCode: 1,
      env: { ...env, DSH_SNAPSHOT_PROVIDER_CWD: `${providerCwd}/other` },
    })
    expect(refused.stdout).toBe('')
    expect(refused.stderr).toContain(`was recorded in "${providerCwd}", not "${providerCwd}/other"`)
    expect(await persistedSessions(cwd)).toEqual(initial)
    const resumed = await runLoaderSmoke({
      ...launch, label: 'provider-cwd matching resume',
      binArgs: [...launch.binArgs.slice(0, -1), '--json', task],
      env: { ...env, DSH_SNAPSHOT_PROVIDER_CWD: providerCwd },
    })
    const output = records(resumed.stdout)
    expect(output[0]).toEqual({ type: 'session', sessionId: primary?.header.id, cwd: providerCwd })
    expect(output.at(-1)).toEqual({
      type: 'final', sessionId: primary?.header.id,
      reason: { kind: 'completed' }, text: finalTextFromSession(primary!.content),
    })
    const continued = await persistedSessions(cwd)
    expect(continued).toHaveLength(1)
    expect(continued[0]?.header).toEqual(primary?.header)
    expect(continued[0]?.content.startsWith(primary!.content)).toBe(true)
    expect(records(continued[0]!.content).filter(event => event.type === 'turn/start')).toHaveLength(2)
  } finally {
    await rm(otherHostCwd, { recursive: true, force: true })
  }
}

async function verifyHeaders(
  scenario: HeadlessScenario, actualLogs: readonly SessionLog[], ctx: NormalizeContext, expectedLogs: readonly string[],
): Promise<void> {
  const pin = pinOf(scenario)
  const expectedContext = contextOf(expectedLogs)
  const fixture = await readFile(join(pin.dir, await primaryFixtureFile(pin.dir)), 'utf8')
  const pinned = normalizedHeaders(fixture, fixtureContext(fixture))
  const changes = pin.manifest.header.changes ?? 0
  expect(pinned, `${scenario.name}: pin header count`).toHaveLength(1 + changes)

  const promptOwner = scenarioByName.get(pin.manifest.header.systemPromptSource ?? pin.name)
  const schemaOwner = scenarioByName.get(pin.manifest.header.toolSchemasSource ?? pin.name)
  if (promptOwner === undefined || schemaOwner === undefined) {
    throw new Error(`${scenario.name}: header sidecar source is not a headless scenario`)
  }
  const prompt = await readFile(join(promptOwner.dir, 'system-prompt.expected.md'), 'utf8')
  const schemas = parseToolSchemasSnapshot(await readFile(join(schemaOwner.dir, 'tool-schemas.expected.json'), 'utf8'))
  const schemaSets = [schemas.initial, ...schemas.changes]
  expect(schemaSets, `${scenario.name}: pin tool-schema count`).toHaveLength(pinned.length)
  const reconstructed = pinned.map((header, index) => restorePinnedToolSchemas(
    header,
    schemaSets[index] as unknown[],
  ))

  const childPrompts = new Map<number, string>()
  const childSchemas = new Map<number, unknown[][]>()
  for (const index of scenario.manifest.header.childSystemPrompts ?? []) {
    childPrompts.set(index, await readFile(join(scenario.dir, `system-prompt.${index}.expected.md`), 'utf8'))
  }
  for (const index of scenario.manifest.header.childToolSchemas ?? []) {
    const child = parseToolSchemasSnapshot(await readFile(join(scenario.dir, `tool-schemas.${index}.expected.json`), 'utf8'))
    childSchemas.set(index, [child.initial, ...child.changes])
  }

  for (const [logIndex, log] of actualLogs.entries()) {
    const headers = normalizedHeaders(log.content, ctx)
    const childHeaders = logIndex === 0 ? [] : normalizedHeaders(expectedLogs[logIndex]!, expectedContext)
    const prompts = normalizedSystemPrompts(log.content, ctx)
    const promptChanges = scenario.manifest.header.promptChanges ?? pin.manifest.header.promptChanges ?? 0
    if (headers.length > 0) {
      expect(systemPromptPrecedesRequests(log.content), `${scenario.name}: a system/message precedes the first request/header`).toBe(true)
      expect(prompts.length, `${scenario.name}: system/message count`)
        .toBe(logIndex === 0 ? 1 + (promptChanges)
          : normalizedSystemPrompts(expectedLogs[logIndex]!, expectedContext).length)
    }
    for (const [index, header] of headers.entries()) {
      const selectedSchemas = childSchemas.get(logIndex)?.[index]
      const base = reconstructed[index] ?? reconstructed[0]
      // Child model choices are pinned by their complete Session; shared pins own prompt and tool declarations.
      const configured = logIndex === 0 ? base : { ...base as JsonObject, config: (childHeaders[index] as JsonObject).config }
      const expected = selectedSchemas === undefined ? configured : { ...configured as JsonObject, tools: selectedSchemas }
      expect(header, `${scenario.name}: request header ${index + 1}`).toEqual(expected)
    }
    if (prompts.length > 0) {
      expect(
        formatSystemPromptSnapshot(prompts[0] as string, prompts.slice(1)),
        `${scenario.name}: system prompts`,
      ).toBe(childPrompts.get(logIndex) ?? leadingPromptSections(prompt, logIndex === 0 ? promptChanges : 0))
    }
  }
}

/**
 * Keep the pinned prompt sidecar through change `changes`; a scenario that declares fewer prompt changes than its pin
 * compares against that leading part.
 * @param prompt - complete pinned prompt sidecar.
 * @param changes - prompt changes the scenario declares.
 * @returns the sidecar text before change `changes + 1`.
 */
function leadingPromptSections(prompt: string, changes: number): string {
  const end = prompt.indexOf(`\n<!-- system/message change ${changes + 1} -->`)
  return end < 0 ? prompt : prompt.slice(0, end)
}

describe('headless recorded-session snapshots', () => {
  it('bootstraps only live recordings with no Session files', () => {
    expect(recordingFixtureNames(['snapshot.yml'], 'record')).toEqual([])
    expect(() => recordingFixtureNames(['snapshot.yml'], 'replay')).toThrow('missing parent')
    expect(() => recordingFixtureNames(['snapshot.yml'], 'refresh')).toThrow('missing parent')
    expect(() => recordingFixtureNames(['session.1.v3.jsonl'], 'record')).toThrow('missing parent')
    expect(() => recordingFixtureNames(['session.bad.jsonl'], 'record')).toThrow('invalid session')
    expect(recordingFixtureNames(['session.v3.jsonl', 'session.v4.jsonl'], 'record'))
      .toEqual(['session.v4.jsonl'])
  })

  it('gives every composition and header class exactly one current-writer pin', () => {
    for (const scenario of scenarios) {
      expect(ownerOf(scenario), `${scenario.name}: composition owner`).toBeDefined()
      expect(pinOf(scenario).manifest.sessionFormat, `${scenario.name}: current-writer header pin`).toBeUndefined()
    }
  })

  it('recognizes the supported OS-assigned listener forms', () => {
    expect(listenerPortViolations('accepted.mjs', [
      "server.listen(0, '127.0.0.1')",
      "server.listen({ port: 0, host: '127.0.0.1' })",
      'server.listen({ ...options, port: 0 })',
      'server.listen({ path: socketPath })',
    ].join('\n'))).toEqual([])
    expect(listenerPortViolations('fixed.mjs', 'server.listen(43118)')).toEqual([
      'fixed.mjs:1: listener port 43118 must use listen(0, ...) or listen({ port: 0, ... })',
    ])
    expect(listenerPortViolations('dynamic.mjs', 'server.listen({ port, ...options })')).toEqual([
      'dynamic.mjs:1: listener port { port, ...options } must use listen(0, ...) or listen({ port: 0, ... })',
    ])
    expect(listenerPortViolations('mixed.mjs', 'server.listen({ path, port: 43118 })')).toEqual([
      'mixed.mjs:1: listener port { path, port: 43118 } must use listen(0, ...) or listen({ port: 0, ... })',
    ])
  })

  it('binds scenario HTTP fixtures only to OS-assigned ports', async () => {
    const fixtureNames = (await readdir(snapshotsRoot, { recursive: true })).filter(name => name.endsWith('.mjs'))
    const violations = (await Promise.all(fixtureNames.map(async (fixtureName) => listenerPortViolations(
      fixtureName,
      await readFile(join(snapshotsRoot, fixtureName), 'utf8'),
    )))).flat()
    expect(violations).toEqual([])
  })

  it('stores session-owned inputs with typed redaction and no ACP transcript', async () => {
    for (const scenario of scenarios) {
      const fixtures = await fixtureSessions(scenario)
      expect(redactSessionSnapshotIds(fixtures), `${scenario.name}: identity redaction fixed point`).toEqual(fixtures)
      for (const fixture of fixtures) {
        expect(scrubSystemPrompts(fixture), `${scenario.name}: system prompt stays in a sidecar`).toBe(fixture)
        expect(scrubToolSchemas(fixture), `${scenario.name}: tool schemas stay in a sidecar`).toBe(fixture)
      }
      expect(existsSync(join(scenario.dir, 'input.json')), `${scenario.name}: task comes from session JSONL`).toBe(false)
      expect(existsSync(join(scenario.dir, 'stdout.expected.jsonl')), `${scenario.name}: no ACP transcript`).toBe(false)
    }
  })

  it('keeps packed chunk rows logically equal to their unpacked recording', async () => {
    const packedDir = join(snapshotsRoot, 'packed-chunks')
    const packed = await readFile(join(packedDir, await primaryFixtureFile(packedDir)), 'utf8')
    const [header, ...rows] = records(packed)
    const packedTypes = new Set(['text-chunks', 'reasoning-chunks', 'tool-call-chunks'])
    expect([...new Set(rows.filter(row => packedTypes.has(String(row.type))).map(row => row.type))].sort())
      .toStrictEqual(['reasoning-chunks', 'text-chunks', 'tool-call-chunks'])
    const decoder = releasedV0SessionFormatCodec.createDecoder({ ...header, cwd: '/snapshot' }, 'strict')
    const expanded: SessionFormatEvent[] = []
    const output: SessionFormatMigrationContext = {
      emitEvent: event => { expanded.push(event) },
      emitRun: run => { expanded.push(...run.expand()) },
    }
    let seq = 0
    for (const row of rows) {
      if (packedTypes.has(String(row.type))) {
        const data = row.data as JsonObject
        const values = (row.type === 'tool-call-chunks' ? data.args : data.texts) as unknown[]
        decoder.decodeRow({ ...row, seq0: seq, time0: 0 }, output)
        seq += values.length
      } else {
        decoder.decodeRow({ ...row, seq: seq++, time: 0 }, output)
      }
    }
    decoder.finish(output)
    const unpacked = [header, ...expanded.map(({ seq: _seq, time: _time, ...event }) => event)]
      .map(row => JSON.stringify(row)).join('\n') + '\n'
    const context = contextOf([packed])
    expect(normalizeSessionSnapshots([packed], context)).toEqual(normalizeSessionSnapshots([unpacked], context))
  })

  it('replays original inbox mentions before normalized user messages', () => {
    const message = (text: string) => ({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const original = 'Use @[Research](dsh-session:InJlZmVyZW5jZS1zb3VyY2Ui)'
    const log = [
      { type: 'agent/inbox/spliced', data: { inserted: [message(original)] } },
      { type: 'user/message', data: message('Use @Research') },
    ].map(record => JSON.stringify(record)).join('\n')
    expect(taskFromSession(log)).toBe(original)
    expect(taskFromSession(JSON.stringify({ type: 'user/message', data: message('legacy task') }))).toBe('legacy task')
  })

  it('reconstructs reasoning stderr across packed output boundaries', () => {
    const log = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'reasoning-chunks', data: { texts: ['first', ''] } },
      { type: 'text-chunks', data: { texts: ['text'] } },
      { type: 'reasoning-chunks', data: { texts: ['second'] } },
      { type: 'tool-call-chunks', data: { args: ['{}'] } },
      { type: 'reasoning-chunks', data: { texts: ['third\n'] } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ].map(record => JSON.stringify(record)).join('\n')

    expect(stderrFromSession(log)).toBe([
      'dsh: reasoning:',
      'first',
      'dsh: reasoning:',
      'second',
      'dsh: reasoning:',
      'third',
      '',
    ].join('\n'))
  })

  it.each(['assistant/message', 'assistant/attempt'] as const)(
    'reconstructs reasoning stderr from embedded current %s streams',
    (eventType) => {
      const log = [
        { type: 'turn/start', data: { turn: 1 } },
        {
          type: eventType,
          data: {
            stream: [
              { type: 'chunk', chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } },
              { type: 'reasoning-chunks', texts: ['first', ' thought'] },
              { type: 'chunk', chunk: { type: 'block-start', index: 1, blockType: 'text' } },
            ],
          },
        },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      ].map(record => JSON.stringify(record)).join('\n')

      expect(stderrFromSession(log)).toBe('dsh: reasoning:\nfirst thought\n')
    },
  )

  it('closes reasoning between embedded Assistant settlements', () => {
    const log = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'assistant/attempt',
        data: { stream: [{ type: 'reasoning-chunks', texts: ['first', ' thought'] }] },
      },
      {
        type: 'assistant/message',
        data: {
          stream: [
            { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'second' } },
            { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } },
          ],
        },
      },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ].map(record => JSON.stringify(record)).join('\n')

    expect(stderrFromSession(log)).toBe('dsh: reasoning:\nfirst thought\ndsh: reasoning:\nsecond\n')
  })

  it.each([10, 20])('assigns sibling roles by catalog order when the first child timestamp is %i', async (firstCreatedAt) => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-headless-catalog-order-'))
    try {
      const logs = [
        [
          { type: 'session', version: SESSION_FORMAT_VERSION, id: 'parent', createdAt: 1 },
          { type: 'subagent/catalog', data: { childId: 'child-z' } },
          { type: 'subagent/catalog', data: { childId: 'child-a' } },
        ],
        [{ type: 'session', version: SESSION_FORMAT_VERSION, id: 'child-z', createdAt: firstCreatedAt, parentSession: 'parent' }],
        [{ type: 'session', version: SESSION_FORMAT_VERSION, id: 'child-a', createdAt: 10, parentSession: 'parent' }],
      ].map(rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n')
      for (const content of logs) {
        const directory = join(cwd, '.dsh', 'sessions', String(headerOf(content).id))
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, `session.v${SESSION_FORMAT_VERSION}.jsonl`), content)
      }
      const actual = await persistedSessions(cwd)
      expect(actual.map(log => log.header.id)).toEqual(['parent', 'child-z', 'child-a'])
      expect(actual.map(log => log.content)).toEqual(logs)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('writes header sidecars without replacing a retained Session generation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-headless-sidecars-'))
    try {
      const scenario: HeadlessScenario = {
        name: 'retained-pin',
        dir: directory,
        manifest: {
          version: 1,
          scenario: 'retained-pin',
          profile: 'headless',
          composition: 'default',
          recording: 'live',
          header: { class: 'default', pin: true },
          sessionFormat: { version: 1, coverage: ['adjacent-migration'] },
        },
      }
      const header = {
        type: 'session', version: SESSION_FORMAT_VERSION, id: 'sidecar-session', createdAt: 1,
        cwd: '/tmp/sidecar-session', isSeeded: false, delegationDepth: 0,
      }
      const content = [
        header,
        { type: 'turn/start', seq: 0, time: 2, data: { turn: 1 } },
        { type: 'step/start', seq: 1, time: 2, data: { turn: 1, step: 1 } },
        { type: 'system/message', seq: 2, time: 3, data: {
          turn: 1, step: 1,
          message: { role: 'system', content: [{ type: 'text', text: 'fresh system prompt' }],
            source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt' }, id: 'fresh-msg' },
        }, surfaceOp: 'append' },
        {
          type: 'request/header',
          seq: 3,
          time: 4,
          data: {
            header: {
              config: { provider: 'test', model: 'test' },
              tools: [{ name: 'fresh_tool', description: 'fresh schema', parameters: {} }],
            },
            reason: 'initial',
          },
        },
      ].map(record => JSON.stringify(record)).join('\n')
      const retained = '{"type":"session","version":1}\n'
      await writeFile(join(directory, 'session.v1.jsonl'), retained)

      await writeHeaderSidecars(
        scenario,
        [{ content, header }],
        { sessionIds: ['sidecar-session'], cwd: '/tmp/sidecar-session' },
      )

      expect(await readFile(join(directory, 'system-prompt.expected.md'), 'utf8'))
        .toBe('fresh system prompt\n')
      expect(await readFile(join(directory, 'tool-schemas.expected.json'), 'utf8'))
        .toContain('"name": "fresh_tool"')
      expect(await readFile(join(directory, 'session.v1.jsonl'), 'utf8')).toBe(retained)
      expect(sessionFixtureNames(await readdir(directory))).toEqual(['session.v1.jsonl'])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('session-reference-spill validates captured generations before adapting its fresh source expectation', async () => {
    const fixture = await readFile(join(snapshotsRoot, 'session-reference-spill/session.v3.jsonl'), 'utf8')
    const recordedVersion = sessionHeaderVersion(fixture, 'session-reference-spill fixture')
    expect(recordedVersion).toBe(3)
    // The retained V3 generation recorded an unstored source under its literal id.
    const sourceId = 'reference-source'
    const normalized = normalizeSessionSnapshots([fixture], contextOf([fixture]))[0]!
    const actual = records(normalized)
    spillReferenceSource(actual, 'fresh source', sourceId).capturedFormatVersion = SESSION_FORMAT_VERSION

    expect(sessionReferenceSpillExpected(actual, normalized, recordedVersion, sourceId)).toEqual(actual)
    expect(() => sessionReferenceSpillExpected(records(normalized), normalized, recordedVersion, sourceId))
      .toThrow('fresh reference-source generation')
    expect(() => sessionReferenceSpillExpected(actual, normalized, SESSION_FORMAT_VERSION, sourceId))
      .toThrow('recorded reference-source generation')
    expect(spillReferenceSource(records(normalized), 'unchanged fixture', sourceId).capturedFormatVersion).toBe(3)
    expect(await readFile(join(snapshotsRoot, 'session-reference-spill/session.v3.jsonl'), 'utf8')).toBe(fixture)
  })

  it('rejects a native writer that still emits the recorded tool-result wrapper', async () => {
    const fixture = await readFile(join(snapshotsRoot, 'tool-call-turn/session.v3.jsonl'), 'utf8')
    const unconverted = records(fixture)
    unconverted[0]!.version = SESSION_FORMAT_VERSION
    expect(() => verifyToolResultWriterParity(fixture, unconverted.map(row => JSON.stringify(row)).join('\n')))
      .toThrow('native tool-result messages match migration output')
  })

  // Record header owners before their dependents so a new composition has a readable pin.
  const ordered = mode === 'record'
    ? [...scenarios].sort((left, right) => Number(right.manifest.header.pin === true) - Number(left.manifest.header.pin === true))
    : scenarios
  const runs = ordered.flatMap((scenario): { scenario: HeadlessScenario; retainedToolInput?: string }[] => [
    { scenario },
    // This comparison retains its own V3 input even after the ordinary scenario records a newer generation.
    ...mode === 'replay' && scenario.name === 'tool-call-turn'
      ? [{ scenario, retainedToolInput: 'session.v3.jsonl' }] : [],
  ])
  for (const { scenario, retainedToolInput } of runs) {
    const skipped = scenario.manifest.platform === 'posix' && process.platform === 'win32'
      || scenario.manifest.platform === 'pwsh' && !hasPwsh
      // A read-only directory does not deny root, so the recorded refusal cannot replay.
      || scenario.manifest.workspace?.setup === 'readonly-patch-directory' && process.getuid?.() === 0
      || mode === 'record' && scenario.manifest.recording === 'authored'
      || mode === 'record' && scenario.manifest.sessionFormat !== undefined
    const scenarioTest = skipped ? it.skip : mode === 'replay' ? it.concurrent : it
    const inputLabel = retainedToolInput === undefined ? '' : ' from retained V3 input'
    scenarioTest(`${mode}s ${scenario.name}${inputLabel} through dsh --profile headless`, async () => {
      let fixtureFiles = retainedToolInput === undefined
        ? recordingFixtureNames(await readdir(scenario.dir), mode) : [retainedToolInput]
      let fixtures = await fixtureSessions(scenario, fixtureFiles)
      const primaryFixture = fixtures[0]
      const task = (primaryFixture === undefined ? undefined : taskFromSession(primaryFixture))
        ?? scenario.manifest.input?.task
      if (task === undefined) throw new Error(`${scenario.name}: no accepted or exceptional task input`)
      const pin = pinOf(scenario)
      const ignoredWorkspaceEntries = scenario.manifest.workspace?.setup === 'git-worktree'
        ? [...RUNTIME_WORKSPACE_ENTRIES.filter(entry => entry !== '.agents'), '.git'] : RUNTIME_WORKSPACE_ENTRIES
      let model: { provider: string; model: string } | undefined
      if (primaryFixture !== undefined) {
        try {
          model = modelFromSession(primaryFixture)
        } catch {
          model = modelFromSession(await readFile(join(pin.dir, await primaryFixtureFile(pin.dir)), 'utf8'))
        }
      }
      const composition = ownerOf(scenario)
      const baseComposition = compositionOwners.get('default')
      if (baseComposition === undefined) throw new Error('headless corpus has no default composition')
      const replaying = mode !== 'record'
      const compositionPatch = join(composition.dir, replaying ? 'cordis.snapshot.yml' : 'cordis.yml')
      const patchSources = [
        join(baseComposition.dir, 'cordis.yml'),
        ...composition === baseComposition && !replaying ? [] : [compositionPatch],
        ...model === undefined ? [] : [join(baseComposition.dir, 'model.cordis.yml')],
        ...existsSync(join(scenario.dir, 'runtime.cordis.yml')) ? [join(scenario.dir, 'runtime.cordis.yml')] : [],
      ]
      const patchRoot = '.snapshot-patches'
      const patches = patchSources.map((source, index) => join(patchRoot, `${String(index)}-${basename(source)}`))

      let actualLogs: SessionLog[] = []
      let initialWorkspace: WorkspaceSnapshotEntry[] | undefined
      let finalWorkspace: WorkspaceSnapshotEntry[] | undefined
      const spillRoot = await mkdtemp(join(tmpdir(), 'acp-snap-spill-'))
      const fixturePath = join(scenario.dir, fixtureFiles[0] ?? sessionFixtureName(0, SESSION_FORMAT_VERSION))
      const locatorRoot = snapshotSpillRoot(fixturePath)
      const mcpDemo = ['plugin-manager-mcp', 'mcp-template-error', 'mcp-oauth-error', 'mcp-tool-loading', 'linear-plugin', 'notion-plugin', 'tencent-docs-plugin'].includes(scenario.name)
        ? await startHttpMcpFixture({ rejectToolCalls: scenario.name === 'mcp-template-error', authorizationFailure: scenario.name === 'mcp-oauth-error' }) : undefined
      const fixedCwdLength = FIXED_CWD_LENGTHS.get(scenario.name)
      let result: Awaited<ReturnType<typeof runLoaderSmoke>>
      try {
        result = await runLoaderSmoke({
          label: `${scenario.name} headless snapshot`,
          tempDirPrefix: 'dsh-log-snap-',
          ...(fixedCwdLength === undefined ? {} : await fixedCwdLengthWorkspaceOptions(fixedCwdLength)),
          ...(scenario.manifest.workspace?.parent === 'outside-temp' ? { tempDirParent: outsideTempWorkspaceParent() } : {}),
          binScript: dshBin,
          sourceImport: 'tsx/esm',
          configPath: join(baseComposition.dir, 'cordis.yml'),
          binArgs: [
            '--profile', 'headless',
            ...patches.flatMap(file => ['--patch', file]),
            task,
          ],
          tsconfigPath,
          expectedExitCode: primaryFixture === undefined
            || turnReasonFromSession(primaryFixture)?.kind === 'completed'
            || turnReasonFromSession(primaryFixture) === undefined && scenario.manifest.input?.task !== undefined
            ? 0
            : 1,
          env: {
            ...(replaying ? REPLAY_CREDENTIAL_ENV : {}),
            DSH_SNAPSHOT: replaying ? 'replay' : 'record',
            ...(model === undefined ? {} : {
              DSH_SNAPSHOT_PROVIDER: model.provider,
              DSH_SNAPSHOT_MODEL: model.model,
            }),
            DSH_SNAPSHOT_SPILL_ROOT: spillRoot,
            DSH_SNAPSHOT_SPILL_LOCATOR_ROOT: locatorRoot,
            DSH_SNAPSHOT_FILE: fixturePath,
            ...(replaying && fixtureFiles.length > 1
              ? { DSH_SNAPSHOT_CHILD_FILES: fixtureFiles.slice(1).map(file => join(scenario.dir, file)).join(delimiter) }
              : {}),
            ...(replaying && scenario.manifest.replay?.override === true
              ? { DSH_SNAPSHOT_OVERRIDE: join(scenario.dir, 'replay.override.json') }
              : {}),
            ...(scenario.manifest.permission === undefined
              ? {}
              : { DSH_PERMISSION_MODE: scenario.manifest.permission }),
            ...scenario.manifest.environment,
            ...(scenario.manifest.composition === 'mcp-resources' || scenario.manifest.composition === 'mcp-resources-ptc' ? {
              DSH_MCP_RESOURCES_FIXTURE: join(repoRoot, 'packages/mcp/mcp-client/tests/fixtures/resources-server.ts'),
            } : {}),
            NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
            DSH_TELEMETRY_DISABLED: '1',
            ...(mcpDemo === undefined ? {} : { DSH_MCP_DEMO_URL: mcpDemo.url }),
          },
          prepare: async (cwd) => {
            if (scenario.manifest.workspace?.parent === 'outside-temp') assertWorkspaceOutsideTemp(cwd)
            await mkdir(join(cwd, patchRoot), { recursive: true })
            patchSources.forEach((source, index) => {
              materializeProfilePatch(source, cwd, 'headless', join(cwd, patchRoot), index)
            })
            if (scenario.name === 'plugin-manager-mcp') {
              const profileDir = join(cwd, '.dsh/profiles/headless')
              await mkdir(profileDir, { recursive: true })
              await copyFile(join(scenario.dir, 'profile.patch.yml'), join(profileDir, 'cordis.patch.yml'))
            }
            if (scenario.name === 'mcp-oauth-error' && mcpDemo !== undefined) {
              await mkdir(join(cwd, '.dsh'), { recursive: true })
              await writeFile(join(cwd, '.dsh/.credentials.yaml'), JSON.stringify({ version: 1, records: {
                'mcp-client/snapshot': { kind: 'grant', payload: {
                  version: 1, type: 'mcp-oauth-grant', id: '00000000-0000-4000-8000-000000000001',
                  serverUrl: mcpDemo.url, issuer: new URL(mcpDemo.url).origin,
                  clientKey: 'mcp-client/snapshot-client', clientId: 'snapshot-client',
                  tokens: { access_token: scenario.manifest.environment?.DSH_MCP_OAUTH_TOKEN, token_type: 'Bearer' },
                } },
              } }) + '\n', { mode: 0o600 })
            }
            await seedWorkspace(scenario, cwd)
            initialWorkspace = await captureWorkspaceSnapshot(cwd, {
              ignoredRootEntries: ignoredWorkspaceEntries,
            })
          },
          inspect: async (cwd) => {
            actualLogs = await persistedSessions(cwd, task)
            if (scenario.name === 'empty-response-retry-current') {
              const events = parseSessionLog(actualLogs[0]!.content)
              expect(events.filter(event => event.type === 'assistant/attempt' || event.type === 'llm/retry'
                || event.type === 'llm/retry-started' || event.type === 'assistant/message')
                .map(event => event.type)).toEqual([
                'assistant/attempt', 'llm/retry', 'llm/retry-started', 'assistant/message',
              ])
            }
            if (retainedToolInput !== undefined && primaryFixture !== undefined) {
              verifyToolResultWriterParity(primaryFixture, actualLogs[0]!.content)
            }
            if (scenario.name === 'plugin-manager-mcp' && mcpDemo !== undefined) {
              const log = actualLogs[0]!.content
              expect(log).toContain('mcp__demo__ping')
              expect(log).toContain('pong')
              expect(mcpDemo.calls).toEqual(['ping'])
              const saved = await readFile(join(cwd, '.dsh/profiles/headless/cordis.patch.yml'), 'utf8')
              expect(saved).toContain('id: demo')
              expect(saved).toContain('disabled: false')
            }
            if ((scenario.name === 'mcp-template-error' || scenario.name === 'mcp-oauth-error') && mcpDemo !== undefined) {
              const oauth = scenario.name === 'mcp-oauth-error'
              const secret = scenario.manifest.environment?.[oauth ? 'DSH_MCP_OAUTH_TOKEN' : 'DSH_MCP_TEMPLATE_TOKEN']
              expect(secret).toBeDefined()
              verifyMcpError(actualLogs[0]!.content, secret!, oauth)
              expect(mcpDemo.calls).toEqual(['ping'])
              expect(mcpDemo.authorization.length).toBeGreaterThan(1)
              expect(mcpDemo.authorization.every(value => value === `Bearer ${secret!}`)).toBe(true)
            }
            if (scenario.name === 'mcp-tool-loading' && mcpDemo !== undefined) {
              // The on-demand tool joins the request only after the agent loads it.
              const headers = parseSessionLog(actualLogs[0]!.content).flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
              expect(headers[0]?.tools?.some(tool => tool.name === 'mcp__demo__ping')).toBe(false)
              expect(headers.at(-1)?.tools?.some(tool => tool.name === 'mcp__demo__ping')).toBe(true)
              expect(mcpDemo.calls).toEqual(['ping'])
            }
            if (scenario.name === 'linear-plugin' && mcpDemo !== undefined) {
              // Without a saved grant the Linear server is never contacted: the fixture records the authorization
              // header of every request it receives, so an empty list means no request. The committed tool-schemas
              // sidecar pins the absent tools; the transcript check below only guards the recorded text.
              expect(mcpDemo.authorization).toEqual([])
              expect(actualLogs[0]!.content).not.toContain('mcp__linear__ping')
            }
            if (scenario.name === 'notion-plugin' && mcpDemo !== undefined) {
              // Without a saved grant the Notion server is never contacted. The committed tool-schemas sidecar pins
              // the absent tools; the transcript check below only guards the recorded text.
              expect(mcpDemo.authorization).toEqual([])
              expect(actualLogs[0]!.content).not.toContain('mcp__notion__ping')
            }
            if (scenario.name === 'tencent-docs-plugin' && mcpDemo !== undefined) {
              // Without a saved grant the Tencent Docs server is never contacted. The committed tool-schemas sidecar pins
              // the absent tools; the transcript check below only guards the recorded text.
              expect(mcpDemo.authorization).toEqual([])
              expect(actualLogs[0]!.content).not.toContain('mcp__tencent-docs__ping')
            }
            if (scenario.name === 'toolcall-unused-args') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results).toHaveLength(6)
              expect(results.every(result => !result.isError)).toBe(true)
              for (const extension of ['ts', 'md']) {
                const grep = results.find(result => result.toolCallId === `call_grep_${extension}`)
                const text = grep?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
                expect(text).toContain('Found 1 match')
                expect(text).toContain(`seed/example.${extension}`)
                expect(text).toContain('marker')
              }
              const changes = records(actualLogs[0]!.content)
                .filter(event => event.type === 'goal/change').map(event => event.data as JsonObject)
              expect(changes.map(change => change.operation)).toEqual(['create', 'complete'])
              const original = changes[0]!.goal as JsonObject
              expect(original).toMatchObject({ objective: 'Find marker in both seed files.', maxGoalRounds: 4 })
              expect(changes[1]!.goal).toEqual({ ...original, revision: 2, phase: 'complete' })
            }
            if (scenario.name.startsWith('office-progressive-')) {
              const log = actualLogs[0]!.content
              const results = parseSessionLog(log).flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              if (scenario.name === 'office-progressive-native') {
                // document_render refuses a render for a model route without image input.
                const render = results.pop()
                expect(render?.isError).toBe(true)
                expect(render?.content).toEqual([{
                  type: 'text', text: expect.stringMatching(/^Error: cannot render ".+[\\/]report\.docx": model "deepseek-v4-flash" does not accept images$/u),
                }])
              }
              expect(results).toHaveLength(1)
              expect(results.every(result => result.isError === false)).toBe(true)
              expect(log).toContain('# Office tasks')
            }
            if (scenario.name === 'complete-prompt-in-history') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const systems = events.filter(event => event.type === 'system/message')
              expect(systems.map(event => event.surfaceOp)).toEqual(['append', 'append', 'append', 'append'])
              expect(systems.map(event => event.data.message.source.complete === true)).toEqual([false, true, true, false])
              expect(events.filter(event => event.type === 'system/message' || event.type === 'tool/result')
                .map(event => event.type)).toEqual([
                'system/message', 'tool/result', 'system/message', 'tool/result',
                'system/message', 'tool/result', 'system/message',
              ])
              const sections = systems.map(event => event.data.message.source.sections?.map(section => section.name))
              expect(sections[1]).toEqual(['snapshot:complete'])
              expect(sections[2]).toEqual(['snapshot:complete'])
              expect(sections[3]?.filter(name => name !== 'snapshot:complete')).toEqual(sections[0])
              expect(systems[3]!.data.message.source.sections?.find(section => section.name === 'snapshot:complete'))
                .toMatchObject({ name: 'snapshot:complete', state: 'retired' })
            }
            if (scenario.manifest.composition === 'advanced-toolchain') verifyAdvancedToolchain(actualLogs)
            if (scenario.name === 'subagent-durable-model-selection') {
              const parentEvents = parseSessionLog(actualLogs[0]!.content)
              const results = parentEvents.filter(event => event.type === 'tool/result').map(event => event.data.message)
              expect(results.map(message => message.isError), JSON.stringify(results.map(message => message.content))).toEqual([false])
              expect(actualLogs).toHaveLength(3)
              const childEvents = parseSessionLog(actualLogs[1]!.content)
              expect(childEvents.filter(event => event.type === 'request/header').map(event => event.data.header.config.model))
                .toEqual(['deepseek-v4-pro', 'deepseek-v4-flash'])
              expect(childEvents.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind))
                .toEqual(['completed', 'completed'])
              // The maintenance restoration records the resume marker and resume-time policy facts, then the choice.
              const legacyEvents = parseSessionLog(actualLogs[2]!.content)
              expect(legacyEvents.map(event => event.type)).toEqual([
                'subagent/descriptor', 'session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy', 'model/selection',
              ])
              expect(legacyEvents[0]?.data).toEqual({ version: 3, mode: 'continuable', provider: 'spawn', label: 'Legacy child' })
              expect(legacyEvents.at(-1)?.data).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
            }
            if (scenario.name === 'subagent-depth-two-rejection') {
              expect(actualLogs).toHaveLength(3)
              const leaf = actualLogs[2]!
              expect(leaf.content).toContain('DEPTH_REJECTED')
              for (const ancestor of actualLogs.slice(0, 2)) {
                const notices = parseSessionLog(ancestor.content).filter(event => event.type === 'user/message'
                  && event.data.source.kind === 'subagent-settled' && event.data.source.senderSessionId === leaf.header.id)
                expect(notices).toEqual([])
              }
            }
            if (scenario.name === 'team-tree-messages') verifyTeamTreeMessage(actualLogs)
            if (scenario.name === 'team-task-inbox') verifyTeamTaskInbox(actualLogs)
            if (scenario.name === 'session-query-spill') {
              await verifySessionQuerySpill(actualLogs[0]!.content, spillRoot, locatorRoot)
            }
            if (scenario.manifest.composition === 'mcp-resources' || scenario.manifest.composition === 'mcp-resources-ptc') {
              const instructions = scenario.name === 'mcp-instructions-cut'
                ? 'MCP_RESOURCE\n\n[The remaining instructions from this server were cut off.]'
                : 'MCP_RESOURCE_INSTRUCTION: keep {{braces}} literal.'
              verifyMcpResources(actualLogs[0]!.content, scenario.manifest.composition === 'mcp-resources-ptc', instructions)
            }
            if (scenario.manifest.composition === 'mcp-empty' || scenario.manifest.composition === 'mcp-empty-ptc') {
              verifyNoMcpServers(actualLogs[0]!.content, scenario.manifest.composition === 'mcp-empty-ptc')
            }
            if (scenario.name === 'provider-cwd') {
              if (model === undefined) throw new Error('provider-cwd resume requires a recorded model')
              await verifyProviderCwdResume(
                scenario, cwd, actualLogs, patches, model, join(scenario.dir, fixtureFiles[0] as string), task,
              )
            }
            if (scenario.name === 'background-confinement-failure') {
              await verifyBackgroundConfinementFailure(actualLogs[0]!.content, cwd)
            }
            if (scenario.name === 'worktree') {
              await verifyWorktree(actualLogs[0]!.content, await realpath(cwd))
            }
            if (scenario.name === 'worktree-commit') verifyWorktreeCommit(await realpath(cwd))
            if (process.platform !== 'win32' && (scenario.name === 'fs-write' || scenario.name === 'apply-patch-update')) {
              const created = scenario.name === 'fs-write' ? 'notes.txt' : 'src/c.ts'
              const reference = join(spillRoot, 'mode-reference')
              await writeFile(reference, '', { flag: 'wx', mode: 0o644 })
              expect((await stat(join(cwd, created))).mode & 0o777).toBe((await stat(reference)).mode & 0o777)
            }
            finalWorkspace = await captureWorkspaceSnapshot(cwd, {
              ignoredRootEntries: ignoredWorkspaceEntries,
            })
            if (scenario.manifest.workspace?.setup === 'git-worktree') {
              // A linked checkout's .git pointer contains the temporary source path; Git assertions verify it separately.
              finalWorkspace = finalWorkspace.filter(entry => !WORKTREE_GIT_POINTER.test(entry.path))
            }
          },
        })
      } finally {
        await mcpDemo?.close()
        await rm(spillRoot, { recursive: true, force: true })
      }

      const stderrLog = mode === 'replay' ? primaryFixture : actualLogs[0]?.content
      if (stderrLog === undefined) throw new Error(`${scenario.name}: stderr projection has no primary session`)
      const expectedStderr = stderrFromSession(stderrLog)
      const actualContext = contextOf(actualLogs.map(log => log.content))

      if (writesCurrentSessionFixtures(scenario.manifest, mode)) {
        fixtures = await writeSessionFixtures(
          scenario,
          actualLogs,
          fixtures,
          actualContext,
        )
        fixtureFiles = actualLogs.map((log, index) => sessionFixtureName(
          index,
          sessionHeaderVersion(log.content, `harvested Session ${index}`),
        ))
      }
      if (mode !== 'replay') await writeHeaderSidecars(scenario, actualLogs, actualContext)

      expect(result.stdout).toBe(`${finalTextFromSession(fixtures[0] as string)}\n`)
      expect(result.stderr).toBe(expectedStderr)
      if (scenario.manifest.sessionFormat?.coverage.includes('retired-tools')) {
        // Removed tools can no longer create the child Sessions in their recordings.
        expect(actualLogs.length).toBeLessThanOrEqual(fixtures.length)
      } else {
        expect(actualLogs, `${scenario.name}: persisted session count`).toHaveLength(fixtures.length)
      }
      const writerFiles = (await readdir(scenario.dir)).filter(name => /^writer(?:\.[1-9]\d*)?\.expected\.jsonl$/u.test(name)).sort()
      if (mode === 'replay') {
        expect(writerFiles, 'native writer oracle inventory').toEqual(scenario.manifest.sessionFormat === undefined
          ? [] : actualLogs.map((_, index) => writerSnapshotName(index)).sort())
      }
      let expected = retainedToolInput === undefined ? fixtures : await fixtureSessions(scenario)
      if (retainedToolInput !== undefined) {
        expect(await readFile(join(scenario.dir, retainedToolInput), 'utf8'), 'retained replay input bytes').toBe(primaryFixture)
      }
      if (scenario.manifest.sessionFormat !== undefined) {
        if (mode === 'refresh') await writeSessionFixtures(scenario, actualLogs, fixtures, actualContext)
        expected = await Promise.all(actualLogs.map((_, index) => readFile(join(scenario.dir, writerSnapshotName(index)), 'utf8')))
        for (const [index, content] of expected.entries()) {
          expect(sessionHeaderVersion(content, writerSnapshotName(index))).toBeLessThanOrEqual(SESSION_FORMAT_VERSION)
        }
        expect(await fixtureSessions(scenario), 'historical replay input remains unchanged').toEqual(fixtures)
      }
      const actualSnapshots = normalizeSessionSnapshots(actualLogs.map(log => log.content), actualContext, { nativeWriterOutput: true })
      const expectedSnapshots = normalizeSessionSnapshots(expected, contextOf(expected), { nativeWriterOutput: true })
      for (const [index, actual] of actualSnapshots.entries()) {
        const actualRecords = records(actual)
        const expectedRecords = scenario.name === 'session-reference-spill' && index === 0
          ? sessionReferenceSpillExpected(
            actualRecords,
            expectedSnapshots[index] as string,
            sessionHeaderVersion(expected[index] as string, 'session-reference-spill fixture'),
            SPILL_SOURCE_ID,
          )
          : records(expectedSnapshots[index] as string)
        expect(actualRecords, `${scenario.name}: session ${index}`).toEqual(expectedRecords)
      }
      await verifyHeaders(scenario, actualLogs, actualContext, expected)

      if (initialWorkspace === undefined || finalWorkspace === undefined) {
        throw new Error(`${scenario.name}: workspace was not captured around the profile run`)
      }
      if (scenario.manifest.workspace?.final === true) {
        const expectedWorkspace = await captureExpectedWorkspaceSnapshot(join(scenario.dir, 'workspace.expected'))
        expect(finalWorkspace, `${scenario.name}: complete final workspace`).toEqual(expectedWorkspace)
      } else {
        expect(finalWorkspace, `${scenario.name}: a changed workspace requires workspace.final`).toEqual(initialWorkspace)
      }
    }, scenario.name === 'provider-cwd' ? 3 * LOADER_SMOKE_TEST_TIMEOUT_MS : LOADER_SMOKE_TEST_TIMEOUT_MS)
  }
})
