/**
 * Configuration of the Telegram adapter.
 *
 * One row runs one Telegram account over MTProto: a bot (`account.type: 'bot'`, a BotFather token) or a user account
 * (`account.type: 'user'`, an exported session string). Every request and update goes through that one connection,
 * so there is no Bot API HTTP server in between.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/config
 */

import z from '@deepseek-ai/schemastery'

/** A bot account, authorized with its BotFather token. */
export interface BotAccount {
  type: 'bot'
  /** `<bot id>:<secret>`; the part before the colon is the bot id. */
  token: string
}

/** A user account, authorized with a session string exported from an already logged-in client. */
export interface UserAccount {
  type: 'user'
  /** mtcute session string (`TelegramClient.exportSession()`); read only while no grant is stored yet. */
  session: string
}

export type TelegramAccount = BotAccount | UserAccount

/** Streaming settings. */
export interface StreamConfig {
  /**
   * Stream private chats of a bot through the platform's draft preview (`messages.setTyping` with a text or rich
   * draft action): the reader sees the answer grow without any message edit, and the final state is sent once as an
   * ordinary message. Groups, user accounts and a disabled `draft` stream by editing one published message instead.
   */
  draft: boolean
  /** Minimum interval between two draft updates. */
  draftIntervalMs: number
  /** Minimum interval between two edits of a published message; group edits are rate limited by the platform. */
  editIntervalMs: number
  /** Show the reader a button that stops the draft; a stopped draft stops intermediate publication. */
  canStop: boolean
}

/** Adapter configuration. */
export interface TelegramConfig {
  /** Application id of the MTProto client. */
  apiId: number
  /** Application hash paired with {@link apiId}. */
  apiHash: string
  /** The account this row logs in as. */
  account: TelegramAccount
  /** Connect to the test data centers instead of production. */
  testMode: boolean
  /**
   * Send rich messages (page blocks: headings, lists, tables, collapsible sections, inline button rows). `auto`
   * enables them for bot accounts only; a user account sends them only when this is `on`.
   */
  richMessages: 'auto' | 'on' | 'off'
  /** Streaming settings. */
  stream: StreamConfig
  /** Answer a button callback with an empty answer after this long unless a listener answered first; the platform waits about 15 s. */
  callbackAnswerMs: number
  /** Window in which messages of one album are collected into one inbound message. */
  messageGroupingMs: number
  /** Publish messages this account sent itself (user accounts; a bot never receives its own messages). */
  receiveOutgoing: boolean
  /** Show link previews of URLs in plain text messages. */
  linkPreview: boolean
}

export const BotAccount: z<BotAccount> = z.object({
  type: z.const('bot').required(),
  token: z.string().role('secret').required().description('BotFather 签发的机器人 token（<bot id>:<secret>）。'),
})

export const UserAccount: z<UserAccount> = z.object({
  type: z.const('user').required(),
  session: z.string().role('secret').required().description('已登录客户端导出的 mtcute session 字符串。'),
})

export const StreamConfig: z<StreamConfig> = z.object({
  draft: z.boolean().default(true).description('机器人私聊使用草稿预览流式输出。'),
  draftIntervalMs: z.natural().role('ms').default(300).description('两次草稿更新的最小间隔。'),
  editIntervalMs: z.natural().role('ms').default(1000).description('两次消息编辑的最小间隔。'),
  canStop: z.boolean().default(false).description('草稿上显示停止按钮。'),
}).description('流式输出设置')

export const Config: z<TelegramConfig> = z.object({
  apiId: z.natural().min(1).required().description('MTProto 应用 api_id（在 my.telegram.org 申请）。'),
  apiHash: z.string().role('secret').required().description('MTProto 应用 api_hash（在 my.telegram.org 申请）。'),
  account: z.union([BotAccount, UserAccount]).required().description('登录的账号。'),
  testMode: z.boolean().default(false).description('连接测试数据中心。'),
  richMessages: z.union(['auto', 'on', 'off'] as const).default('auto').description('发送富文本消息（auto：仅机器人账号）。'),
  stream: StreamConfig,
  callbackAnswerMs: z.natural().role('ms').max(14_000).default(1500).description('按钮回调未被应答时自动应答的时限。'),
  messageGroupingMs: z.natural().role('ms').default(500).description('相册消息的聚合窗口。'),
  receiveOutgoing: z.boolean().default(false).description('接收本账号自己发出的消息（仅用户账号）。'),
  linkPreview: z.boolean().default(false).description('纯文本消息显示链接预览。'),
}).description('Telegram 适配器设置')

/**
 * Stable bot id of an account: `telegram:<bot id>` for a bot, `telegram:user:<user id>` for a user account.
 *
 * @param account - the configured account.
 * @param userId - the user id a user session belongs to (read from the session string).
 * @returns the configured bot id.
 */
export function accountId(account: TelegramAccount, userId?: number): string {
  if (account.type === 'bot') {
    const id = /^(\d+):[\w-]+$/.exec(account.token)?.[1]
    if (!id) throw new Error('telegram: account.token is not a BotFather token (<bot id>:<secret>)')
    return `telegram:${id}`
  }
  if (userId === undefined) throw new Error('telegram: the user id of a user session is required')
  return `telegram:user:${userId}`
}

/**
 * Whether rich messages are enabled for this configuration.
 *
 * @param config - adapter configuration.
 * @returns `true` when the `rich` mode is declared.
 */
export function richEnabled(config: Pick<TelegramConfig, 'richMessages' | 'account'>): boolean {
  if (config.richMessages === 'auto') return config.account.type === 'bot'
  return config.richMessages === 'on'
}
