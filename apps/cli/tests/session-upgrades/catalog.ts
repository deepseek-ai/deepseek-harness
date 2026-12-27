/** Inventory and verify original JSONL generations without invoking the candidate's migration code. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { z } from 'zod'
import { scanZstdFrames } from '@deepseek-ai/dsh-session-persistence-jsonl/src/zstd.ts'
import { caseId, projectCodePattern, type Scenario } from './scenarios.ts'
import { writerSchema } from './writers.ts'
import { failAfter } from './process.ts'

/** Committed source data. Candidate processes only see copies. */
export const catalog = join(import.meta.dirname, 'catalog')

const headerSchema = z.object({
  type: z.literal('session'), version: z.int().nonnegative(), id: z.string().min(1),
  cwd: z.string(), delegationDepth: z.int().nonnegative(), parentSession: z.string().optional(),
  agentPreset: z.string().optional(),
  origin: z.enum(['subagent', 'side', 'rewind']).optional(), isSeeded: z.boolean().optional(),
})
const eventSchema = z.object({ type: z.string(), data: z.unknown(), seq: z.int().optional() })
const callSchema = z.object({ name: z.string(), callId: z.string() })
const part = z.object({
  type: z.string(), text: z.string().optional(),
  attachment: z.object({ attachmentId: z.string() }).optional(),
})
const resultSchema = z.object({ message: z.object({
  source: z.object({ callId: z.string() }), isError: z.boolean().optional(),
  content: z.array(part.extend({ isError: z.boolean().optional(), content: part.array().optional() })),
}) })
const summarySchema = z.object({
  shadowedSeqs: z.array(z.int()), summary: z.array(z.object({ text: z.string() })),
})
const manifestSchema = z.object({
  writer: writerSchema, model: z.enum(['deepseek', 'scripted']),
  sha256: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
})

/** Relative paths and original bytes belonging to one isolated home and project. */
export type Files = Map<string, Buffer>

const logName = /\/session(?:\.v([1-9]\d*))?\.jsonl(?:\.zstd)?$/

/**
 * Decode all batches. Node versions differ on whether a one-shot decoder reads beyond the first frame.
 * @param path - log or supporting file name.
 * @param bytes - original file bytes.
 * @returns Exact concatenated plaintext. Incomplete final frames reject.
 */
export function decoded(path: string, bytes: Buffer): string {
  if (!path.endsWith('.zstd')) return bytes.toString('utf8')
  const { frames, tornStart } = scanZstdFrames(bytes)
  assert(tornStart === undefined, `Incomplete Zstandard frame at byte ${tornStart} in ${path}`)
  return Buffer.concat(frames.map(({ start, end }) => zstdDecompressSync(bytes.subarray(start, end)))).toString('utf8')
}

/**
 * Inspect the disk header and tool records shared across historical writers.
 * Packed rows retain their physical tags. The candidate owns logical decoding.
 * @param path - relative path including the generation filename.
 * @param bytes - unmodified log bytes.
 * @returns Parsed evidence for coverage and continuation checks.
 */
export function inspectLog(path: string, bytes: Buffer) {
  const lines = decoded(path, bytes).trimEnd().split('\n')
  const header = headerSchema.parse(JSON.parse(lines[0]!))
  const match = logName.exec(path)
  assert(match && Number(match[1] ?? 0) === header.version, `Generation mismatch in ${path}`)
  const events = lines.slice(1).map(line => eventSchema.parse(JSON.parse(line)))
  const calls = events.filter(row => row.type === 'tool/call').map(row => callSchema.parse(row.data))
  assert.equal(new Set(calls.map(call => call.callId)).size, calls.length, 'Duplicate historical call ID')
  const summaries = events.filter(row => row.type === 'compaction/summary').map(row => summarySchema.parse(row.data))
  const replaced = new Set(summaries.flatMap(summary => summary.shadowedSeqs))
  const offload = z.object({ targets: z.array(z.object({ seq: z.int(), imageIndexes: z.array(z.int()) })) })
  const omissions = events.filter(row => row.type === 'image/offload').flatMap(row => offload.parse(row.data).targets)
  const results = new Map(events.filter(row => row.type === 'tool/result').map((row) => {
    const { message } = resultSchema.parse(row.data)
    const failed = message.isError === true || message.content.some(block => block.isError)
    const excluded = new Set(omissions.filter(target => target.seq === row.seq).flatMap(target => target.imageIndexes))
    let image = 0
    const content = message.content.flatMap(block => block.content ?? [block])
      .map(item => ({ ...item, omitted: item.type === 'image' && excluded.has(image++) }))
    return [message.source.callId, { failed, content, replaced: replaced.has(z.int().parse(row.seq)) }]
  }))
  const tools = calls.map((call) => {
    const result = results.get(call.callId)
    if (!result) return { ...call, failed: undefined, content: [], replaced: false }
    return { ...call, ...result }
  })
  const endings = events.filter(row => row.type === 'turn/end').map(row =>
    z.object({ reason: z.object({ kind: z.string() }) }).parse(row.data).reason.kind)
  const selection = events.findLast(row => row.type === 'agent-preset/selected')
  const preset = selection ? z.object({ agentPreset: z.string() }).parse(selection.data).agentPreset : header.agentPreset
  return { path, header, events, tools, endings, summaries, preset }
}

