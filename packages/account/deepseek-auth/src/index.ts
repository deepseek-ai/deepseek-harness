/**
 * Chooses an accepted credential according to billing policy. Bind each credential to its own deployment
 * before releasing request headers.
 * @see [Authorizing a request](../README.md#authorizing-a-request)
 * @module @deepseek-ai/dsh-deepseek-auth
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { credentialRef, credentialRefConfigured, normalizeApiKey, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { ApiKeyRejection } from '@deepseek-ai/dsh-credentials'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import type {
  DeepSeekAuthCandidate, DeepSeekAuthConnection, DeepSeekAuthCredential, DeepSeekAuthKind, DeepSeekAuthRelease,
  DeepSeekAuthRequest, DeepSeekAuthSource, DeepSeekAuthUnresolved, DeepSeekAuthorization,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { deepseekAuth: DeepSeekAuth }
}

/** Base URL of the official DeepSeek API, where `DEEPSEEK_API_KEY` is sent without a connected API-key route. */
const OFFICIAL_BASE_URL = 'https://api.deepseek.com'

/** Credential reference of the official DeepSeek API key. */
const DEEPSEEK_API_KEY = credentialRef('DEEPSEEK_API_KEY')

/**
 * Launch-environment variable naming the DeepSeek deployment the model routes default to. Without a connected account
 * route, its origin receives the account sign-in.
 */
const DEEPSEEK_BASE_URL_ENV = 'DEEPSEEK_BASE_URL'

/** Failure codes of {@link DeepSeekAuthError}. */
export type DeepSeekAuthErrorCode =
  /** A second connection of one kind; one model route plugin owns each kind's deployment. */
  | 'DUPLICATE_CONNECTION'
  /** A second source of one kind; the API-key source is built in, so `api-key` is always taken. */
  | 'DUPLICATE_SOURCE'
  /** The configured API key is blank or cannot travel in an HTTP header. */
  | 'INVALID_CREDENTIAL'
  /** The connection of the kind an operation reached does not resolve. */
  | 'UNRESOLVED_CONNECTION'

/** A DeepSeek authentication failure; `message` never contains a credential. */
export class DeepSeekAuthError extends HarnessError {
  declare readonly code: DeepSeekAuthErrorCode

  /**
   * @param message - what failed and what to change.
   * @param code - the failure class.
   * @param options - the underlying failure.
   */
  constructor(message: string, code: DeepSeekAuthErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    // Consumers quote this name in their own diagnostics, so it does not follow a bundler's class renaming.
    this.name = 'DeepSeekAuthError'
  }
}

/**
 * The diagnostic for a configured API key that cannot be sent. The key never enters the text: `reference` names where to
 * fix it. The Models page is named as the writer it usually is, not as the only one, because the same value can arrive
 * from a hand-edited `.env` or a shell export in a composition that mounts no credentials service.
 * @param reason - why the key cannot be sent.
 * @param owner - settings namespace or plugin name prefixed to the text.
 * @param reference - the credential reference the key was read under.
 * @returns the message of the `INVALID_CREDENTIAL` failure.
 */
function unusableKey(reason: ApiKeyRejection, owner: string, reference: string): string {
  const defect: Record<ApiKeyRejection, string> = {
    empty: `is blank; set ${reference} to the raw key (the web Models page writes it) or export it in the launching`
      + ' environment',
    illegalCharacters: `contains characters no HTTP header can carry; set ${reference} to the raw key alone (the web Models`
      + ' page writes it)',
  }
  return `${owner}: the API key resolved from ${reference} ${defect[reason]}`
}

/** Marks a failure of the launch-environment deployment, apart from a failure of a connected route's settings. */
class DeploymentError extends Error {
  /** @param cause - why the variable's value is no deployment URL. */
  constructor(cause: unknown) { super('unresolved deployment', { cause }) }
}

/** `ctx.deepseekAuth`: the two DeepSeek credential kinds behind one request-authorization operation. */
export class DeepSeekAuth extends Service {
  private readonly connections = new Map<DeepSeekAuthKind, { route: string; connection: () => DeepSeekAuthConnection }>()
  private readonly sources = new Map<DeepSeekAuthKind, DeepSeekAuthSource>()

  /** @param ctx - Host context; the credentials service is read when mounted. */
  constructor(ctx: Context) {
    super(ctx, 'deepseekAuth')
  }

