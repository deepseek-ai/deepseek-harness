/** A Loader-composed issuer registers the device behind its own authenticated requests. */
import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import type { DeviceId, DeviceLifecycleEvent } from '@deepseek-ai/dsh-device-hub/types'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { expect, it, onTestFinished } from 'vitest'
import DeviceHub from '../src/index.ts'

declare module '@deepseek-ai/dsh-device-hub/types' {
  interface DeviceKindMap {
    sensor: true
  }
}

it('binds the Bearer issuer’s Peer to its sensor and withdraws the binding on issuer unload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-device-hub-issuer-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  })
  const token = randomUUID()
  const id = brandString<DeviceId>(randomUUID())
  const issuer = {
    inject: ['connection', 'connection.authentication', 'deviceHub'],
    apply(scope: Context) {
      let peer: Connection.PeerScope | undefined
      scope.connection.authentication.register({
        authenticate(request) {
          const authorization = request.headers instanceof Headers
            ? request.headers.get('authorization') : request.headers.authorization
          if (authorization !== `Bearer ${token}`) return undefined
          if (peer === undefined) {
            peer = scope.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
            scope.deviceHub.bind(peer, { id, kind: 'sensor', secure: false })
          }
          return peer
        },
      })
    },
  }
  // Include persists the issuer's disabled state when its fiber unloads.
  await copyFile(new URL('./fixtures/issuer.cordis.yml', import.meta.url), join(root, 'cordis.yml'))
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, webserver: WebServer, connection: Connection, hub: DeviceHub, issuer })
  await ctx.loader.create({ name: 'cordis:include', config: { path: 'cordis.yml' } })
  await ctx.loader.await()

  const events: DeviceLifecycleEvent[] = []
  ctx.deviceHub.observeLifecycle((event) => { events.push(event) })
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/device',
    resource: async (_request, peer) => Response.json(peer && { peerId: peer.id, device: ctx.deviceHub.lookup(peer) }),
  }))
  const endpoint = new URL('/device', ctx.webServer.getOrigin())
  const headers = { authorization: `Bearer ${token}` }
  expect((await fetch(endpoint)).status).toBe(401)
  expect(ctx.deviceHub.get(id)).toBeUndefined()

  const response = await fetch(endpoint, { headers })
  expect(response.status).toBe(200)
  const admission = ctx.connection.authentication.authenticate({ headers: new Headers(headers) })
  if ('rejection' in admission) throw new Error('The sensor credential was refused')
  expect(await response.json()).toMatchObject({ peerId: admission.peer.id, device: { id, kind: 'sensor' } })
  expect(events).toContainEqual({ type: 'bound', peerId: admission.peer.id, deviceId: id })

  const entry = [...ctx.loader.entries()].find(item => item.options.id === 'issuer')
  if (!entry?.fiber) throw new Error('The sensor issuer did not activate')
  await entry.fiber.dispose()
  expect(admission.peer.signal.aborted).toBe(true)
  expect(ctx.deviceHub.lookup(admission.peer)).toBeUndefined()
  expect(events).toContainEqual({ type: 'unbound', peerId: admission.peer.id, deviceId: id })
  expect((await fetch(endpoint, { headers })).status).toBe(401)
})
