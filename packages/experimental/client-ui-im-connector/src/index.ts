/**
 * `@deepseek-ai/dsh-experimental-client-ui-im-connector` Host face: the `imConnector` Remote over `ctx.imConnector`,
 * which the IM bots page uses to list, create, provision, edit, check and remove bots.
 *
 * Contract:
 * - **Secrets stay on the Host.** No method returns a bot secret; `create` and `setSecret` only accept one.
 * - **Failures.** An `ImConnectorError` becomes the Remote failure `imConnector/<code>`; a provisioning run the
 *   platform ends without an application becomes `imConnector/provision-failed` with the platform's error code.
 * - **Dispatch.** An access update that carries `dispatch` keeps the guidance text, output renderer, delivery mode and
 *   tool restrictions of the bot's current dispatcher; one without `dispatch` removes the dispatcher.
 * - **Provisioning.** `provision` streams the platform's notices and finally the stored bot. A platform question is
 *   refused, and cancelling the stream aborts the run.
 * - **Access.** No method names a resource, so a non-owner Peer reaches them only through a `global` grant.
 */
import { addAbortListener } from 'node:events'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { ImSourceDispatchInput } from '@deepseek-ai/dsh-experimental-im'
import { ImConnectorError, type ImBot, type ImBotAccess, type ImBotPatch } from '@deepseek-ai/dsh-experimental-im-connector'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  ImBotAccessView, ImBotCreateRequest, ImBotId, ImBotOptions, ImBotReadinessView, ImBotStateView, ImBotStatus,
  ImBotUpdateRequest, ImBotView, ImConnectorSnapshot, ImProvisionFrame, ImProvisionStart,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Remote of the IM bots page. */
    imConnectorController: ImConnectorController
  }
}

/** Configuration of the bot page's Remote. */
export interface Config {
  /** How often an open bot page reads the bots and their run states again, in milliseconds. */
  refreshIntervalMs: number
}

const STATUS_NAMES: Record<Status, ImBotStatus> = {
  [Status.OFFLINE]: 'offline',
  [Status.ONLINE]: 'online',
  [Status.CONNECT]: 'connect',
  [Status.DISCONNECT]: 'disconnect',
  [Status.RECONNECT]: 'reconnect',
}

/** Serves the IM bots page from `ctx.imConnector`. */
export default class ImConnectorController extends TypertRemoteService {
  static inject = ['imConnector', 'im']

