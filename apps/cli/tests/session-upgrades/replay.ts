/** Continue a physical Session twice through independent processes running the built dsh SDK profile. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, posix, win32 } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { generationLogFilename } from '@deepseek-ai/dsh-session-persistence-jsonl/src/format.ts'
import { z } from 'zod'
import { inspectLog, loadCase, putFiles, readFiles, recordedCode, type Log } from './catalog.ts'
import { startIfScripted, type Call, type Request } from './model.ts'
import { failAfter } from './process.ts'
import { projectCodePattern } from './scenarios.ts'
import { disableSessionUpload, environment, type LiveModel, type Model, turn, workspace } from './workspace.ts'

type Project = Awaited<ReturnType<typeof workspace>>
type Fixture = Awaited<ReturnType<typeof loadCase>>
const bin = fileURLToPath(new URL('../../lib/bin.js', import.meta.url))
const block = z.looseObject({ type: z.string() })

/**
 * Identify the actual CLI before exercising the matrix.
 * @returns Version reported by the built dsh executable.
 */
export function candidateVersion(): string {
  return execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8', env: {}, timeout: 30_000 }).trim()
}

function messages(request: Request, role: string) {
  return request.messages.filter(message => message.role === role)
    .flatMap(message => block.array().parse(message.content))
}

function assistantText(log: Log) {
  const last = log.events.findLast(row => row.type === 'assistant/message')
  if (!last) return ''
  const { message } = z.object({ message: z.object({ content: block.array() }) }).parse(last.data)
  const texts = message.content.filter(part => part.type === 'text')
  return extractTextContent(z.array(z.object({ type: z.literal('text'), text: z.string() })).parse(texts))
}

/**
 * Reject empty, substituted or incomplete history before answering a continuation.
 * @param request - actual request from the candidate process.
 * @param original - human code and persisted root log from the old writer.
 * @param followup - the only allowed new tool exchange after the first request.
 * @returns Project code recovered from the historical user input.
 */
export function recall(request: Request, original: Pick<Fixture, 'root' | 'code'>, followup?: Call): string {
  const user = messages(request, 'user')
  const assistant = messages(request, 'assistant')
  const text = user.filter(item => item.type === 'text').map(item => item.text).join('\n')
  const code = text.match(projectCodePattern)?.[0]
  assert(code && code === original.code, 'The model did not receive the old user’s code')
  const notices = new Map<string, number>()
  const removed = new Set(original.root.summaries.flatMap(summary => summary.shadowedSeqs))
  for (const event of original.root.events) {
    if (event.type !== 'user/message') continue
    if (event.seq !== undefined && removed.has(event.seq)) continue
    const notice = z.object({
      source: z.object({ kind: z.enum([
        'tool-jobs', 'subagent-settled', 'tool-goal', 'goal', 'plan-mode', 'agent-message', 'subagent-report', 'action-cards',
      ]) }), content: z.array(z.object({ text: z.string() })),
    }).safeParse(event.data)
    if (!notice.success) continue
    for (const item of notice.data.content) notices.set(item.text, (notices.get(item.text) ?? 0) + 1)
  }
  for (const [notice, count] of notices) {
    assert.equal(text.split(notice).length - 1, count, 'Wrong notification count')
  }
  const last = assistantText(original.root)
  if (last) assert(assistant.some(item => item.type === 'text' && item.text === last), 'Missing old assistant answer')
  for (const part of original.root.summaries.at(-1)?.summary ?? []) {
    assert(text.includes(part.text), 'The model did not receive the compacted history')
  }
  const ordered: string[] = []
  for (const tool of original.root.tools) {
    const calls = assistant.filter(part => part.type === 'tool_use' && part.id === tool.callId)
    const results = user.filter(part => part.type === 'tool_result' && part.tool_use_id === tool.callId)
    assert(calls.length <= 1 && results.length <= 1, `Duplicate historical tool exchange ${tool.callId}`)
    const [call] = calls
    const [result] = results
    if (tool.replaced) {
      assert(!call && !result, `Replayed the compacted call to ${tool.name}`)
      continue
    }
    assert(call?.name === tool.name, `Missing historical call to ${tool.name} (${tool.callId})`)
    assert(result, `Missing historical result for ${tool.name} (${tool.callId})`)
    ordered.push(tool.callId)
    assert.deepEqual(call.input, JSON.parse(tool.arguments), `Changed arguments for ${tool.name}`)
    if (tool.status === 'pending') {
      assert(result.is_error === true, 'Missing recovery result for interrupted call')
      continue
    }
    assert.equal(result.is_error, tool.status === 'failed', `Lost outcome for ${tool.name}`)
    const content = block.array().parse(result.content)
    for (const item of tool.content) {
      if (item.type === 'text') assert(content.some(part => part.text === item.text), `Lost text for ${tool.name}`)
      if (item.type === 'image') {
        const id = item.attachment?.attachmentId
        assert(id && content.some(part => typeof part.text === 'string' && part.text.includes(id)
          && part.text.includes('image omitted') === item.omitted), `Lost image identity for ${tool.name}`)
      }
    }
    const retained = tool.content.filter(item => item.type === 'image' && !item.omitted)
    assert.equal(content.filter(part => part.type === 'image').length, retained.length, `Wrong image count for ${tool.name}`)
  }
  const sent = assistant.filter(part => part.type === 'tool_use')
  if (followup) {
    const call = sent.at(-1)
    assert(call && call.name === followup.name && typeof call.id === 'string', 'Missing continuation tool')
    assert.deepEqual(call.input, followup.input, 'Changed continuation arguments')
    ordered.push(call.id)
  }
  assert.deepEqual(sent.map(part => part.id), ordered, 'Unknown or reordered tool calls')
  const received = user.filter(part => part.type === 'tool_result')
  assert.deepEqual(received.map(part => part.tool_use_id), ordered, 'Unknown or reordered tool results')
  const replies = assistant.filter(item => item.type === 'text').map(item => item.text).join('\n')
  const offsets = { user: 0, assistant: 0 }
  for (const event of original.root.events) {
    if (event.seq !== undefined && removed.has(event.seq)) continue
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
    const role = event.type === 'user/message' ? 'user' : 'assistant'
    let data = event.data
    if (role === 'assistant') data = z.object({ message: z.unknown() }).parse(event.data).message
    const message = z.object({ source: z.object({ kind: z.string().optional() }), content: block.array() }).parse(data)
    if (role === 'user' && message.source.kind !== 'user') continue
    const transcript = role === 'user' ? text : replies
    for (const part of message.content) {
      if (part.type !== 'text' || typeof part.text !== 'string') continue
      const index = transcript.indexOf(part.text, offsets[role])
      assert(index >= 0, `Missing or reordered ${role} text at event ${event.seq}`)
      offsets[role] = index + part.text.length
    }
  }
  return code
}

