/** Packaged `inspector-trace` skill helper against a running Inspector. */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { startInspector, type InspectorHandle } from '../src/host/bridge/controller.ts'
import { TestCdpClient } from './fixtures/cdp-client.host.ts'
import { burnUntilCaptured, TEST_BURN_MS, TEST_STALL_THRESHOLD_MS } from './fixtures/stall-burn.host.ts'

const run = promisify(execFile)
const helper = fileURLToPath(new URL('../skills/inspector-trace/scripts/captures.mjs', import.meta.url))

describe('Inspector capture helper', () => {
  let inspector: InspectorHandle | undefined
  let cdp: TestCdpClient | undefined
  let client: WebSocket | undefined
  let output: string | undefined

  afterEach(async () => {
    client?.terminate()
    client = undefined
    await cdp?.close()
    cdp = undefined
    await inspector?.close()
    inspector = undefined
    if (output !== undefined) await rm(output, { recursive: true, force: true })
    output = undefined
  })

  it('lists Worker and app-origin announcements by id and saves one profile without overwriting', async () => {
    inspector = await startInspector({
      port: 0,
      captureFetch: false,
      stallThresholdMs: TEST_STALL_THRESHOLD_MS,
      stallHeartbeatIntervalMs: 10,
      stallSamplingIntervalUs: 500,
      stallWindowMs: 200,
    })
    const endpoint = inspector.endpoint.httpUrl
    cdp = await TestCdpClient.connect(inspector.endpoint.webSocketDebuggerUrl)
    expect((await cdp.call('Log.enable')).error).toBeUndefined()
    await new Promise(resolve => setTimeout(resolve, 300))
    await burnUntilCaptured(() => { burnBeforeClient(TEST_BURN_MS) }, () => announcements(cdp!).length === 1)

    // An authorized browser Client reports the app origin; later announcements link to the Host timeline entry.
    client = new WebSocket(inspector.endpoint.client.endpoint, inspector.endpoint.client.protocol, { origin: 'http://127.0.0.1:3999' })
    await new Promise<void>((resolve, reject) => {
      client!.once('open', () => { resolve() })
      client!.once('error', reject)
    })
    await new Promise(resolve => setTimeout(resolve, 300))
    await burnUntilCaptured(() => { burnAfterClient(TEST_BURN_MS) }, () => announcements(cdp!).length === 2)
    expect(announcements(cdp)[1]).toContain('http://127.0.0.1:3999/inspector/devtools/devtools_app.html?panel=timeline&dshProfile=')

    const listed = JSON.parse((await run(process.execPath, [helper, 'list', endpoint, '10'])).stdout) as Array<{ id: string; capturedAt: number; profileUrl: string }>
    const origin = new URL(endpoint).origin
    expect(listed.map(record => [record.id, record.profileUrl])).toEqual([
      ['2', expect.stringMatching(new RegExp(`^${origin}/stall-profiles/2\\.cpuprofile\\?at=\\d+$`, 'u'))],
      ['1', expect.stringMatching(new RegExp(`^${origin}/stall-profiles/1\\.cpuprofile\\?at=\\d+$`, 'u'))],
    ])

    output = await mkdtemp(join(tmpdir(), 'inspector-trace-skill-'))
    const file = join(output, 'capture.cpuprofile')
    const capturedAt = String(listed[0]!.capturedAt)
    expect(listed[0]!.profileUrl).toBe(`${origin}/stall-profiles/2.cpuprofile?at=${capturedAt}`)
    // A capture time naming another capture, as after a Worker restart reused the id, saves nothing.
    await expect(run(process.execPath, [helper, 'save', endpoint, '2', file, '1'])).rejects.toMatchObject({
      stderr: 'captures: Capture is not retained; list again.\n',
    })
    expect(JSON.parse((await run(process.execPath, [helper, 'save', endpoint, '2', file, capturedAt])).stdout)).toMatchObject({ id: '2', file })
    const saved = JSON.parse(await readFile(file, 'utf8')) as { nodes: Array<{ callFrame: { functionName: string } }> }
    expect(saved.nodes.map(node => node.callFrame.functionName)).toContain('burnAfterClient')
    await expect(run(process.execPath, [helper, 'save', endpoint, '2', file])).rejects.toMatchObject({
      stderr: 'captures: Output already exists; refusing to overwrite.\n',
    })
    await expect(run(process.execPath, [helper, 'list', 'http://example.com:80/'])).rejects.toMatchObject({
      stderr: 'captures: Endpoint must be the Worker origin http://127.0.0.1:<port>.\n',
    })
    await expect(run(process.execPath, [helper, 'save', endpoint, '999', join(output, 'missing.cpuprofile')])).rejects.toMatchObject({
      stderr: 'captures: Capture is not retained; list again.\n',
    })
  })
})

function announcements(client: TestCdpClient): string[] {
  return client.events
    .filter(event => event.method === 'Log.entryAdded')
    .map(event => String((event.params?.entry as { text?: unknown } | undefined)?.text))
    .filter(text => text.startsWith('Main thread stall'))
}

// Each capture blocks through its own function: V8 omits frames of code optimized before a profile started.
function burnBeforeClient(durationMs: number): void {
  const end = Date.now() + durationMs
  while (Date.now() < end) { /* busy loop under test */ }
}

function burnAfterClient(durationMs: number): void {
  const end = Date.now() + durationMs
  while (Date.now() < end) { /* busy loop under test */ }
}
