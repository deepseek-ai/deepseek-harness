/** Authenticated browser bootstrap route; the debugging URL stays on the Host. */

import { inspectorId, type InspectorSourceId } from './bridge/ids.ts'

/** Read the current browser-source connection parameters. */
export const INSPECTOR_BOOTSTRAP_PATH = '/api/experimental-inspector/bootstrap'

/** Document-relative browser route for the authenticated source bootstrap. */
export const INSPECTOR_BOOTSTRAP_ROUTE = INSPECTOR_BOOTSTRAP_PATH.slice(1)

/** Query parameter selecting the Client visible beside Host in one DevTools connection. */
export const INSPECTOR_CLIENT_QUERY = 'clientSourceId'

/** Host-served DevTools frontend the bottom panel and capture links open. */
export const INSPECTOR_DEVTOOLS_PATH = '/inspector/devtools'

/** Document-relative live DevTools entry embedded by the bottom panel; relative so a mounted base path applies. */
export const INSPECTOR_DEVTOOLS_ROUTE = `${INSPECTOR_DEVTOOLS_PATH.slice(1)}/devtools_app.html`

/** Host route that serves one retained capture to the DevTools frontend on the same origin. */
export const INSPECTOR_STALL_PROFILE_PATH = '/inspector/stall-profiles'

/** Worker route that serves one retained capture; the Host proxies it under the Host origin. */
export const WORKER_STALL_PROFILE_PREFIX = '/stall-profiles/'

/** Suffix of one retained capture file. */
export const WORKER_STALL_PROFILE_SUFFIX = '.cpuprofile'

/** Query parameter read by the packaged timeline entry, which loads the capture it names. */
export const INSPECTOR_PROFILE_QUERY = 'dshProfile'

/** `postMessage` type the bottom panel sends its DevTools frame to load one retained capture in place. */
export const INSPECTOR_OPEN_CAPTURE_MESSAGE = 'dsh-inspector:open-capture'

/** Capture-time query parameter; a capture route answers 404 when it names another capture under a reused id. */
export const STALL_CAPTURED_AT_QUERY = 'at'

/**
 * Build the path and query of one retained capture, bound to its capture time.
 * @param prefix - Route prefix ending before the capture file name.
 * @param captureId - Retained capture id scoped to the running Worker.
 * @param capturedAt - Capture time in epoch milliseconds.
 * @returns The capture path with its capture-time query.
 */
export function stallProfilePath(prefix: string, captureId: string, capturedAt: number): string {
  return `${prefix}${captureId}${WORKER_STALL_PROFILE_SUFFIX}?${STALL_CAPTURED_AT_QUERY}=${String(capturedAt)}`
}

/**
 * Build the DevTools address that loads one retained capture.
 * @param appOrigin - Browser origin serving the Inspector frontend, without a trailing slash.
 * @param captureId - Retained capture id scoped to the running Worker.
 * @param capturedAt - Capture time in epoch milliseconds; a restarted Worker reusing the id answers 404.
 * @returns An absolute URL on the frontend origin.
 */
export function stallTimelineUrl(appOrigin: string, captureId: string, capturedAt: number): string {
  const profile = `${appOrigin}${stallProfilePath(`${INSPECTOR_STALL_PROFILE_PATH}/`, captureId, capturedAt)}`
  return `${appOrigin}/${INSPECTOR_DEVTOOLS_ROUTE}?panel=timeline&${INSPECTOR_PROFILE_QUERY}=${encodeURIComponent(profile)}`
}

/**
 * Read an optional Client selection from a DevTools WebSocket URL.
 * @param url - Untrusted upgrade URL.
 * @returns The selected logical Client id, or undefined for all Clients.
 * @throws If the selection is repeated or is not a valid source id.
 */
export function readInspectorClientSelection(url: URL): InspectorSourceId | undefined {
  const values = url.searchParams.getAll(INSPECTOR_CLIENT_QUERY)
  const selected = values[0]
  if (selected === undefined) return undefined
  if (values.length !== 1) throw new Error('Inspector Client selection must occur once')
  return inspectorId<'InspectorSourceId'>(selected, INSPECTOR_CLIENT_QUERY)
}