  /**
   * Register the provider of one credential kind. Call it from within `ctx.effect()`. The API-key source is built
   * into this service, so only another kind can be registered. `deepseek-auth/sources-changed` fires after the
   * registration and after its disposal.
   * @param source - the kind it provides, the named deployments it serves, and how it releases a credential.
   * @returns the disposer removing the source.
   * @throws {DeepSeekAuthError} code `DUPLICATE_SOURCE` when the kind already has a source.
   */
  registerSource(source: DeepSeekAuthSource): () => void {
    if (source.kind === 'api-key' || this.sources.has(source.kind)) {
      throw new DeepSeekAuthError(`deepseek-auth: the ${source.kind} source is already registered`, 'DUPLICATE_SOURCE')
    }
    this.sources.set(source.kind, source)
    this.ctx.emit('deepseek-auth/sources-changed')
    return () => {
      this.sources.delete(source.kind)
      this.ctx.emit('deepseek-auth/sources-changed')
    }
  }

  /**
   * Connect the deployment a model route plugin's settings name for one kind. Call it from within `ctx.effect()`.
   * @param kind - the kind the plugin's route bills.
   * @param route - provider route the plugin registers; {@link routeKind} answers `kind` for it while connected.
   * @param connection - reads the plugin's current settings; a throw marks the kind unresolved for that operation.
   * @returns the disposer removing the connection.
   * @throws {DeepSeekAuthError} code `DUPLICATE_CONNECTION` when the kind is already connected.
   */
  connect(kind: DeepSeekAuthKind, route: string, connection: () => DeepSeekAuthConnection): () => void {
    if (this.connections.has(kind)) {
      throw new DeepSeekAuthError(`deepseek-auth: the ${kind} deployment is already connected`, 'DUPLICATE_CONNECTION')
    }
    this.connections.set(kind, { route, connection })
    return () => { this.connections.delete(kind) }
  }

  /**
   * The kind that bills a conversation on one model route.
   * @param route - provider route of a model request; undefined names none.
   * @returns the kind connected under that route, or undefined for a route no plugin connected.
   */
  routeKind(route: string | undefined): DeepSeekAuthKind | undefined {
    for (const [kind, connected] of this.connections) {
      if (connected.route === route) return kind
    }
    return undefined
  }

  /**
   * The kinds one request can authenticate with, in the order its billing tries them, each bound to its destination.
   * Nothing is read from a credential store.
   * @param request - the request.
   * @returns candidates and unresolved kinds, first preferred; empty when the destination accepts no kind the
   *   billing allows, no allowed kind serves an absolute destination, or no allowed kind has a source serving a
   *   named deployment.
   */
  candidates(request: DeepSeekAuthRequest): (DeepSeekAuthCandidate | DeepSeekAuthUnresolved)[] {
    return this.order(request).filter(kind => request.accepts.includes(kind)).flatMap(kind => this.candidate(kind, request))
  }

  /**
   * Release the credential of the first candidate that has one. A later candidate is not read once an earlier one
   * has a credential, fails to read, or does not resolve.
   * @param request - the request.
   * @param signal - cancellation for the lookups.
   * @returns the authorization, or undefined when no candidate has a credential.
   * @throws {DeepSeekAuthError} code `UNRESOLVED_CONNECTION` at an unresolved kind, `INVALID_CREDENTIAL` for an
   *   unusable API key; store failures propagate.
   */
  async authorize(request: DeepSeekAuthRequest, signal?: AbortSignal): Promise<DeepSeekAuthorization | undefined> {
    for (const candidate of this.candidates(request)) {
      if ('unresolved' in candidate) {
        throw new DeepSeekAuthError(
          `deepseek-auth: the ${candidate.kind} ${candidate.unresolved} does not resolve: ${String(candidate.error)}`,
          'UNRESOLVED_CONNECTION', { cause: candidate.error },
        )
      }
      const authorization = await candidate.resolve(signal)
      if (authorization !== undefined) return authorization
    }
    return undefined
  }

  /** The kinds the billing tries, in order, before the destination's accepted kinds narrow them. */
  private order(request: DeepSeekAuthRequest): DeepSeekAuthKind[] {
    const billing = request.billing ?? 'auto'
    if (billing !== 'auto') return [billing]
    switch (this.routeKind(request.route)) {
      // A conversation on the account route falls back to the API key.
      case 'account': return ['account', 'api-key']
      case 'api-key': return ['api-key']
      // Every route no plugin connected, whatever its id, and an operation outside a conversation.
      default: return ['api-key', 'account']
    }
  }

