/** Continue a physical Session twice through independent processes running the built dsh SDK profile. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { inspectLog, loadCase, putFiles, readFiles, type Log } from './catalog.ts'
import { startModel, type Request } from './model.ts'
import { disableSessionUpload, environment, type Model, turn, workspace } from './workspace.ts'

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
  return message.content.filter(part => part.type === 'text').map(part => part.text).join('')
}

/**
 * Reject empty, substituted or incomplete history before answering a continuation.
 * @param request - actual request from the candidate process.
 * @param original - human code and persisted root log from the old writer.
 * @returns Project code recovered from the historical user input.
 */
export function recall(request: Request, original: Pick<Fixture, 'root' | 'code'>): string {
  const user = messages(request, 'user')
  const assistant = messages(request, 'assistant')
  const text = user.filter(item => item.type === 'text').map(item => item.text).join('\n')
  const code = text.match(/REEF-[A-F0-9]{10}/)?.[0]
  assert(code && code === original.code, 'The model did not receive the old user’s code')
  const last = assistantText(original.root)
  if (last) assert(assistant.some(item => item.type === 'text' && item.text === last), 'Missing old assistant answer')
  for (const part of original.root.summaries.at(-1)?.summary ?? []) {
    assert(text.includes(part.text), 'The model did not receive the compacted history')
  }
  for (const tool of original.root.tools) {
    const call = assistant.find(part => part.type === 'tool_use' && part.id === tool.callId)
    const result = user.find(part => part.type === 'tool_result' && part.tool_use_id === tool.callId)
    if (tool.replaced) {
      assert(!call && !result, `Replayed the compacted call to ${tool.name}`)
      continue
    }
    assert(call?.name === tool.name, `Missing historical call to ${tool.name} (${tool.callId})`)
    assert(result, `Missing historical result for ${tool.name} (${tool.callId})`)
    assert.equal(result.is_error, tool.failed, `Lost outcome for ${tool.name}`)
    const content = block.array().parse(result.content)
    for (const item of tool.content) {
      if (item.type === 'text') assert(content.some(part => part.text === item.text), `Lost text for ${tool.name}`)
      if (item.type === 'image') assert(content.some(part => part.type === 'image'), `Lost image for ${tool.name}`)
    }
  }
  return code
}

async function copyFixture(paths: Project, fixture: Fixture) {
  await putFiles(paths.root, fixture.files)
  const patch = join(paths.root, 'privacy.yml')
  await writeFile(patch, disableSessionUpload)
  const change = fixture.root.events.findLast(row => row.type === 'workspace-root/change')
  if (!change) return { patch, cwd: paths.project }
  const { cwd } = z.object({ cwd: z.string() }).parse(change.data)
  const folder = relative(fixture.root.header.cwd, cwd)
  assert(!folder.split('/').includes('..'), 'The saved working directory is outside the example project')
  return { patch, cwd: join(paths.project, folder) }
}

function candidate(paths: Project, model: Model, patch: string, fixture: Fixture) {
  const withImages = [...fixture.files.keys()].some(name => name.startsWith('home/attachments/'))
  return new DeepSeekHarness({
    dshBin: bin, profile: 'sdk', cwd: paths.project, processCwd: paths.project, dshHome: paths.home,
    ...withImages ? { model: 'deepseek-flash' } : {},
    env: environment(paths, model), patches: [patch], initializeTimeoutMs: 60_000, requestTimeoutMs: 120_000,
  })
}

