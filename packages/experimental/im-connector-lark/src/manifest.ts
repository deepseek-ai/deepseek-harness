/**
 * What a Feishu / Lark application needs to run a connector bot, and the platform links that grant it.
 *
 * The adapter needs the bot capability, the tenant permission scopes it calls the OpenAPI with, the
 * `im.message.receive_v1` event over the long connection and, with `callbacks`, the `card.action.trigger` callback.
 * The creation page and the launcher page take these as an `addons` query parameter: JSON, gzip, then unpadded
 * base64url. The pages add the items to the platform's default template and ignore names they do not know.
 */
import { gzipSync } from 'node:zlib'
import type { LarkPlatform } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import z from '@deepseek-ai/schemastery'

/** Web hosts of the two products: the open platform and the accounts service. */
export const LARK_HOSTS: Readonly<Record<LarkPlatform, { open: string; accounts: string }>> = {
  feishu: { open: 'https://open.feishu.cn', accounts: 'https://accounts.feishu.cn' },
  lark: { open: 'https://open.larksuite.com', accounts: 'https://accounts.larksuite.com' },
}

/** Platform options of one connector bot; everything else of the adapter configuration keeps its default. */
export interface LarkBotOptions {
  /** `feishu` or `lark`: the product the application lives on. */
  platform: LarkPlatform
  /** CardKit entity streaming in card mode. */
  cardStreaming: boolean
  /** Accept `card.action.trigger`, so interactive card buttons work. */
  callbacks: boolean
  /** Whether `@all` is allowed in the tenant; absent, the adapter treats it as unknown. */
  allowAtAll?: boolean | undefined
}

/** Schema of {@link LarkBotOptions}. */
export const LarkBotOptions: z<Record<string, unknown>, LarkBotOptions> = z.object({
  platform: z.union(['feishu', 'lark'] as const).default('feishu'),
  cardStreaming: z.boolean().default(true),
  callbacks: z.boolean().default(true),
  allowAtAll: z.boolean(),
})

/** Tenant scopes, events and callbacks one application carries or needs. */
export interface LarkRequirements {
  scopes: string[]
  events: string[]
  callbacks: string[]
}

/** Scopes without which the adapter cannot receive, send or upload. */
const REQUIRED_SCOPES = [
  'im:message:send_as_bot',
  'im:message.p2p_msg:readonly',
  'im:message.group_at_msg:readonly',
  'im:resource',
]

/** Scopes of the adapter's optional operations (history, chat details, reactions) and of the readiness check. */
const OPTIONAL_SCOPES = [
  'application:application.app_version:readonly',
  'im:message:readonly',
  'im:chat:read',
  'im:message.reactions:read',
  'im:message.reactions:write_only',
]

/** The CardKit scope card streaming writes with. */
const CARD_SCOPE = 'cardkit:card:write'

/** The event every inbound message arrives as. */
const RECEIVE_EVENT = 'im.message.receive_v1'

/** Events the adapter decodes besides received messages. */
const OPTIONAL_EVENTS = ['im.message.recalled_v1', 'im.message.reaction.created_v1', 'im.message.reaction.deleted_v1']

/** The callback interactive card buttons arrive as. */
const CARD_CALLBACK = 'card.action.trigger'

/**
 * What a bot with these options cannot run without; the readiness check reports these when they are missing.
 * @param options - the bot's resolved options.
 * @returns the required scopes, events and callbacks.
 */
export function requiredItems(options: LarkBotOptions): LarkRequirements {
  return {
    scopes: [...REQUIRED_SCOPES, ...options.cardStreaming ? [CARD_SCOPE] : []],
    events: [RECEIVE_EVENT],
    callbacks: options.callbacks ? [CARD_CALLBACK] : [],
  }
}

/**
 * What a new application for a bot with these options is created with: the required items and the optional ones.
 * @param options - the bot's resolved options.
 * @returns every scope, event and callback the adapter uses.
 */
export function requestedItems(options: LarkBotOptions): LarkRequirements {
  const required = requiredItems(options)
  return {
    scopes: [...required.scopes, ...OPTIONAL_SCOPES],
    events: [...required.events, ...OPTIONAL_EVENTS],
    callbacks: required.callbacks,
  }
}

/**
 * Encode items as the `addons` query parameter of the creation and launcher pages.
 * @param items - the scopes, events and callbacks to add.
 * @returns JSON, gzip, then base64url without padding.
 */
export function encodeAddons(items: LarkRequirements): string {
  const addons = {
    scopes: { tenant: items.scopes, user: [] },
    events: { items: { tenant: items.events, user: [] } },
    callbacks: { items: items.callbacks },
  }
  return gzipSync(Buffer.from(JSON.stringify(addons), 'utf8')).toString('base64url')
}

/**
 * The page where the human adds items to an existing application and confirms them.
 * @param platform - the product the application lives on.
 * @param appId - the application id.
 * @param items - the items to add.
 * @returns the launcher page URL.
 */
export function launcherUrl(platform: LarkPlatform, appId: string, items: LarkRequirements): string {
  const url = new URL('/page/launcher', LARK_HOSTS[platform].open)
  url.searchParams.set('clientID', appId)
  url.searchParams.set('addons', encodeAddons(items))
  return url.href
}

/**
 * The developer console page of one application, where its versions are published.
 * @param platform - the product the application lives on.
 * @param appId - the application id.
 * @returns the console URL.
 */
export function consoleUrl(platform: LarkPlatform, appId: string): string {
  return new URL(`/app/${encodeURIComponent(appId)}`, LARK_HOSTS[platform].open).href
}

/**
 * The permission page of one application, where its scopes and their approval are listed.
 * @param platform - the product the application lives on.
 * @param appId - the application id.
 * @returns the permission page URL.
 */
export function permissionUrl(platform: LarkPlatform, appId: string): string {
  return new URL(`/app/${encodeURIComponent(appId)}/auth`, LARK_HOSTS[platform].open).href
}
