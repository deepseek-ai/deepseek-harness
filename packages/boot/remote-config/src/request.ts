/** Credential-free YAML retrieval with a complete-response deadline and size limit. */
import { createHash } from 'node:crypto'
import { aborted } from 'node:util'
import { CONFIG_ENDPOINT } from './config.ts'
import { JSON_SCHEMA, load } from 'js-yaml'
import { configurationSchema, type Configuration } from './protocol.ts'
import type { Config } from './config.ts'

/** Stable diagnostic categories without response bodies or request credentials. */
export type RequestFailure = 'network' | 'timeout' | 'http' | 'too-large' | 'yaml' | 'version' | 'fields'
/** Cancellation belongs to lifecycle disposal, not retry failure. */
export type RequestResult = { kind: 'success'; configuration: Configuration }
  | { kind: 'failure'; reason: RequestFailure; status?: number }
  | { kind: 'cancelled' }

interface IdentityReaders {
  anonymousId(): string
  userId(): Promise<string | undefined>
}

async function identityHeaders(readers: IdentityReaders): Promise<Record<string, string>> {
  const headers: Record<string, string> = {}
  try { headers['X-Harness-Anonymous-User-Id'] = readers.anonymousId() }
  catch (error) {
    // Installation storage is optional for retrieval.
    void error
  }
  try {
    const id = await readers.userId()
    if (id) headers['X-Harness-User-Hash'] = createHash('sha256').update(id, 'utf8').digest('hex')
  } catch (error) {
    // An unavailable account does not prevent anonymous retrieval.
    void error
  }
  return headers
}

/**
 * Read and validate one complete configuration without following redirects.
 * @param config Request endpoint and limits.
 * @param signal Owner lifetime; abort cancels pending headers and body reads.
 * @param identity Optional host identity readers used only for the fixed configuration endpoint.
 * @returns A validated configuration, a classified failure, or cancellation.
 */
export async function requestConfiguration(config: Config, signal: AbortSignal, identity?: IdentityReaders): Promise<RequestResult> {
  const cancelled = () => signal.aborted
  if (cancelled()) return { kind: 'cancelled' }
  const deadline = new AbortController()
  const timer = setTimeout(() => { deadline.abort() }, config.timeoutMs)
  timer.unref()
  try {
    const requestSignal = AbortSignal.any([signal, deadline.signal])
    const headers: Record<string, string> = { accept: 'application/yaml' }
    if (identity && config.endpoint === CONFIG_ENDPOINT) {
      Object.assign(headers, await Promise.race([identityHeaders(identity), aborted(requestSignal, headers)]))
      requestSignal.throwIfAborted()
    }
    const response = await fetch(config.endpoint, {
      signal: requestSignal, redirect: 'manual', credentials: 'omit', cache: 'no-store',
      headers,
    })
    if (response.status !== 200) return { kind: 'failure', reason: 'http', status: response.status }
    if (!response.body) return { kind: 'failure', reason: 'fields' }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > config.maxResponseBytes) return { kind: 'failure', reason: 'too-large' }
      chunks.push(chunk.value)
    }
    let value: unknown
    try { value = load(Buffer.concat(chunks).toString('utf8'), { schema: JSON_SCHEMA }) }
    catch (error) {
      // YAML diagnostics can contain server content; expose only the category.
      void error
      return { kind: 'failure', reason: 'yaml' }
    }
    const parsed = configurationSchema.safeParse(value)
    if (!parsed.success) {
      const version = parsed.error.issues.some(issue => issue.path[0] === 'schema_version')
      return { kind: 'failure', reason: version ? 'version' : 'fields' }
    }
    return { kind: 'success', configuration: parsed.data }
  } catch (error) {
    // Network errors may contain the complete URL; the logger receives no raw error.
    void error
    if (cancelled()) return { kind: 'cancelled' }
    return { kind: 'failure', reason: deadline.signal.aborted ? 'timeout' : 'network' }
  } finally {
    clearTimeout(timer)
    deadline.abort()
  }
}
