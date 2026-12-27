/**
 * Live reload in the shipped `sdk-preset` profile, which runs it as the Web app does, on one stdio connection: a
 * bundle the model enables through `plugin_manager` reaches the running Session, and an edit of a preset declaration
 * in the profile patch reaches Sessions created afterwards while a running Session keeps its composition. A bundle
 * that orders the tools applies to the turn that installs it. The `sdk` profile keeps a plugin change pending until
 * restart (plugin-manager.expected.e2e.ts).
 */
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEntryYaml, stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { expect, it, type TestContext } from 'vitest'
import { z } from 'zod'
import { profileEnvironment } from './fixtures/profile-environment.ts'
import { messagesResponse } from './fixtures/messages-response.ts'

const SEARCH_BUNDLE = '@deepseek-ai/dsh-experimental-session-search'
const standardPreset = fileURLToPath(new URL('../../../../../packages/bundle/sdk-preset/presets/standard.patch.yml', import.meta.url))
const requestSchema = z.looseObject({ tools: z.array(z.looseObject({ name: z.string() })), messages: z.unknown() })

interface Row { id?: string; disabled?: unknown; config?: unknown }

/**
 * Start the shipped profile against a local model endpoint.
 * @param test - owning test, whose end closes the connection and the endpoint.
 * @param reply - the content block and stop reason answering the request with the given 1-based number.
 */
async function fixture(test: TestContext, reply: (request: number) => Parameters<typeof messagesResponse>) {
  const root = await mkdtemp(join(tmpdir(), 'sdk-preset-live-reload-'))
  const requests: z.infer<typeof requestSchema>[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      requests.push(requestSchema.parse(JSON.parse(body)))
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(messagesResponse(...reply(requests.length)))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('model fixture has no TCP address')
  // The direct tool calls and declaration order assertions exercise the native tool registry.
  const patch = join(root, 'legacy.patch.yml')
  await writeFile(patch, stringifyEntryYaml([{ id: 'agent-preset-registry', config: { default: 'standard' } }]))
  const harness = new DeepSeekHarness({
    cwd: root, processCwd: root, dshHome: join(root, 'home'), model: 'deepseek-v4-pro', profile: 'sdk-preset',
    patches: [patch],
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
  return {
    harness, root, requests, profile: join(root, 'home/profiles/sdk-preset'),
    /** Tool names the request with the given 0-based index, or the latest one, offers. */
    advertised: (index = -1): string[] => requests.at(index)!.tools.map(tool => tool.name),
  }
}

it('applies a bundle the model enables to the running Session', async (test) => {
  const { harness, requests, profile, advertised } = await fixture(test, request => request === 1
    ? [{ type: 'tool_use', id: 'enable-search', name: 'plugin_manager', input: { action: 'set_bundle', target: SEARCH_BUNDLE, enabled: true } }, 'tool_use']
    : [{ type: 'text', text: 'done' }, 'end_turn'])
  const session = harness.session('live-plugins')
  expect((await session.run('Enable session search')).finalResponse).toBe('done')
  expect(requests).toHaveLength(2)
  expect(advertised(0)).toContain('plugin_manager')
  expect(advertised(0)).not.toContain('session_search')
  const result = JSON.stringify(requests[1]!.messages)
  expect(result).toContain('applied')
  expect(result).not.toContain('restart-required')
  // The step after the tool call already offers the bundle's tool.
  expect(advertised(1)).toContain('session_search')
  expect((await session.run('Continue on the same connection')).finalResponse).toBe('done')
  expect(advertised()).toContain('session_search')
  expect(await readFile(join(profile, 'package.json'), 'utf8')).toContain(SEARCH_BUNDLE)
})

it('applies a preset edit to Sessions created afterwards and keeps a running Session composed', async (test) => {
  const { harness, profile, advertised } = await fixture(test, () => [{ type: 'text', text: 'done' }, 'end_turn'])
  const running = harness.session('running')
  expect((await running.run('first')).finalResponse).toBe('done')
  expect(advertised()).toContain('web_fetch')

  // A patch replaces the declaration row's whole `config`, so it restates the shipped child list with one row switched off.
  const [{ insert: [declaration] }] = parseEntryYaml(await readFile(standardPreset, 'utf8')) as [{ insert: [Row & { config: { plugins: Row[] } }] }]
  const plugins = declaration.config.plugins.map(row => row.id === 'tool-web' ? { ...row, disabled: true } : row)
  expect(plugins).not.toEqual(declaration.config.plugins)
  await writeFile(join(profile, 'cordis.patch.yml'), stringifyEntryYaml([{ id: declaration.id, config: { ...declaration.config, plugins } }]))

  // Each poll opens another Session on the same connection; the edit has applied once one composes without the row.
  let created = 0
  await expect.poll(async () => {
    expect((await harness.session(`created-${String(++created)}`).run('first')).finalResponse).toBe('done')
    return advertised().includes('web_fetch')
  }, { timeout: 30_000, interval: 250 }).toBe(false)
  expect(advertised()).toContain('bash')
  expect((await running.run('second')).finalResponse).toBe('done')
  expect(advertised()).toContain('web_fetch')
})

it('applies a bundle that orders the tools from the next step of the turn that installs it', async (test) => {
  let bundle = ''
  const { harness, root, requests, advertised } = await fixture(test, request => request === 1
    ? [{ type: 'tool_use', id: 'install-order', name: 'plugin_manager', input: { action: 'install_bundle', target: bundle } }, 'tool_use']
    : [{ type: 'text', text: 'done' }, 'end_turn'])
  // A configuration-only bundle that puts `read` first among the tools a model is offered.
  bundle = join(root, 'order-bundle')
  await mkdir(bundle)
  await writeFile(join(bundle, 'package.json'), JSON.stringify({
    name: 'order-bundle', version: '1.0.0', type: 'module', dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  await writeFile(join(bundle, 'cordis.patch.yml'), stringifyEntryYaml([{ id: 'system-prompt', config: {
    personaPrefix: 'You are a coding agent powered by the {{model}} model.', toolOrder: ['read', '<unlisted-tools>'],
  } }]))

  const session = harness.session('installer')
  expect((await session.run('Install the bundle')).finalResponse).toBe('done')
  expect(requests).toHaveLength(2)
  const result = JSON.stringify(requests[1]!.messages)
  expect(result).toContain('applied')
  expect(result).not.toContain('restart-required')
  expect(advertised(0)[0]).not.toBe('read')
  // The tool order is read at each assembly, so the Session that installed the bundle keeps running with it.
  expect(advertised(1)[0]).toBe('read')
  expect((await session.run('Continue on the same connection')).finalResponse).toBe('done')
  expect(advertised()[0]).toBe('read')
})