/** A physical generation inspected without converting any events. */
export type Log = ReturnType<typeof inspectLog>

/**
 * Read plain files under an owned root. Refuse links before copying or starting DSH.
 * @param directory - fixture directory or scratch directory.
 * @param include - only collect the named subtrees when provided.
 * @returns Paths relative to the root and the exact bytes.
 */
export async function readFiles(directory: string, include: string[] = ['']): Promise<Files> {
  const files: Files = new Map()
  for (const name of include) {
    const from = join(directory, name)
    assert((await lstat(from)).isDirectory(), `Expected a directory at ${from}`)
    for (const entry of await readdir(from, { withFileTypes: true, recursive: true })) {
      if (entry.isDirectory()) continue
      const file = join(entry.parentPath, entry.name)
      assert(entry.isFile(), `Unexpected link or special file ${file}`)
      files.set(relative(directory, file).replaceAll('\\', '/'), await readFile(file))
    }
  }
  return files
}

/**
 * Write files exclusively to a new destination. No existing generation is replaced.
 * @param root - newly allocated directory.
 * @param files - source bytes keyed by their local relative paths.
 */
export async function putFiles(root: string, files: Files): Promise<void> {
  for (const [name, bytes] of files) {
    assert(!name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..'), `Unsafe path ${name}`)
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
  }
}

function hashes(files: Files) {
  return Object.fromEntries([...files.keys()].sort().map(name =>
    [name, createHash('sha256').update(files.get(name)!).digest('hex')]))
}

/**
 * Verify recording evidence independently of the new reader's ability to open it.
 * @param scenario - expected release, format and actions.
 * @param files - original home and project contents, without the case manifest.
 * @returns Root log, associated children and the project code visible to the model.
 */
export function evidence(scenario: Scenario, files: Files) {
  const logs: Log[] = []
  const project = { ...scenario.files, ...scenario.expected }
  const separate = scenario.delegate === 'acp' || scenario.delegate === 'dsh-sdk'
  for (const [name, bytes] of files) {
    if (name.startsWith('home/attachments/')) {
      const digest = createHash('sha256').update(bytes).digest('hex')
      const key = digest.slice(0, 2) + '/' + digest
      assert(name === 'home/attachments/v1/objects/' + key || name === 'home/attachments/v1/file-objects/' + key ||
        name === `home/attachments/v1/files/${key}/${basename(name)}`, `Unexpected attachment path ${name}`)
    } else if (name.startsWith('project/')) {
      assert(Object.hasOwn(project, name.slice('project/'.length)), `Unplanned workspace file ${name}`)
    } else {
      const session = name.startsWith('home/sessions/') || (separate && name.startsWith('worker/sessions/'))
      assert(session && logName.test(name), `Unexpected fixture file ${name}`)
    }
    const content = decoded(name, bytes)
    const privatePath = /(?<![\w.-])\/(?:Users|home|root|var\/folders)\//
    const secret = /\b(?:sk-|ghp_|github_pat_|xoxb-)[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/
    assert(![name, content].some(value => privatePath.test(value) || secret.test(value)),
      `Refusing possible private data in ${name}`)
    if (/^(?:home|worker)\/sessions\//.test(name)) logs.push(inspectLog(name, bytes))
  }
  const peer = logs.find(log => separate ? log.path.startsWith('worker/') : log.header.id === scenario.peer)
  const roots = logs.filter(log => log.header.delegationDepth === 0 && log !== peer)
  if (scenario.peer || separate) assert(peer && peer.header.delegationDepth === 0, 'Missing peer Session')
  assert.equal(roots.length, 1, 'Expected exactly one root Session')
  assert.equal(logs.length - roots.length - Number(Boolean(peer)), scenario.children ?? 0, 'Unexpected number of child Sessions')
  const root = roots[0]!
  for (const log of logs) {
    assert.equal(log.header.version, scenario.format, log.path)
    assert(/^\/(?:private\/)?tmp\/dsh-upgrade-[a-zA-Z0-9]+\/project(?:\/|$)/.test(log.header.cwd), 'Non-fixture working directory')
    assert.equal(log.path.split('/').at(-2), log.header.id, 'Wrong Session directory')
    if (log !== root && log !== peer) {
      const parent = logs.find(other => other.header.id === log.header.parentSession)
      assert(parent && parent.header.delegationDepth + 1 === log.header.delegationDepth, 'Orphaned child Session')
    }
    for (const item of log.tools.flatMap(tool => tool.content)) {
      if (item.type !== 'image') continue
      const digest = item.attachment?.attachmentId.split(':')[1]
      assert(digest && files.has(`home/attachments/v1/objects/${digest.slice(0, 2)}/${digest}`), 'Missing image bytes')
    }
  }
  const code = recordedCode(root)
  if (scenario.branch) {
    assert(peer && root.header.isSeeded && recordedCode(peer) === code, 'Missing inherited project code')
    assert.equal(root.header.origin, scenario.branch === 'fork' ? undefined : scenario.branch)
    assert.equal(root.header.parentSession, scenario.branch === 'fork' ? undefined : peer.header.id)
    if (scenario.branch === 'rewind') {
      assert(JSON.stringify(peer.events).includes('lunar reef') && !JSON.stringify(root.events).includes('lunar reef'),
        'Expected only the source to contain the retracted message')
    }
  }
  if (root.summaries.length) {
    assert(root.summaries.at(-1)?.summary.some(block => block.text.includes(code)), 'Compaction omitted the project code')
  }
  if (scenario.fault === 'interrupt' || scenario.fault === 'in-tool') {
    assert(root.events.some(row => row.type === 'turn/start') && !root.endings.length, 'Expected an interrupted turn')
  } else {
    assert.equal(root.endings.at(-1), 'completed', 'The recorded task did not complete')
  }
  assert.deepEqual(root.tools.map(tool => tool.name), scenario.calls.map(call => call.name), 'Unexpected tool sequence')
  const pending = logs.flatMap(log => log.tools.filter(tool => tool.failed === undefined).map(tool => tool.name))
  assert.deepEqual(pending, scenario.fault === 'in-tool' ? ['web_search'] : [], 'Unexpected unresolved call')
  assert.deepEqual(root.tools.filter(tool => tool.failed).map(tool => tool.name), scenario.errors ?? [],
    'Unexpected tool failure')
  for (const type of scenario.events ?? []) assert(root.events.some(event => event.type === type), `Missing ${type}`)
  for (const [name, content] of Object.entries(project)) {
    assert(files.get('project/' + name)?.equals(Buffer.from(content)), `Unexpected final contents of ${name}`)
  }
  assert.equal(root.header.agentPreset, scenario.preset, 'Wrong recorded preset')
  assert.equal(root.preset, scenario.selectPreset ?? scenario.preset, 'Wrong active preset')
  return { root, logs, code, peer }
}

/**
 * Recover the original challenge without giving it to a new turn.
 * @param log - historical root or peer log.
 * @returns The code in the saved user input.
 */
export function recordedCode(log: Log): string {
  const requests = log.events.filter(row => row.type === 'user/message').map(row => JSON.stringify(row.data))
  const code = requests.join('\n').match(projectCodePattern)?.[0]
  assert(code, 'Missing the historical user’s project code')
  return code
}

/**
 * Seal a verified recording. Existing cases are immutable, including on partial failure.
 * @param directory - catalog destination.
 * @param scenario - recording plan.
 * @param writer - npm identity verified before launch.
 * @param files - selected historical files, without credentials, locks or caches.
 */
export async function saveCase(directory: string, scenario: Scenario, writer: z.infer<typeof writerSchema>, files: Files) {
  evidence(scenario, files)
  const manifest = { writer, model: scenario.live ? 'deepseek' : 'scripted', sha256: hashes(files) }
  const target = join(directory, caseId(scenario))
  await mkdir(directory, { recursive: true })
  await mkdir(target)
  try {
    await putFiles(target, files)
    await writeFile(join(target, 'case.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  } catch (error) {
    return failAfter(error, () => rm(target, { recursive: true, force: true }))
  }
}

/**
 * Validate the file inventory, contents and recording identity before any replay.
 * @param directory - catalog root.
 * @param scenario - selected recording.
 * @returns Verified bytes and evidence for an independent continuation.
 */
export async function loadCase(directory: string, scenario: Scenario) {
  const files = await readFiles(join(directory, caseId(scenario)))
  const manifest = manifestSchema.parse(JSON.parse(files.get('case.json')?.toString() ?? 'null'))
  files.delete('case.json')
  assert.equal(manifest.writer.version, scenario.version)
  assert.equal(manifest.model, scenario.live ? 'deepseek' : 'scripted')
  assert.deepEqual(hashes(files), manifest.sha256, 'The recorded files or inventory changed')
  return { files, scenario, ...evidence(scenario, files) }
}
