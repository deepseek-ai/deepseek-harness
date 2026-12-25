/** Account credential source stand-ins for consumers of `ctx.deepseekAuth`. */
import type { Context } from '@deepseek-ai/cordis'
import type { DeepSeekAuth, DeepSeekAuthSource } from '@deepseek-ai/dsh-deepseek-auth'

/** Token policy and rejection observer of one stand-in. */
export interface AccountSourceOptions {
  /** The token released for a destination; undefined or empty releases nothing, and a throw fails the read. */
  readonly token: (url: string) => string | undefined | Promise<string | undefined>
  /** Observes each rejected token; a throw is contained, as the account service contains storage failures. */
  readonly reject?: (token: string) => void | Promise<void>
  /** The sign-out signal released credentials carry; without one they carry a signal that never aborts. */
  readonly signedOut?: AbortSignal
  /** Optional client identity supplied alongside the fixture token. */
  readonly clientHeaders?: Readonly<Record<string, string>>
  /** Origins of the named deployments the stand-in serves; none when omitted. */
  readonly deployments?: DeepSeekAuthSource['deployments']
}

/**
 * An account source releasing request credentials as the account service does: the token header, the sign-out
 * signal, and an invalidation that reports no failure.
 * @param options - token policy, rejection observer, and sign-out signal.
 * @returns the source to register with `ctx.deepseekAuth`.
 */
export function accountSource(options: AccountSourceOptions): DeepSeekAuthSource {
  const signedOut = options.signedOut ?? new AbortController().signal
  return {
    kind: 'account',
    deployments: options.deployments ?? {},
    async resolve({ endpoint }) {
      const token = await options.token(endpoint)
      if (token === undefined || token.length === 0) return undefined
      const credentialHeaders = { 'x-dsh-auth-token': token }
      return {
        headers: { ...options.clientHeaders, ...credentialHeaders },
        credentialHeaders: options.clientHeaders === undefined ? undefined : credentialHeaders,
        revoked: signedOut,
        reject: async () => {
          try { await options.reject?.(token) }
          catch (_storageFailure) { /* The destination's rejection is the failure to report, as in the service. */ }
        },
      }
    },
  }
}

/**
 * Register an {@link accountSource} for the lifetime of `ctx`: at once when the authentication service is mounted,
 * otherwise in the turn that service mounts, so no consumer runs before the source exists.
 * @param ctx - context whose disposal removes the source.
 * @param options - token policy, rejection observer, and sign-out signal.
 */
export function registerAccountSource(ctx: Context, options: AccountSourceOptions): void {
  const source = accountSource(options)
  const register = (auth: DeepSeekAuth): void => { ctx.effect(() => auth.registerSource(source), 'test: account source') }
  const mounted = ctx.get('deepseekAuth')
  if (mounted !== undefined) { register(mounted); return }
  const stop = ctx.on('internal/service', (name: string, service: DeepSeekAuth | undefined) => {
    if (name !== 'deepseekAuth' || service === undefined) return
    stop()
    register(service)
  })
}