async function verifyAppend(paths: Project, fixture: Fixture, response: string, previous?: Buffer) {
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
  const path = [...generations.keys()].find(name => name.endsWith(`/session.v${SESSION_FORMAT_VERSION}.jsonl.zstd`))
  assert(path, 'No current generation in the original Session directory')
  const bytes = generations.get(path)!
  if (previous) assert(bytes.length > previous.length && bytes.subarray(0, previous.length).equals(previous),
    'The second resume did not append to the first continuation')
  const log = inspectLog(path, bytes)
  assert.equal(log.header.id, fixture.root.header.id)
  const original = fixture.root.endings
  const repaired = original.length === 0 ? ['interrupted'] : original
  const added = previous ? ['completed', 'completed'] : ['completed']
  assert.deepEqual(log.endings, [...repaired, ...added], 'Unexpected durable turn outcomes')
  assert.equal(assistantText(log), response, 'The SDK reply was not committed')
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
 * Resume a copy, confirm history and append, then cold-resume with a second challenge.
 * @param fixture - verified catalog input.
 * @param apiKey - only supplied for explicit real-provider replay, otherwise use loopback.
 * @returns Resolves after both SDK processes exit and the copy is discarded.
 */
export async function replay(fixture: Fixture, apiKey?: string): Promise<void> {
  const paths = await workspace()
  try {
    const { patch, cwd } = await copyFixture(paths, fixture)
    const checkpoint = 'TIDE-' + randomBytes(5).toString('hex').toUpperCase()
    const proof = randomBytes(16).toString('hex')
    const file = 'checkpoint.txt'
    if (!apiKey) await writeFile(join(cwd, file), proof, { flag: 'wx' })
    const local = apiKey ? undefined : await startModel((request, index) => {
      const code = recall(request, fixture)
      const user = messages(request, 'user')
      if (index === 0) return { name: 'read', input: { file_path: file } }
      assert(user.some(part => part.type === 'tool_result' && JSON.stringify(part.content).includes(proof)),
        'The resumed tool did not read the restored project')
      if (index === 1) return code
      assert.equal(index, 2, 'Unexpected request after restart')
      assert(messages(request, 'assistant').some(part => part.type === 'text' && part.text === code),
        'The second process did not see the first reply')
      const previous = user.find(part => part.type === 'text' && String(part.text).includes(checkpoint))
      assert(previous, 'The second process did not see the first user follow-up')
      return checkpoint
    })
    try {
      const model = local ?? { apiKey: apiKey! }
      const first = `Remember the additional checkpoint ${checkpoint}. What was our original project code?`
      const action = local ? `Read ${file} before answering.` : 'Do not use tools.'
      const id = fixture.root.header.id
      let written: Buffer | undefined
      for (const [prompt, expected] of [
        [`${first} ${action} Reply with only the project code.`, fixture.code],
        ['What additional checkpoint did I give you in my last question? Reply with only that checkpoint. Do not use tools.', checkpoint],
      ] as const) {
        const client = candidate(paths, model, patch, fixture)
        let answer: string
        try {
          const session = await client.resumeSession(id).catch(async (error: unknown) => {
            if (written) throw error
            await client.close()
            try {
              await verifyRefusal(paths, fixture)
            } catch (mutation) {
              throw new AggregateError([error, mutation], 'The candidate changed a refused Session')
            }
            throw error
          })
          assert.equal(session.id, id)
          if (!written) await session.setWorkingDirectory(cwd)
          assert.equal(await session.getWorkingDirectory(), cwd)
          answer = await turn(session, prompt)
          assert.equal(answer.trim(), expected, 'Unexpected recall answer')
        } finally {
          await client.close()
        }
        written = await verifyAppend(paths, fixture, answer, written)
      }
      if (local) assert.equal(local.requests.length, 3)
    } finally {
      await local?.close()
    }
  } finally {
    await paths.dispose()
  }
}

/**
 * Chat with a disposable copy of one historical Session until EOF.
 * @param fixture - verified catalog input.
 * @param apiKey - explicit DeepSeek API credential.
 */
export async function chat(fixture: Fixture, apiKey: string): Promise<void> {
  const paths = await workspace()
  try {
    const { patch, cwd } = await copyFixture(paths, fixture)
    const client = candidate(paths, { apiKey }, patch, fixture)
    try {
      const session = await client.resumeSession(fixture.root.header.id)
      await session.setWorkingDirectory(cwd)
      const lines = createInterface({ input: process.stdin, output: process.stdout })
      try {
        console.log(`Resumed ${session.id}. EOF closes and discards this copy.`)
        if (process.stdin.isTTY) process.stdout.write('> ')
        for await (const input of lines) {
          if (input.trim()) console.log(await turn(session, input))
          if (process.stdin.isTTY) process.stdout.write('> ')
        }
      } finally {
        lines.close()
      }
    } finally {
      await client.close()
    }
  } finally {
    await paths.dispose()
  }
}
