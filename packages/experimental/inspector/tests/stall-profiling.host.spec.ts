/** Host main-thread stall profiles: Console announcements, served capture routes, and capture links. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { startInspector, type InspectorHandle } from '../src/host/bridge/controller.ts'
import { inspectorId } from '../src/shared/identity.ts'
import { StallViewer } from '../src/worker/bridge/stall-http.ts'
import type { StallProfile, StallProfileFeed } from '../src/worker/inspection/stall-profiler.ts'
import { TestCdpClient } from './fixtures/cdp-client.host.ts'
import { burnUntilCaptured, TEST_BURN_MS, TEST_STALL_THRESHOLD_MS } from './fixtures/stall-burn.host.ts'

interface CpuProfile {
  readonly nodes: readonly { readonly callFrame: { readonly functionName: string } }[]
}


describe('stall capture links', () => {
  const stall: StallProfile = {
    id: inspectorId<'StallProfileId'>('7', 'stall profile id'),
    title: 'Main thread stall 300 ms at 00:00:00',
    capturedAt: 1_700_000_000_123,
    durationMs: 300,
    profile: Buffer.from('{}'),
  }
  const feed: StallProfileFeed = { retained: () => [stall], subscribe: () => () => {} }

  it('links to the Worker capture until a browser origin is observed, then to the DevTools timeline', () => {
    const viewer = new StallViewer(feed, () => 'http://127.0.0.1:4321')
    expect(viewer.url(stall)).toBe('http://127.0.0.1:4321/stall-profiles/7.cpuprofile?at=1700000000123')
    for (const origin of ['not a url', 'ftp://frontend.invalid', 'file:///tmp/entry.html']) {
      viewer.observeAppOrigin(origin)
      expect(viewer.url(stall)).toBe('http://127.0.0.1:4321/stall-profiles/7.cpuprofile?at=1700000000123')
    }
    viewer.observeAppOrigin('http://127.0.0.1:9999')
    expect(viewer.url(stall)).toBe(
      'http://127.0.0.1:9999/inspector/devtools/devtools_app.html?panel=timeline'
      + '&dshProfile=http%3A%2F%2F127.0.0.1%3A9999%2Finspector%2Fstall-profiles%2F7.cpuprofile%3Fat%3D1700000000123',
    )
    viewer.observeAppOrigin('https://frontend.example')
    expect(new URL(viewer.url(stall)).origin).toBe('https://frontend.example')
  })
})

describe('experimental Inspector stall profiling', () => {
  let inspector: InspectorHandle | undefined
  let cdp: TestCdpClient | undefined
  let secondCdp: TestCdpClient | undefined

  afterEach(async () => {
    await cdp?.close()
    cdp = undefined
    await secondCdp?.close()
    secondCdp = undefined
    await inspector?.close()
    inspector = undefined
  })

  it('announces each Host stall in the Console with a link to its served CPU profile', async () => {
    inspector = await startInspector({
      port: 0,
      captureFetch: false,
      stallThresholdMs: TEST_STALL_THRESHOLD_MS,
      stallHeartbeatIntervalMs: 10,
      stallSamplingIntervalUs: 500,
      stallWindowMs: 200,
    })
    cdp = await TestCdpClient.connect(inspector.endpoint.webSocketDebuggerUrl)
    expect((await cdp.call('Log.enable')).error).toBeUndefined()
    expect((await cdp.call('Profiler.enable')).error).toBeUndefined()
    expect((await cdp.call('Debugger.enable')).error).toBeUndefined()
    await new Promise(resolve => setTimeout(resolve, 500))
    // Enabling Debugger can itself block the Host past the threshold, so the burn's capture is found by its frame.
    let text: string | undefined
    await burnUntilCaptured(() => { burnUntilRecovered(TEST_BURN_MS) }, async () => {
      for (const candidate of announcementTexts(cdp!)) {
        if (profileFunctions(await fetchProfile(candidate)).includes('burnUntilRecovered')) text = candidate
      }
      return text !== undefined
    })
    expect(text).toMatch(/^Main thread stall \d+ ms at \d\d:\d\d:\d\d; open the CPU profile: /)

    const profileUrl = new URL(/http:\S+/.exec(text!)![0])
    expect(profileUrl.origin).toBe(new URL(inspector.endpoint.httpUrl).origin)
    expect(profileUrl.pathname).toMatch(/^\/stall-profiles\/\d+\.cpuprofile$/)
    const served = await fetch(profileUrl)
    expect(served.status).toBe(200)
    expect(served.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(profileFunctions(await served.json() as CpuProfile)).toContain('burnUntilRecovered')
    const probed = await fetch(profileUrl, { method: 'HEAD' })
    expect(probed.status).toBe(200)
    expect(await probed.text()).toBe('')
    expect((await fetch(new URL('/stall-profiles/999.cpuprofile', inspector.endpoint.httpUrl))).status).toBe(404)
    expect(cdp.events.filter(event => String(event.params?.title).startsWith('dsh-inspector-stall-rotation'))).toEqual([])
    // Rotations run as main-thread scripts; the Host Sources catalog omits them.
    expect(cdp.events.some(event => event.method === 'Debugger.scriptParsed')).toBe(true)
    expect(cdp.events.filter(event => event.method === 'Debugger.scriptParsed'
      && event.params?.url === 'dsh-inspector-stall-rotation')).toEqual([])

    secondCdp = await TestCdpClient.connect(inspector.endpoint.webSocketDebuggerUrl)
    expect((await secondCdp.call('Log.enable')).error).toBeUndefined()
    await vi.waitFor(() => { expect(announcementTexts(secondCdp!)).toContain(text) }, { timeout: 5_000 })
  })

  it('rejects stall limits outside their documented bounds', async () => {
    await expect(startInspector({ port: 0, maxStallProfiles: 21 })).rejects.toMatchObject({
      name: 'InspectorError', code: 'INSPECTOR_INVALID_CONFIG', message: 'inspector: maxStallProfiles must not exceed 20',
    })
    await expect(startInspector({ port: 0, stallThresholdMs: 50, stallHeartbeatIntervalMs: 50 })).rejects.toMatchObject({
      name: 'InspectorError', code: 'INSPECTOR_INVALID_CONFIG',
      message: 'inspector: stallHeartbeatIntervalMs must be smaller than stallThresholdMs',
    })
  })

  it('announces a stall that outlasts stallMaxCaptureMs while the Host is still blocked', async () => {
    inspector = await startInspector({
      port: 0,
      captureFetch: false,
      stallThresholdMs: TEST_STALL_THRESHOLD_MS,
      stallHeartbeatIntervalMs: 10,
      stallMaxCaptureMs: 300,
    })
    cdp = await TestCdpClient.connect(inspector.endpoint.webSocketDebuggerUrl)
    expect((await cdp.call('Log.enable')).error).toBeUndefined()
    // A pause of the Host itself can be announced first; the capture under test is the one taken during the burn.
    const ongoing = (): string | undefined => announcementTexts(cdp!).find(candidate => candidate.includes('(still stalled)'))
    await burnUntilCaptured(() => { burnWhileCapturing(1_000) }, () => ongoing() !== undefined)
    const text = ongoing()
    expect(text).toMatch(/^Main thread stall \d+ ms \(still stalled\) at /)
    expect(Number(/stall (\d+) ms/.exec(text!)?.[1])).toBeLessThan(900)
    expect(profileFunctions(await fetchProfile(text!))).toContain('burnWhileCapturing')
  })
})

// Each test blocks through its own function: V8 omits frames of code optimized before the profiler started, which
// includes code optimized under a previous test's Inspector.
function burnUntilRecovered(durationMs: number): void {
  const end = Date.now() + durationMs
  while (Date.now() < end) { /* busy loop under test */ }
}

function burnWhileCapturing(durationMs: number): void {
  const end = Date.now() + durationMs
  while (Date.now() < end) { /* busy loop under test */ }
}

function announcementTexts(client: TestCdpClient): string[] {
  return client.events
    .filter(event => event.method === 'Log.entryAdded')
    .map(event => String((event.params?.entry as { text?: unknown } | undefined)?.text))
    .filter(text => text.startsWith('Main thread stall'))
}

async function fetchProfile(announcement: string): Promise<CpuProfile> {
  return await (await fetch(new URL(/http:\S+/.exec(announcement)![0]))).json() as CpuProfile
}

function profileFunctions(profile: CpuProfile): string[] {
  return profile.nodes.map(node => node.callFrame.functionName)
}
