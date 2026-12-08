/** Worker route that serves retained Host stall profiles and the DevTools address that opens one. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { StallProfile, StallProfileFeed } from '../inspection/stall-profiler.ts'
import {
  STALL_CAPTURED_AT_QUERY,
  stallProfilePath,
  stallTimelineUrl,
  WORKER_STALL_PROFILE_PREFIX,
  WORKER_STALL_PROFILE_SUFFIX,
} from '../../shared/web.ts'

/** Serves retained stall profiles to the Host proxy and names the DevTools address that opens them. */
export class StallViewer {
  private appOrigin: string | undefined

  /**
   * @param stalls - Retained captures.
   * @param workerOrigin - Returns the endpoint's `http://host:port` origin once it is bound.
   */
  constructor(readonly stalls: StallProfileFeed, private readonly workerOrigin: () => string) {}

  /**
   * Record the browser origin observed on an authorized Client connection.
   * The Host serves both the DevTools frontend and the proxied capture, so links only work on that origin.
   * @param origin - Untrusted `Origin` header value of one admitted Client upgrade.
   */
  observeAppOrigin(origin: string): void {
    let parsed: URL
    try {
      parsed = new URL(origin)
    } catch {
      // A non-absolute Origin header cannot address the Inspector frontend.
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
    this.appOrigin = parsed.origin
  }

  /**
   * Build the address that opens one stall in the DevTools timeline viewer.
   * @param stall - Retained capture.
   * @returns An absolute URL on the Inspector frontend origin, or the raw capture on this Worker origin
   * until a browser Client has reported that origin.
   */
  url(stall: StallProfile): string {
    const appOrigin = this.appOrigin
    if (appOrigin === undefined) {
      return `${this.workerOrigin()}${stallProfilePath(WORKER_STALL_PROFILE_PREFIX, stall.id, stall.capturedAt)}`
    }
    return stallTimelineUrl(appOrigin, stall.id, stall.capturedAt)
  }

  /**
   * Answer a request for a retained stall profile.
   * @param request - Request owned by the caller's HTTP server.
   * @param response - Response owned by the caller's HTTP server.
   * @returns Whether the path belongs to this route.
   */
  handle(request: IncomingMessage, response: ServerResponse): boolean {
    const url = new URL(request.url ?? '/', 'http://inspector.invalid')
    const pathname = url.pathname
    if (!pathname.startsWith(WORKER_STALL_PROFILE_PREFIX) || !pathname.endsWith(WORKER_STALL_PROFILE_SUFFIX)) {
      return false
    }
    const id = pathname.slice(WORKER_STALL_PROFILE_PREFIX.length, -WORKER_STALL_PROFILE_SUFFIX.length)
    const capturedAt = url.searchParams.get(STALL_CAPTURED_AT_QUERY)
    const stall = this.stalls.retained().find(candidate => candidate.id === id
      && (capturedAt === null || String(candidate.capturedAt) === capturedAt))
    if (stall === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
      return true
    }
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(request.method === 'HEAD' ? undefined : stall.profile)
    return true
  }
}
