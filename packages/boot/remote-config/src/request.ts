/** Credential-free YAML retrieval with a complete-response deadline and size limit. */
import { JSON_SCHEMA, load } from 'js-yaml'
import { configurationSchema, type Configuration } from './protocol.ts'
import type { Config } from './config.ts'

/** Stable diagnostic categories without response bodies or request credentials. */
export type RequestFailure = 'network' | 'timeout' | 'http' | 'too-large' | 'yaml' | 'version' | 'fields'
/** Cancellation belongs to lifecycle disposal, not retry failure. */
export type RequestResult = { kind: 'success'; configuration: Configuration }
  | { kind: 'failure'; reason: RequestFailure; status?: number }
  | { kind: 'cancelled' }

/**
 * Read and validate one complete configuration without following redirects.
 * @param config Request endpoint and limits.
 * @param signal Owner lifetime; abort cancels pending headers and body reads.
 * @returns A validated configuration, a classified failure, or cancellation.
 */
export async function requestConfiguration(config: Config, signal: AbortSignal): Promise<RequestResult> {
  const cancelled = () => signal.aborted
  if (cancelled()) return { kind: 'cancelled' }
  const deadline = new AbortController()
  const timer = setTimeout(() => { deadline.abort() }, config.timeoutMs)
  timer.unref()
  try {
    const response = await fetch(config.endpoint, {
      signal: AbortSignal.any([signal, deadline.signal]), redirect: 'manual', credentials: 'omit', cache: 'no-store',
      headers: { accept: 'application/yaml' },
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