/**
 * Restore a fresh copy and relocate saved subdirectories within the project.
 * @param paths - empty test home and project.
 * @param fixture - verified source files.
 * @returns Privacy overlay and effective project directory.
 */
export async function copyFixture(paths: Project, fixture: Fixture) {
  await putFiles(paths.root, fixture.files)
  const patch = join(paths.root, 'privacy.yml')
  const auto = fixture.scenario.auto ? '- insert:\n    - id: auto-review\n      name: "@deepseek-ai/dsh-experimental-auto-review"\n' : ''
  await writeFile(patch, auto + disableSessionUpload)
  const change = fixture.root.events.findLast(row => row.type === 'workspace-root/change')
  if (!change) return { patch, cwd: paths.project }
  const { cwd, host } = z.object({ cwd: z.string(), host: z.unknown().optional() }).parse(change.data)
  assert(host === undefined, 'Cannot relocate a Session that still targets a different execution host')
  // The recordings use POSIX paths even when a Windows host verifies the copy.
  const folder = posix.relative(fixture.root.header.cwd, cwd)
  assert(posix.isAbsolute(cwd) && !cwd.includes('\\') && !win32.isAbsolute(folder) && !folder.split('/').includes('..'),
    'The saved working directory is outside the example project')
  const target = join(paths.project, folder)
  assert(statSync(target, { throwIfNoEntry: false })?.isDirectory(), 'The final working directory is missing from the copy')
  return { patch, cwd: target }
}

function readerSettings(fixture: Fixture) {
  const minimal = fixture.scenario.profile === 'sdk-minimal'
  let profile = 'sdk'
  if (minimal) profile = 'sdk-minimal'
  if (fixture.root.preset) profile = 'sdk-preset'
  const { model } = fixture.root
  assert(model, 'Missing historical request model')
  return { profile, model, preset: minimal ? 'minimal' : fixture.root.preset }
}

function candidate(paths: Project, provider: Model, patch: string, fixture: Fixture) {
  const { profile, model } = readerSettings(fixture)
  return new DeepSeekHarness({
    dshBin: bin, profile, model,
    cwd: paths.project, processCwd: paths.project, dshHome: paths.home,
    env: environment(paths, provider), patches: [patch], initializeTimeoutMs: 60_000, requestTimeoutMs: 120_000,
  })
}

/**
 * Check the predecessor, both continuation prefixes, and the newly committed reply.
 * @param paths - isolated home after the CLI exited.
 * @param fixture - recorded source files.
 * @param response - text returned by the SDK.
 * @param previous - first continuation bytes on a second open, absent on the first.
 * @returns Bytes to protect on the following restart.
 */
