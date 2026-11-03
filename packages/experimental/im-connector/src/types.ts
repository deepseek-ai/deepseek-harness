/**
 * Public types of `@deepseek-ai/dsh-experimental-im-connector`: bot records, platform registrations and bot states.
 * Runtime code lives in `index.ts`.
 */
import type { Plugin } from '@deepseek-ai/cordis'
import type { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { ImSourceDispatchInput } from '@deepseek-ai/dsh-experimental-im'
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
  /** The dispatcher session of the bot's messages; absent, they reach the IM host's default dispatcher. */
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
 * - `starting` — its adapter is loading.
 * - `running` — its adapter is active; `status` is the Satori connection status of the bot.
 * - `failed` — its options, secret or adapter failed; `error` says why.
 */
export type ImBotState =
  | { kind: 'stopped' }
  | { kind: 'unavailable' }
  | { kind: 'conflict' }
  | { kind: 'starting' }
  | { kind: 'running'; status: Status | undefined }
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
  adapter: Plugin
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
}
