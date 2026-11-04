/**
 * Browser-safe values of the `imConnector` Remote: bots without their secrets, run states, readiness reports and
 * provisioning frames. Runtime code lives in `index.ts`.
 */
import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Local id of one connector bot (`bot-<hex>`); the same brand as the connector's own bot id. */
export type ImBotId = Branded<'ImBotId'>

/** Platform options of one bot, restricted to the scalar values the page reads and writes. */
export type ImBotOptions = { [key: string]: string | number | boolean }

/**
 * The dispatcher session of a bot's messages as the page edits it. Guidance text, output renderer, delivery mode and
 * tool restrictions a bot already carries are kept by an update that replaces these fields.
 */
export interface ImBotDispatchView {
  /** Agent preset of the dispatcher session. */
  agentPreset: string
  /** Explicit model-provider route. */
  provider: string
  /** Model id on that provider route. */
  model: string
  /** Absolute working directory of the dispatcher session. */
  cwd: string
}

/** Which chats and senders a bot admits, and where its messages go. */
export interface ImBotAccessView {
  /** Admitted platform chat ids; empty admits every chat that reaches the bot. */
  chats: string[]
  /** Admitted sender user ids; empty admits every sender. */
  users: string[]
  /** Hosted sessions may publish into the admitted chats. */
  writable: boolean
  /** The dispatcher session; absent, messages reach the IM host's default dispatcher or are ignored. */
  dispatch?: ImBotDispatchView | undefined
}

/** Connection status of a running bot's adapter; `unknown` until the adapter reports one. */
export type ImBotStatus = 'offline' | 'online' | 'connect' | 'disconnect' | 'reconnect' | 'unknown'

/**
 * Run state of one bot.
 *
 * - `stopped` — the bot is disabled.
 * - `unavailable` — no registration of its platform is active.
 * - `conflict` — another plugin already mounts a bot with the same Satori id.
 * - `starting` — its adapter is loading.
 * - `running` — its adapter is active; `status` is its connection status and `avatar` the bot's avatar URL when its
 *   platform reported one.
 * - `failed` — its options, secret or adapter failed; `error` says why.
 */
export type ImBotStateView =
  | { kind: 'stopped' }
  | { kind: 'unavailable' }
  | { kind: 'conflict' }
  | { kind: 'starting' }
  | { kind: 'running'; status: ImBotStatus; avatar?: string | undefined }
  | { kind: 'failed'; error: string }

/** One stored bot as the page reads it; its secret never leaves the Host. */
export interface ImBotView {
  id: ImBotId
  /** Platform id, e.g. `lark` or `qq`. */
  platform: string
  /** Name the user gave the bot. */
  label: string
  /** Platform application id. */
  appId: string
  /** Platform user id of the person who created the bot, when the platform reported one. */
  owner?: string | undefined
  /** Avatar URL of the owner as the bot's platform derives it, when it does. */
  ownerAvatar?: string | undefined
  /** Whether the bot runs while its platform is registered. */
  enabled: boolean
  /** Scalar platform options as stored. */
  options: ImBotOptions
  access: ImBotAccessView
  state: ImBotStateView
  createdAt: number
  updatedAt: number
}

/** Everything the page shows, read at one time. */
export interface ImConnectorSnapshot {
  /** Ids of the active platform registrations, in registration order. */
  platforms: string[]
  /** Every stored bot, in creation order. */
  bots: ImBotView[]
  /** Whether the IM host configures a default dispatcher for messages of bots without their own. */
  defaultDispatch: boolean
  /** How often the page reads the snapshot again while it is open, in milliseconds. */
  refreshIntervalMs: number
}

/** A bot created from credentials the user already has. */
export interface ImBotCreateRequest {
  platform: string
  label: string
  appId: string
  /** Application secret; stored as the bot's credential record and never returned. */
  secret: string
  options?: ImBotOptions | undefined
  /** Defaults to true. */
  enabled?: boolean | undefined
  access: ImBotAccessView
}

/** The fields of a stored bot an update replaces; omitted fields keep their value. */
export interface ImBotUpdateRequest {
  label?: string | undefined
  options?: ImBotOptions | undefined
  enabled?: boolean | undefined
  /** Replaces the access; an absent `dispatch` removes the bot's dispatcher session. */
  access?: ImBotAccessView | undefined
}

/** A bot created by scanning a QR code or opening a link on the platform. */
export interface ImProvisionStart {
  platform: string
  label: string
  options?: ImBotOptions | undefined
  /** Defaults to true. */
  enabled?: boolean | undefined
  access: ImBotAccessView
  /** Add the user who scans to `access.users`, so only that user can talk to the bot. */
  admitOwner: boolean
}

/**
 * One frame of a provisioning stream.
 *
 * - `notice` — what the platform asks the user to do: a page to open or scan, and the code it shows. A later notice
 *   replaces an earlier one, e.g. a new page after the previous one expired.
 * - `created` — the stored bot; the last frame of a successful run.
 */
export type ImProvisionFrame =
  | { kind: 'notice'; message: string; url?: string | undefined; code?: string | undefined }
  | { kind: 'created'; bot: ImBotView }

/** One reason a platform application is not ready to run its bot. */
export interface ImBotIssueView {
  /** Platform-owned code, documented by the platform's package. */
  code: string
  /** English description for codes the page does not know. */
  message: string
  /** The platform names the issue is about, e.g. missing permission scopes. */
  items?: string[] | undefined
  /** A page where the user resolves the issue. */
  url?: string | undefined
}

/** Readiness of one bot's platform application: ready, missing `issues`, or not inspectable. */
export type ImBotReadinessView =
  | { kind: 'ready' }
  | { kind: 'incomplete'; issues: ImBotIssueView[] }
  | { kind: 'unknown'; error: string }

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The request is invalid: an empty field, options the platform refuses, or a missing secret. */
    'imConnector/configuration': Record<string, never>
    /** A bot for the same platform application already exists. */
    'imConnector/conflict': Record<string, never>
    /** No stored bot carries the id. */
    'imConnector/not-found': Record<string, never>
    /** The platform is not registered, cannot create applications, or the connector is stopped. */
    'imConnector/unavailable': Record<string, never>
    /**
     * The platform ended a provisioning run without an application; `reason` is the platform's error code when it has
     * one, e.g. `expired` or `denied` for Feishu / Lark.
     */
    'imConnector/provision-failed': { reason?: string | undefined }
  }
}