export async function verifyAppend(paths: Project, fixture: Fixture, response: string, previous?: Buffer) {
  const generations = await readFiles(paths.root, [dirname(fixture.root.path)])
  for (const [name, source] of fixture.files) {
    if (!name.startsWith('home/sessions/')) continue
    const bytes = await readFile(join(paths.root, name))
    if (fixture.root.header.version < SESSION_FORMAT_VERSION) {
      assert(bytes.equals(source), `Rewrote the old generation ${name}`)
    } else {
      assert(bytes.subarray(0, source.length).equals(source), `Changed the committed prefix of ${name}`)
    }
  }
  const compressed = fixture.root.path.endsWith('.zstd')
  const filename = generationLogFilename(SESSION_FORMAT_VERSION, compressed ? 'zstd' : 'none')
  const path = [...generations.keys()].find(name => name.endsWith('/' + filename))
  assert(path, 'No current generation in the original Session directory')
  const bytes = generations.get(path)!
  if (previous) assert(bytes.length > previous.length && bytes.subarray(0, previous.length).equals(previous),
    'The second resume did not append to the first continuation')
  const log = inspectLog(path, bytes)
  assert.equal(log.header.id, fixture.root.header.id)
  assert.equal(log.header.origin, fixture.root.header.origin, 'Session origin changed')
  for (const key of ['sandbox/mode', 'approval/policy']) {
    const prior = fixture.root.events.findLast(event => event.type === key)
    if (!prior) continue
    const current = log.events.findLast(event => event.type === key)
    const field = key === 'sandbox/mode' ? 'mode' : 'policy'
    const value = z.record(z.string(), z.unknown())
    assert.equal(value.parse(current?.data)[field], value.parse(prior.data)[field], `Changed ${key} on resume`)
  }
  const preset = fixture.root.preset
  assert.equal(log.preset, preset === 'code' ? 'ptc' : preset, 'The saved Agent preset was lost')
  const original = fixture.root.endings
  const repaired = original.length === 0 ? ['interrupted'] : original
  const added = previous ? ['completed', 'completed'] : ['completed']
  assert.deepEqual(log.endings, [...repaired, ...added], 'Unexpected durable turn outcomes')
  assert(log.tools.every(tool => tool.status !== 'pending'), 'The candidate did not close all pending calls')
  assert(assistantText(log) === response, 'The SDK reply was not committed')
  return bytes
}

async function verifyRefusal(paths: Project, fixture: Fixture) {
  const after = await readFiles(paths.root, ['home/sessions'])
  for (const [name, bytes] of fixture.files) {
    if (name.startsWith('home/sessions/')) assert(after.get(name)?.equals(bytes), `Resume refusal changed ${name}`)
  }
  for (const name of after.keys()) {
    assert(fixture.files.has(name) || name.endsWith('/session.lock'), `Resume refusal left an artifact: ${name}`)
  }
}

/**
 * Close the reader once, before inspecting an initial resume failure for partial writes.
 * @param client - one candidate process.
 * @param paths - isolated copy.
 * @param fixture - original files to compare on refusal.
 * @param task - one user prompt and its working directory.
 * @param signal - interrupt an active turn.
 * @returns The final reply committed by the process.
 */
export async function continuation(
  client: Pick<DeepSeekHarness, 'resumeSession' | 'close'>, paths: Project, fixture: Fixture,
  task: { first: boolean; cwd: string; prompt: string }, signal: AbortSignal,
) {
  let opened = false
  try {
    await using _cleanup = { [Symbol.asyncDispose]: () => client.close() }
    const session = await client.resumeSession(fixture.root.header.id)
    opened = true
    assert.equal(session.id, fixture.root.header.id)
    if (task.first) await session.setWorkingDirectory(task.cwd)
    assert.equal(await session.getWorkingDirectory(), task.cwd)
    return await turn(session, task.prompt, signal)
  } catch (error) {
    if (opened || !task.first) throw error
    return failAfter(error, () => verifyRefusal(paths, fixture))
  }
}

function probe(preset: string | undefined): Call | undefined {
  switch (preset) {
    case 'chat': return undefined
    case 'minimal': return { name: 'bash', input: { command: 'cat checkpoint.txt', description: 'Read checkpoint' } }
    case 'code':
    case 'ptc': return { name: 'run_code', input: {
      description: 'Read and inspect the checkpoint', code: "inspect(await tools.read({file_path:'checkpoint.txt'}))",
    } }
    default: return { name: 'read', input: { file_path: 'checkpoint.txt' } }
  }
}

