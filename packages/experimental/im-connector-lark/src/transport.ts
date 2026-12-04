/**
 * The HTTP transport of the Lark connector: form and JSON posts and authorized reads over `ctx.http`, each resolving
 * with the decoded JSON body whatever the HTTP status, because the registration protocol and the OpenAPI both answer
 * their errors in the body.
 */
import type { Http } from '@deepseek-ai/cordis-plugin-http'

/** The platform requests the connector makes. */
export interface LarkTransport {
  /**
   * POST a form or JSON body.
   * @param url - the absolute URL.
   * @param data - a form body, or an object sent as JSON.
   * @param signal - aborts the request.
   * @returns the decoded JSON body.
   * @throws on a transport failure or a body that is not JSON.
   */
  post(url: string, data: URLSearchParams | object, signal: AbortSignal): Promise<unknown>
  /**
   * GET with a tenant access token.
   * @param url - the absolute URL.
   * @param token - the tenant access token.
   * @param signal - aborts the request.
   * @returns the decoded JSON body.
   * @throws on a transport failure or a body that is not JSON.
   */
  get(url: string, token: string, signal: AbortSignal): Promise<unknown>
}

/** Every status is an answer; the body says whether it succeeded. */
const anyStatus = (): boolean => true

/**
 * The transport over one HTTP client.
 * @param http - the client, normally `ctx.http`.
 * @returns the transport.
 */
export function httpTransport(http: Http): LarkTransport {
  return {
    post: (url, data, signal) => http.post(url, data, { signal, responseType: 'json', validateStatus: anyStatus }),
    get: (url, token, signal) => http.get(url, {
      headers: { Authorization: `Bearer ${token}` }, signal, responseType: 'json', validateStatus: anyStatus,
    }),
  }
}
