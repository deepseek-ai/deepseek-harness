/** Browser presence and the read-only device directory. */
import type { Context } from '@deepseek-ai/cordis'
import deviceHubRemote from '@deepseek-ai/dsh-device-hub/remote'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { followBrowserDetails } from './browser-details.ts'
import { browserProfileKey } from './browser-profile.ts'
import { deviceResource } from './device-resource.ts'
import { followPresence } from './presence.ts'

export type { DeviceList } from './device-resource.ts'

/** The Host's current request for device evidence on this authenticated connection. */
export interface DeviceRecognitionRequest {
  /** Name of the selected recognizer. Collectors handle only their own source. */
  readonly source: string
  /** Aborted when the source changes, access is withdrawn, or this connection ends. */
  readonly signal: AbortSignal
  /**
   * Submit evidence to the recognizer on the connection that requested it.
   * @param evidence - data understood and verified by this source's Host recognizer.
   * @returns once the Host has processed the report.
   * @throws if the request ended or the Host rejected the report.
   */
  report(evidence: JsonValue): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Available while the Host requests evidence and the current Peer can submit it. */
    deviceRecognition: DeviceRecognitionRequest
  }
}

/** Client services required to track this browser and expose the device directory. */
export const inject = ['connection', 'remote', 'remoteAccess', 'resources']

async function* openPresence(ctx: Context, signal: AbortSignal) {
  const remote = ctx.remote.deviceHub
  let withdraw: (() => void) | undefined
  let stopBrowserDetails: (() => Promise<void>) | undefined
  try {
    for await (const frame of remote.presence(signal)) {
      withdraw?.()
      withdraw = undefined
      stopBrowserDetails ??= followBrowserDetails(ctx, signal)
      yield frame
      const source = frame.recognition
      if (source === null || signal.aborted) continue
      withdraw = ctx.remoteAccess.whenAccess('deviceHub/reportRecognition', function* () {
        const access = new AbortController()
        const collecting = AbortSignal.any([signal, access.signal])
        yield ctx.provide('deviceRecognition', {
          source, signal: collecting,
          async report(evidence) {
            collecting.throwIfAborted()
            const result = await remote.reportRecognition(source, evidence, collecting)
            if (!result.ok) throw result.error
          },
        } satisfies DeviceRecognitionRequest)
        yield () => { access.abort() }
      })
    }
  } finally {
    withdraw?.()
    await stopBrowserDetails?.()
  }
}

/**
 * Mount the generated Remote and register each feature for its access-grant lifetime.
 * @param ctx - browser context with an authenticated connection and resource registry.
 * @returns after the generated Remote namespace is mounted.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(deviceHubRemote)
  ctx.inject(['remote.deviceHub'], (scope) => {
    const remote = scope.remote.deviceHub
    const connection = scope.get('connection') as ConnectionHandle
    if (connection.interactions === 'answer') {
      scope.inject(['deviceRecognition'], async (collector) => {
        const request = collector.deviceRecognition
        if (request.source !== 'browser-profile') return
        try {
          const key = await browserProfileKey(request.signal)
          if (key !== null && !request.signal.aborted) await request.report(key)
        } catch (error) {
          if (!request.signal.aborted) collector.logger.warn('Browser profile recognition failed: %s', error)
        }
      })
      scope.remoteAccess.whenAccess('deviceHub/presence', function* () {
        const presence = followPresence(
          options => scope.remote.$stream(options),
          signal => openPresence(scope, signal),
          (error) => { scope.logger.warn('Device presence stopped until the next connection: %s', error) },
        )
        yield () => presence.dispose()
        yield scope.on('connection/reset', presence.connected)
      })
    }
    scope.remoteAccess.whenAccess('deviceHub/list', function* () {
      const directory = deviceResource(remote)
      yield scope.resources.register(directory.provider)
      yield scope.on('connection/reset', directory.refresh)
    })
  })
}