/**
 * Resume a copy, confirm history and append, then cold-resume with a second challenge.
 * @param fixture - verified catalog input.
 * @param live - real provider settings when requested, otherwise use loopback.
 * @param signal - stop before starting another process on interruption.
 */
export async function replay(fixture: Fixture, live: LiveModel | undefined, signal: AbortSignal): Promise<void> {
  const roots = [fixture]
  if (fixture.peer) {
    const path = fixture.peer.path.replace(/^worker\//, 'home/')
    const root = { ...fixture.peer, path }
    const files = new Map(fixture.files)
    if (path !== fixture.peer.path) {
      files.delete(fixture.peer.path)
      assert(!files.has(path), 'Worker and caller share a Session file')
      files.set(path, fixture.files.get(fixture.peer.path)!)
    }
    roots.push({ ...fixture, files, root, code: recordedCode(root), peer: undefined })
  }
  for (const sample of roots) {
    signal.throwIfAborted()
    try {
      await verifyRoot(sample, live, signal)
    } catch (error) {
      if (roots.length === 1) throw error
      throw new Error(`Failed to resume ${sample.root.header.id}`, { cause: error })
    }
  }
}

async function verifyRoot(fixture: Fixture, live: LiveModel | undefined, signal: AbortSignal) {
  await using paths = await workspace()
  const { patch, cwd } = await copyFixture(paths, fixture)
  const checkpoint = 'TIDE-' + randomBytes(5).toString('hex').toUpperCase()
  const proof = randomBytes(16).toString('hex')
  const { preset } = readerSettings(fixture)
  let read: Call | undefined
  if (!live) read = probe(preset)
  if (read) await writeFile(join(cwd, 'checkpoint.txt'), proof, { flag: 'wx' })
  const firstReply = read ? 1 : 0
  let requests = 0
  const respond = (request: Request) => {
    if (fixture.scenario.auto && !request.tools?.length && JSON.stringify(request.messages).includes('ENVIRONMENT')) {
      return JSON.stringify({ risk: 'low', decision: 'allow' })
    }
    const index = requests++
    const code = recall(request, fixture, index === 0 ? undefined : read)
    const user = messages(request, 'user')
    if (read && index === 0) return read
    if (read) {
      const result = user.findLast(part => part.type === 'tool_result')
      assert(result, 'No result for the resumed tool')
      const content = JSON.stringify(result.content)
      assert(!result.is_error && content.includes(proof),
        `The resumed ${read.name} did not read the restored project: ${content.slice(-500)}`)
    }
    if (index === firstReply) return code
    assert.equal(index, firstReply + 1, 'Unexpected request after restart')
    assert(messages(request, 'assistant').some(part => part.type === 'text' && part.text === code),
      'The second process did not see the first reply')
    assert(user.some(part => part.type === 'text' && String(part.text).includes(checkpoint)),
      'The second process did not see the first user follow-up')
    return checkpoint
  }
  await using local = await startIfScripted(!live, respond)
  const first = `Remember the additional checkpoint ${checkpoint}. What was our original project code?`
  const action = read ? 'Read checkpoint.txt before answering.' : 'Do not use tools.'
  let written: Buffer | undefined
  for (const [prompt, expected] of [
    [`${first} ${action} Reply with only the project code.`, fixture.code],
    ['What additional checkpoint did I give you in my last question? Reply with only that checkpoint. Do not use tools.', checkpoint],
  ] as const) {
    signal.throwIfAborted()
    const client = candidate(paths, local ?? live!, patch, fixture)
    const answer = await continuation(client, paths, fixture, { first: !written, cwd, prompt }, signal)
    assert(answer.trim() === expected, 'Unexpected recall answer')
    written = await verifyAppend(paths, fixture, answer, written)
  }
  if (local) assert.equal(requests, firstReply + 2)
}

/**
 * Chat with a disposable copy of one historical Session until EOF.
 * @param fixture - verified catalog input.
 * @param live - explicit credential and its optional endpoint.
 * @param signal - stop the active input loop or turn.
 */
export async function chat(fixture: Fixture, live: LiveModel, signal: AbortSignal): Promise<void> {
  await using paths = await workspace()
  const { patch, cwd } = await copyFixture(paths, fixture)
  await using client = candidate(paths, live, patch, fixture)
  const session = await client.resumeSession(fixture.root.header.id)
  await session.setWorkingDirectory(cwd)
  const lines = createInterface({ input: process.stdin, output: process.stdout, signal })
  try {
    console.log(`Resumed ${session.id}. EOF closes and discards this copy.`)
    if (process.stdin.isTTY) process.stdout.write('> ')
    for await (const input of lines) {
      if (input.trim()) console.log(await turn(session, input, signal))
      if (process.stdin.isTTY) process.stdout.write('> ')
    }
  } finally {
    lines.close()
  }
}