  static Config: z<Config> = z.object({
    refreshIntervalMs: z.natural().min(1000).default(5000)
      .description('How often an open bot page reads the bots and their run states again, in milliseconds.'),
  })

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'imConnectorController', { namespace: 'imConnector' })
  }

  /**
   * Read the registered platforms and every stored bot with its run state.
   * @param signal - request cancellation.
   * @returns the platforms, the bots without their secrets, whether a default dispatcher exists, and the refresh interval.
   */
  @Remote
  snapshot(signal: AbortSignal): ImConnectorSnapshot {
    signal.throwIfAborted()
    const connector = this.ctx.imConnector
    return {
      platforms: connector.platforms(),
      bots: connector.list().map(bot => this.view(bot)),
      defaultDispatch: this.ctx.im.dispatchers.fallback !== undefined,
      refreshIntervalMs: this.config.refreshIntervalMs,
    }
  }

  /**
   * Store a bot from credentials the user already has, and start it when it is enabled.
   * @param request - the bot's fields and secret.
   * @param signal - request cancellation before the bot is stored.
   * @returns the stored bot.
   * @throws `imConnector/configuration` for an empty field, a relative dispatcher directory or refused options,
   *   `imConnector/conflict` for a second bot of the same application, `imConnector/unavailable` for an unregistered
   *   platform.
   */
  @Remote
  async create(request: ImBotCreateRequest, signal: AbortSignal): Promise<ImBotView> {
    signal.throwIfAborted()
    const bot = await connectorCall(this.ctx.imConnector.create({
      platform: request.platform, label: request.label, appId: request.appId, secret: request.secret,
      ...request.options === undefined ? {} : { options: request.options },
      ...request.enabled === undefined ? {} : { enabled: request.enabled },
      access: accessOf(request.access, undefined),
    }))
    return this.view(bot)
  }

  /**
   * Replace fields of one bot. New options restart its adapter; a new label, `enabled` or access does not restart it.
   * @param id - the bot id.
   * @param patch - the fields to replace.
   * @param signal - request cancellation before the update starts.
   * @returns the stored bot.
   * @throws `imConnector/not-found` for an unknown bot, `imConnector/configuration` for an empty label, a relative
   *   dispatcher directory or refused options.
   */
  @Remote
  async update(id: ImBotId, patch: ImBotUpdateRequest, signal: AbortSignal): Promise<ImBotView> {
    signal.throwIfAborted()
    const current = this.ctx.imConnector.get(id)
    if (current === undefined) throw new RemoteError('imConnector/not-found', `No IM connector bot ${id} exists.`, {})
    const next: ImBotPatch = {
      ...patch.label === undefined ? {} : { label: patch.label },
      ...patch.options === undefined ? {} : { options: patch.options },
      ...patch.enabled === undefined ? {} : { enabled: patch.enabled },
      ...patch.access === undefined ? {} : { access: accessOf(patch.access, current.access.dispatch) },
    }
    return this.view(await connectorCall(this.ctx.imConnector.update(id, next)))
  }

  /**
   * Replace the secret of one bot and restart its adapter.
   * @param id - the bot id.
   * @param secret - the new application secret.
   * @param signal - request cancellation before the secret is written.
   * @throws `imConnector/not-found` for an unknown bot, `imConnector/configuration` for an empty secret.
   */
  @Remote
  async setSecret(id: ImBotId, secret: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    await connectorCall(this.ctx.imConnector.setSecret(id, secret))
  }

  /**
   * Stop and delete one bot with its admission rule and secret; the platform application is left as it is.
   * @param id - the bot id.
   * @param signal - request cancellation before the removal starts.
   * @throws `imConnector/not-found` for an unknown bot.
   */
  @Remote
  async removeBot(id: ImBotId, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    await connectorCall(this.ctx.imConnector.remove(id))
  }

  /**
   * Ask the platform whether one bot's application is set up to run it.
   * @param id - the bot id.
   * @param signal - aborts the inspection.
   * @returns `ready`, `incomplete` with the platform's issues, or `unknown` with the reason.
   * @throws `imConnector/not-found` for an unknown bot, `imConnector/unavailable` for an unregistered platform,
   *   `imConnector/configuration` for refused options or a missing secret.
   */
  @Remote
  async check(id: ImBotId, signal: AbortSignal): Promise<ImBotReadinessView> {
    signal.throwIfAborted()
    return await connectorCall(this.ctx.imConnector.check(id, signal))
  }

  /**
   * Create a platform application through the platform's QR code or link, then store and start a bot for it.
   * Yields each notice the platform sends, where a later notice replaces an earlier one, then the stored bot.
   * A question the platform asks is refused, which ends the run with `imConnector/provision-failed` (reason `prompt`).
   * @param request - the bot's fields and whether the scanning user is admitted.
   * @param signal - ends the run; cancelling or leaving the stream aborts it before the bot is stored.
   * @returns notices, then one `created` frame.
   * @throws `imConnector/unavailable` for an unregistered platform or one that cannot create applications,
   *   `imConnector/configuration` for an empty label, a relative dispatcher directory or refused options,
   *   `imConnector/conflict` for an application that already has a bot, `imConnector/provision-failed` when the
   *   platform ends the run without an application.
   */
  @Remote({ mode: 'stream' })
  async* provision(request: ImProvisionStart, signal: AbortSignal): AsyncIterable<ImProvisionFrame> {
    signal.throwIfAborted()
    const access = accessOf(request.access, undefined)
    const run = new AbortController()
    using _listener = addAbortListener(signal, () => { run.abort(signal.reason) })
    const frames: ImProvisionFrame[] = []
    const pending: { wake?: (() => void) | undefined; outcome?: ProvisionOutcome | undefined } = {}
    const settle = (outcome: ProvisionOutcome): void => {
      pending.outcome = outcome
      pending.wake?.()
    }
    const done = this.ctx.imConnector.provision({
      platform: request.platform, label: request.label,
      ...request.options === undefined ? {} : { options: request.options },
      ...request.enabled === undefined ? {} : { enabled: request.enabled },
      access, admitOwner: request.admitOwner, signal: run.signal,
      interaction: {
        notify: (notice) => {
          frames.push({
            kind: 'notice', message: notice.message,
            ...notice.url === undefined ? {} : { url: notice.url },
            ...notice.code === undefined ? {} : { code: notice.code },
          })
          pending.wake?.()
        },
        prompt: () => Promise.reject(new PromptRefused()),
      },
    }).then((bot) => { settle({ ok: true, bot }) }, (error: unknown) => { settle({ ok: false, error }) })
    try {
      while (true) {
        for (let frame = frames.shift(); frame !== undefined; frame = frames.shift()) yield frame
        const { outcome } = pending
        if (outcome !== undefined) {
          if (!outcome.ok) throw provisionFailure(outcome.error, signal)
          yield { kind: 'created', bot: this.view(outcome.bot) }
          return
        }
        await new Promise<void>((resolve) => { pending.wake = resolve })
        pending.wake = undefined
      }
    } finally {
      run.abort(new Error('The provisioning stream ended.'))
      await done
    }
  }

  private view(bot: ImBot): ImBotView {
    const ownerAvatar = bot.owner === undefined ? undefined : this.ctx.imConnector.userAvatar(bot.id, bot.owner)
    return {
      id: bot.id, platform: bot.platform, label: bot.label, appId: bot.appId,
      ...bot.owner === undefined ? {} : { owner: bot.owner },
      ...ownerAvatar === undefined ? {} : { ownerAvatar },
      enabled: bot.enabled, options: optionsView(bot.options), access: accessView(bot.access),
      state: this.stateOf(bot.id), createdAt: bot.createdAt, updatedAt: bot.updatedAt,
    }
  }

  private stateOf(id: ImBotId): ImBotStateView {
    const state = this.ctx.imConnector.state(id)
    if (state.kind !== 'running') return state
    const status = state.status === undefined ? 'unknown' : STATUS_NAMES[state.status]
    return { kind: 'running', status, ...state.avatar === undefined ? {} : { avatar: state.avatar } }
  }
}