  /**
   * Bind one kind to the request's destination; empty when the kind does not serve an absolute destination or no
   * source of the kind serves a named deployment.
   */
  private candidate(kind: DeepSeekAuthKind, request: DeepSeekAuthRequest): (DeepSeekAuthCandidate | DeepSeekAuthUnresolved)[] {
    const { destination, client } = request
    const ui = client === undefined ? {} : { client }
    if ('deployment' in destination) {
      const origin = this.sources.get(kind)?.deployments[destination.deployment]
      if (origin === undefined) return []
      return [this.sourced(kind, { endpoint: `${origin}${destination.path}`, deployment: destination.deployment, ...ui })]
    }
    let connection: DeepSeekAuthConnection
    try { connection = request.connections?.[kind] ?? this.connections.get(kind)?.connection() ?? this.unconnected(kind) }
    catch (error: unknown) {
      const unresolved = error instanceof DeploymentError ? 'deployment' : 'connection'
      return [{ kind, unresolved, error: error instanceof DeploymentError ? error.cause : error }]
    }
    let endpoint: string
    try {
      const deployment = new URL(connection.baseURL)
      if ('path' in destination) endpoint = `${deployment.origin}${destination.path}`
      else {
        const absolute = new URL(destination.url)
        if (absolute.origin !== deployment.origin || absolute.username !== '' || absolute.password !== '') return []
        endpoint = destination.url
      }
    } catch (error: unknown) { return [{ kind, unresolved: 'connection', error }] }
    return [kind === 'api-key' ? this.apiKey(connection, endpoint, request) : this.sourced(kind, { endpoint, ...ui })]
  }

  /** The connection of a kind no model route plugin connected. */
  private unconnected(kind: DeepSeekAuthKind): DeepSeekAuthConnection {
    if (kind === 'api-key') return { baseURL: OFFICIAL_BASE_URL }
    const configured = launchEnvironmentOf(this.ctx).get(DEEPSEEK_BASE_URL_ENV)?.value
    if (configured === undefined || configured.length === 0) return { baseURL: OFFICIAL_BASE_URL }
    try {
      const url = new URL(configured)
      if (!/^https?:$/u.test(url.protocol) || url.username.length > 0 || url.password.length > 0) {
        throw new Error(`${DEEPSEEK_BASE_URL_ENV} must be an HTTP(S) URL without credentials`)
      }
    } catch (error: unknown) { throw new DeploymentError(error) }
    return { baseURL: configured }
  }

  /** The API key read under the connection's reference, sent in the headers the request names. */
  private apiKey(connection: DeepSeekAuthConnection, endpoint: string, request: DeepSeekAuthRequest): DeepSeekAuthCandidate {
    const { ctx } = this
    const reference = connection.reference ?? DEEPSEEK_API_KEY
    const owner = connection.owner ?? request.consumer
    return {
      kind: 'api-key', endpoint, reference,
      configured: () => credentialRefConfigured(ctx, reference),
      resolve: async (signal) => {
        signal?.throwIfAborted()
        const raw = await resolveCredentialRef(ctx, reference)
        if (raw === undefined) return undefined
        const checked = normalizeApiKey(raw)
        if (!checked.ok) throw new DeepSeekAuthError(unusableKey(checked.reason, owner, reference), 'INVALID_CREDENTIAL')
        const headers: Record<string, string> = {}
        for (const header of request.apiKeyHeaders ?? ['authorization']) {
          headers[header] = header === 'authorization' ? `Bearer ${checked.value}` : checked.value
        }
        return { kind: 'api-key', endpoint, reference, headers }
      },
    }
  }

  /**
   * The credential the registered source of a kind releases for the endpoint. The source is read when the candidate
   * is asked, so a candidate listed before its source registered still resolves; it is absent without a source.
   */
  private sourced(kind: DeepSeekAuthKind, asked: DeepSeekAuthRelease): DeepSeekAuthCandidate {
    const { endpoint } = asked
    const release = (): Promise<DeepSeekAuthCredential | undefined> | undefined => this.sources.get(kind)?.resolve(asked)
    return {
      kind, endpoint,
      configured: async () => (await release()) !== undefined,
      resolve: async (signal) => {
        signal?.throwIfAborted()
        const credential = await release()
        if (credential === undefined) return undefined
        const { headers, credentialHeaders, revoked } = credential
        return { kind, endpoint, headers, credentialHeaders, revoked, reject: () => credential.reject() }
      },
    }
  }
}

export default DeepSeekAuth
