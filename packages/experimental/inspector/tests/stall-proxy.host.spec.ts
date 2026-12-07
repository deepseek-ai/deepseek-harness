/** Host capture route against a real Worker: one retained stall served under the frontend origin. */

import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, Config, inject, name } from '../src/index.ts'
import type { StallProfileSummary } from '../src/shared/stalls.ts'
import { INSPECTOR_STALL_PROFILE_PATH } from '../src/shared/web.ts'
import { dispatchHttp } from './fixtures/web-carrier.ts'
import { burnUntilCaptured, TEST_BURN_MS, TEST_STALL_THRESHOLD_MS } from './fixtures/stall-burn.host.ts'

describe('experimental Inspector Host capture route', () => {
  let context: Context | undefined

  afterEach(async () => {
    await context?.fiber.dispose()
    context = undefined
    vi.restoreAllMocks()
  })

  it('proxies one retained capture from the Worker origin under the frontend origin', async () => {
    context = new Context()
    const registrations: WebRoute[] = []
    const routes: Pick<WebServer, 'register' | 'registerUpgrade'> = {
      register: (route: WebRoute) => { registrations.push(route); return () => {} },
      registerUpgrade: () => () => {},
    }
    context.provide('webServer', routes as WebServer)
    await context.plugin(Connection).await()
    const connection = context.connection
    let authenticated = true
    connection.authentication.register({ authenticate: () => authenticated ? connection.browserPeer : undefined })
    await context.plugin(SkillRegistry).await()
    const fiber = context.plugin(
      { name, inject: [...inject], Config, apply },
      {
        port: 0, stallThresholdMs: TEST_STALL_THRESHOLD_MS, stallHeartbeatIntervalMs: 10, stallSamplingIntervalUs: 500,
        stallWindowMs: 200,
      },
    )
    await fiber.await()
    await vi.waitFor(async () => { expect(await context!.skills.get('inspector-trace')).toBeDefined() })
    const route = registrations.find(candidate => candidate.path === INSPECTOR_STALL_PROFILE_PATH)!
    const server = createServer((request, response) => { void dispatchHttp(context!, route, request, response) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    onTestFinished(() => new Promise<void>((resolve) => { server.close(() => { resolve() }) }))
    const serve = (path: string, method = 'GET') => new Promise<{ status: number; body: string; type: string | undefined }>((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method }, (answer) => {
        const chunks: Buffer[] = []
        answer.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        answer.on('end', () => {
          resolve({ status: answer.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), type: answer.headers['content-type'] })
        })
      })
      request.on('error', reject)
      request.end()
    })

    await new Promise(resolve => setTimeout(resolve, 300))
    // The proxy reads the Worker over node:http, so fetch capture never records the Inspector's own reads.
    const fetchCalls = vi.spyOn(globalThis, 'fetch')
    // Starting the Inspector can itself block the Host past the threshold, so the burn's capture is found by its frame.
    let capture: StallProfileSummary | undefined
    let served: Awaited<ReturnType<typeof serve>> | undefined
    await burnUntilCaptured(burnForProxy, async () => {
      for (const candidate of await context!.inspector.stalls.list()) {
        const answer = await serve(`${INSPECTOR_STALL_PROFILE_PATH}/${candidate.id}.cpuprofile?at=${String(candidate.capturedAt)}`)
        const profile = JSON.parse(answer.body) as { nodes: Array<{ callFrame: { functionName: string } }> }
        if (!profile.nodes.some(node => node.callFrame.functionName === 'burnForProxy')) continue
        capture = candidate
        served = answer
      }
      return capture !== undefined
    })
    expect(served).toMatchObject({ status: 200, type: 'application/json; charset=utf-8' })
    expect(await serve(`${INSPECTOR_STALL_PROFILE_PATH}/${capture!.id}.cpuprofile`, 'HEAD')).toMatchObject({ status: 200, body: '' })
    expect(fetchCalls).not.toHaveBeenCalled()

    // A link naming another capture time, such as one issued by an earlier Worker under the same id, is not served.
    expect(await serve(`${INSPECTOR_STALL_PROFILE_PATH}/${capture!.id}.cpuprofile?at=1`)).toMatchObject({ status: 404 })
    expect(await serve(`${INSPECTOR_STALL_PROFILE_PATH}/999.cpuprofile`)).toMatchObject({ status: 404 })
    authenticated = false
    expect(await serve(`${INSPECTOR_STALL_PROFILE_PATH}/1.cpuprofile`)).toMatchObject({ status: 401 })
    await fiber.dispose()
    expect(await context.skills.get('inspector-trace')).toBeUndefined()
  })
})

// The capture's profile identifies this busy loop by name; V8 omits frames of code optimized before a profile started.
function burnForProxy(): void {
  const end = Date.now() + TEST_BURN_MS
  while (Date.now() < end) { /* busy loop under test */ }
}
