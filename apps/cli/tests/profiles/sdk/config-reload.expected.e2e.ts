/** One SDK stdio connection keeps its handshake and Sessions while live configuration reloads change the profile. */
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FiberState } from '@deepseek-ai/cordis'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { expect, it, type TestContext } from 'vitest'
import { z } from 'zod'
import { profileEnvironment } from './fixtures/profile-environment.ts'
import { messagesResponse } from './fixtures/messages-response.ts'

const observer = new URL('./fixtures/fiber-status.mjs', import.meta.url).href
const requestSchema = z.object({ system: z.string(), tools: z.array(z.unknown()) })
const statusSchema = z.object({ name: z.string(), state: z.number() })
const REPLACEMENT_NOTICE = 'The following replaces the earlier instructions from deployment:persona-prefix.'
/** Fiber states as the numbers the observer fixture records. */
const UNLOADING: number = FiberState.UNLOADING
const ACTIVE: number = FiberState.ACTIVE

/** Start the shipped SDK profile with HMR enabled by an invocation patch, a local model endpoint, and a fiber status record. */
async function fixture(test: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'sdk-config-reload-'))
  const requests: z.infer<typeof requestSchema>[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      requests.push(requestSchema.parse(JSON.parse(body)))
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(messagesResponse({ type: 'text', text: 'done' }, 'end_turn'))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('model fixture has no TCP address')
  const statusFile = join(root, 'fiber-status.jsonl')
  await writeFile(statusFile, '')
  const patch = join(root, 'reload.patch.yml')
  await writeFile(patch, JSON.stringify([
    { id: 'hmr', disabled: false },
    { insert: [{ id: 'fiber-status-observer', name: observer, config: { output: statusFile } }] },
  ]))
  const harness = new DeepSeekHarness({
    cwd: root, processCwd: root, dshHome: join(root, 'home'), model: 'deepseek-v4-pro', patches: [patch],
    env: profileEnvironment(root, `http://127.0.0.1:${address.port}`),
  })
  const abort = (): void => { void harness.close() }
  test.signal.addEventListener('abort', abort, { once: true })
  test.onTestFinished(async () => {
    test.signal.removeEventListener('abort', abort)
    try { await harness.close() }
    finally {
      await new Promise<void>((resolve, reject) => server.close((error) => {
        if (error === undefined) resolve()
        else reject(error)
      }))
      await rm(root, { recursive: true, force: true })
    }
  })
  /** Every recorded status change, oldest first. */
  const statuses = async () => (await readFile(statusFile, 'utf8')).split('\n').filter(line => line.length > 0)
    .map(line => statusSchema.parse(JSON.parse(line)))
  return { root, harness, requests, statuses, profilePatch: join(root, 'home/profiles/sdk/cordis.patch.yml') }
}

it('applies a persona edit to a running Session without restarting a plugin', async (test) => {
  const { harness, requests, statuses, profilePatch } = await fixture(test)
  const session = harness.session('persona')
  expect((await session.run('first')).finalResponse).toBe('done')
  const before = (await statuses()).length

  await writeFile(profilePatch, '- id: system-prompt\n  config:\n    personaPrefix: You are a changed agent.\n')

  // Each poll runs another turn on the same connection; the edit has applied once a request carries the new persona.
  await expect.poll(async () => {
    expect((await session.run('next')).finalResponse).toBe('done')
    return requests.at(-1)!.system
  }, { timeout: 30_000, interval: 250 }).toBe(`${requests[0]!.system}\n\n${REPLACEMENT_NOTICE}\n\nYou are a changed agent.`)
  const unloaded = (await statuses()).slice(before).filter(status => status.state === UNLOADING).map(status => status.name)
  for (const name of ['SystemPrompt', 'ToolsService', 'AgentLoop', 'sdk-jsonrpc-server']) expect(unloaded).not.toContain(name)
  expect(requests.at(-1)!.tools).toEqual(requests[0]!.tools)
})

it('keeps the handshake and the Session while a sandbox policy edit reloads the working-directory service', async (test) => {
  const { root, harness, statuses, profilePatch } = await fixture(test)
  const session = harness.session('sandbox')
  expect((await session.run('first')).finalResponse).toBe('done')
  const cwd = await session.getWorkingDirectory()
  const before = (await statuses()).length

  await writeFile(profilePatch, `- id: sandbox-policy\n  config:\n    mode: workspace-write\n    workspaceRoot: ${JSON.stringify(root)}\n`)

  // The edit has applied once the directory service stopped and is active again.
  await expect.poll(async () => {
    const states = (await statuses()).slice(before).filter(status => status.name === 'WorkingDirectoryService').map(status => status.state)
    return states.includes(UNLOADING) && states.at(-1) === ACTIVE
  }, { timeout: 30_000, interval: 100 }).toBe(true)
  const unloaded = (await statuses()).slice(before).filter(status => status.state === UNLOADING).map(status => status.name)
  expect(unloaded).toContain('SandboxPolicyService')
  for (const name of ['AgentLoop', 'sdk-jsonrpc-server']) expect(unloaded).not.toContain(name)
  expect(await session.getWorkingDirectory()).toBe(cwd)
  expect((await session.run('second')).finalResponse).toBe('done')
})

it('applies identity, runtime-context and tool-order edits to a running Session without restarting a plugin', async (test) => {
  const { harness, requests, statuses, profilePatch } = await fixture(test)
  const session = harness.session('switches')
  expect((await session.run('first')).finalResponse).toBe('done')
  const before = (await statuses()).length
  const firstTool = (): unknown => z.object({ name: z.string() }).parse(requests.at(-1)!.tools[0]).name
  expect(firstTool()).not.toBe('read')

  await writeFile(profilePatch, [
    '- id: system-prompt',
    '  config:',
    '    personaPrefix: You are a coding agent powered by the {{model}} model.',
    '    includeHarnessIdentity: false',
    '    includeRuntimeContext: false',
    "    toolOrder: ['read', '<unlisted-tools>']",
    '',
  ].join('\n'))

  // Each poll runs another turn on the same connection; the edit has applied once a request orders the tools anew.
  await expect.poll(async () => {
    expect((await session.run('next')).finalResponse).toBe('done')
    return firstTool()
  }, { timeout: 30_000, interval: 250 }).toBe('read')
  expect(requests.at(-1)!.system).toBe(`${requests[0]!.system}\n\nThe earlier instructions from harness:identity no longer apply.`)
  const unloaded = (await statuses()).slice(before).filter(status => status.state === UNLOADING).map(status => status.name)
  for (const name of ['SystemPrompt', 'ToolsService', 'AgentLoop', 'sdk-jsonrpc-server']) expect(unloaded).not.toContain(name)
})
