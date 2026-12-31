/**
 * Public types of `@deepseek-ai/dsh-im-connector`: bot records, platform registrations and bot states.
 * Runtime code lives in `index.ts`.
 */
import type { Component } from '@deepseek-ai/cordis'
import type { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { AuthorizationNotice, AuthorizationPrompt } from '@deepseek-ai/dsh-authorization/types'
import type { ImSourceDispatchInput } from '@deepseek-ai/dsh-im'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type z from '@deepseek-ai/schemastery'

/** Local id of one connector bot (`bot-<hex>`); independent of the platform application id. */
export type ImBotId = Branded<'ImBotId'>

/**
 * Which chats and senders of a bot the IM host admits, and where their messages go. The connector provides it to
 * `ctx.im.sources` as the bot's admission rule.
 */
export interface ImBotAccess {
  /** Admitted platform chat ids; empty admits every chat that reaches the bot. */
  chats: string[]
  /** Admitted sender user ids; empty admits every sender. */
  users: string[]
  /** Hosted sessions may publish into the admitted chats. */
  writable: boolean
  /** The dispatcher session of the bot's messages; absent, they are ignored. */
  dispatch?: ImSourceDispatchInput | undefined
}

/** One stored bot. Its secret is a credential record, never part of this value. */
export interface ImBot {
  id: ImBotId
  /** Id of the platform registration that runs it, e.g. `lark` or `qq`. */
  platform: string
  /** Name the user gave the bot. */
  label: string
  /** Platform application id. */
  appId: string
  /** Satori bot id the adapter registers (`lark:<appId>`), fixed when the bot is created. */
  satoriId: string
  /** Platform options as stored; the platform's `options` schema resolves them each time the bot starts. */
  options: Record<string, unknown>
  /** Platform user id of the person who created the bot, when the platform reported one. */
  owner?: string | undefined
  /** Whether the bot runs while its platform is registered. */
  enabled: boolean
  access: ImBotAccess
  createdAt: number
  updatedAt: number
}

/** What {@link ImBot} creation takes: the record fields a caller decides, plus the secret. */
export interface ImBotInput {
  platform: string
  label: string
  appId: string
  /** Application secret, stored as the bot's credential record. */
  secret: string
  options?: Record<string, unknown> | undefined
  owner?: string | undefined
  /** Defaults to true. */
  enabled?: boolean | undefined
  access: ImBotAccess
}

/** The fields of a stored bot an update may replace; omitted fields keep their value. */
export interface ImBotPatch {
  label?: string | undefined
  options?: Record<string, unknown> | undefined
  enabled?: boolean | undefined
  access?: ImBotAccess | undefined
}

/**
 * Run state of one bot.
 *
 * - `stopped` — the bot is disabled.
 * - `unavailable` — no registration of its platform is active.
 * - `conflict` — another plugin already mounts a bot with the same Satori id, so this one does not start.
 * - `starting` — its adapter is loading or waiting for the services it injects.
 * - `running` — its adapter is active; `status` is the Satori connection status of the bot and `avatar` the avatar URL
 *   its platform reported for the bot's own user, if any.
 * - `failed` — its options, secret or adapter failed; `error` says why.
 */
export type ImBotState =
  | { kind: 'stopped' }
  | { kind: 'unavailable' }
  | { kind: 'conflict' }
  | { kind: 'starting' }
  | { kind: 'running'; status: Status | undefined; avatar?: string | undefined }
  | { kind: 'failed'; error: string }

/**
 * One platform a connector bot can run on, registered by the platform's plugin. The connector runs each enabled bot of
 * the platform as one instance of `adapter`, in the context of the plugin that registered the platform.
 */
export interface ImConnectorPlatform<O = unknown> {
  /** Platform id stored on its bots; unique among active registrations. */
  id: string
  /** Resolves and validates a bot's stored options. */
  options: z<Record<string, unknown>, O>
  /** The Satori adapter plugin one bot runs. */
  adapter: Component
  /**
   * Satori bot id the adapter registers for one application.
   * @param appId - the platform application id.
   * @returns the id the adapter's bot carries, e.g. `lark:<appId>`.
   */
  satoriId(appId: string): string
  /**
   * Configuration of the adapter instance of one bot.
   * @param bot - the stored bot.
   * @param options - its options as the `options` schema resolved them.
   * @param secret - its application secret.
   * @returns the configuration passed to `adapter`.
   */
  adapterConfig(bot: ImBot, options: O, secret: string): unknown
  /**
   * Create a platform application through a conversation with the human, e.g. a QR code the human scans to create
   * the application on the platform. Absent, bots of the platform are created only from credentials the human
   * supplies.
   * @param session - the requested options, label, cancellation and the interaction callbacks.
   * @returns the new application's credentials.
   * @throws when the platform refuses or the human declines; aborting `session.signal` rejects it.
   */
  provision?(session: ImProvisionSession<O>): Promise<ImProvisioned>
  /**
   * Inspect whether the platform application of one bot is set up to run it: published, granted the permissions and
   * subscribed to the events its adapter needs. Absent, the readiness of the platform's bots is `unknown`.
   * @param bot - the stored bot.
   * @param options - its options as the `options` schema resolved them.
   * @param secret - its application secret.
   * @param signal - aborts the inspection.
   * @returns the readiness of the application.
   */
  check?(bot: ImBot, options: O, secret: string, signal: AbortSignal): Promise<ImBotReadiness>
  /**
   * Avatar of one platform user as a bot's application sees them, derived without a request. Absent, or answering
   * undefined, the platform offers no such image.
   * @param bot - the stored bot.
   * @param userId - the user's platform id, e.g. the bot's `owner`.
   * @returns the image URL.
   */
  userAvatar?(bot: ImBot, userId: string): string | undefined
}

/** The surface that talks to the human during one provisioning run; the same vocabulary as authorization flows. */
export interface ImProvisionInteraction {
  /**
   * Render a notice: what is happening, or a page the human must open. Never carries a secret.
   * @param notice - the message, and any page or code it refers to.
   */
  notify(notice: AuthorizationNotice): void
  /**
   * Put a question to the human and wait.
   * @param prompt - what to ask.
   * @returns the typed text, or the chosen option's id.
   * @throws when the human declines.
   */
  prompt(prompt: AuthorizationPrompt): Promise<string>
}

/** What a platform's {@link ImConnectorPlatform.provision} is given. */
export interface ImProvisionSession<O = unknown> extends ImProvisionInteraction {
  /** The requested options as the platform's `options` schema resolved them. */
  options: O
  /** The label the bot will carry; a platform may offer it as the application name. */
  label: string
  /** Aborted when the caller withdraws or the platform registration is withdrawn. */
  signal: AbortSignal
}

/** The credentials a provisioning run obtained. */
export interface ImProvisioned {
  appId: string
  secret: string
  /** Platform user id of the person who created the application. */
  owner?: string | undefined
  /** Options the run learnt, merged over the requested ones, e.g. the product the application lives on. */
  options?: Record<string, unknown> | undefined
}

/** What `ImConnector.provision` takes: the bot's fields without credentials, and the human's surface. */
export interface ImProvisionRequest {
  platform: string
  label: string
  options?: Record<string, unknown> | undefined
  /** Defaults to true. */
  enabled?: boolean | undefined
  access: ImBotAccess
  /**
   * Add the owner the platform reports to `access.users`, so a bot created for one person admits that person. When
   * the platform reports no owner, nothing is stored and the run fails with `configuration`, because the access as
   * given could admit every sender.
   */
  admitOwner?: boolean | undefined
  interaction: ImProvisionInteraction
  /** Withdraws the run before the bot is stored. */
  signal?: AbortSignal | undefined
}

/**
 * One reason a platform application is not ready to run its bot. `code` is platform-owned and documented by the
 * platform's package; `message` is an English description for surfaces that do not know the code.
 */
export interface ImBotIssue {
  code: string
  message: string
  /** The platform names the issue is about, e.g. missing permission scopes. */
  items?: string[] | undefined
  /** A page where the human resolves the issue. */
  url?: string | undefined
}

/**
 * Readiness of one bot's platform application.
 *
 * - `ready` — nothing the platform can report is missing.
 * - `incomplete` — `issues` lists what is missing.
 * - `unknown` — the platform cannot inspect the application; `error` says why.
 */
export type ImBotReadiness =
  | { kind: 'ready' }
  | { kind: 'incomplete'; issues: ImBotIssue[] }
  | { kind: 'unknown'; error: string }