/** How the connector's provisioning run ended. */
type ProvisionOutcome = { ok: true; bot: ImBot } | { ok: false; error: unknown }

/** The rejection of a platform question, which the page cannot answer. */
class PromptRefused extends Error {
  readonly code = 'prompt'
  constructor() {
    super('The bot page cannot answer questions during provisioning.')
    this.name = 'PromptRefused'
  }
}

/**
 * Await one connector operation, turning its typed failure into the matching Remote failure.
 * @param operation - the pending connector call.
 * @returns its value.
 */
async function connectorCall<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation
  } catch (error) {
    throw remoteFailure(error)
  }
}

function remoteFailure(error: unknown): unknown {
  if (!(error instanceof ImConnectorError)) return error
  return new RemoteError(`imConnector/${error.code}`, error.message, {}, { cause: error })
}

function provisionFailure(error: unknown, signal: AbortSignal): unknown {
  if (signal.aborted) return signal.reason
  if (error instanceof ImConnectorError) return remoteFailure(error)
  const message = error instanceof Error ? error.message : String(error)
  const reason = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
  return new RemoteError('imConnector/provision-failed', message, reason === undefined ? {} : { reason }, { cause: error })
}

/**
 * Validate the access a page sent and merge its dispatcher over the bot's current one.
 * @throws `imConnector/configuration` for an empty id or dispatcher field, or a relative directory.
 */
function accessOf(view: ImBotAccessView, current: ImSourceDispatchInput | undefined): ImBotAccess {
  if ([...view.chats, ...view.users].some(id => id.trim() === '')) {
    throw new RemoteError('imConnector/configuration', 'Admitted chat and user ids must not be empty.', {})
  }
  const { dispatch } = view
  if (dispatch === undefined) return { chats: view.chats, users: view.users, writable: view.writable }
  if ([dispatch.agentPreset, dispatch.provider, dispatch.model].some(value => value.trim() === '') || !isAbsolute(dispatch.cwd)) {
    throw new RemoteError('imConnector/configuration',
      'A dispatcher requires an agent preset, a provider, a model and an absolute working directory.', {})
  }
  return { chats: view.chats, users: view.users, writable: view.writable, dispatch: { ...current, ...dispatch } }
}

function accessView(access: ImBotAccess): ImBotAccessView {
  const { dispatch } = access
  return {
    chats: access.chats, users: access.users, writable: access.writable,
    ...dispatch === undefined ? {} : {
      dispatch: { agentPreset: dispatch.agentPreset, provider: dispatch.provider, model: dispatch.model, cwd: dispatch.cwd },
    },
  }
}

function optionsView(options: Record<string, unknown>): ImBotOptions {
  const view: ImBotOptions = {}
  for (const [key, value] of Object.entries(options)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') view[key] = value
  }
  return view
}
