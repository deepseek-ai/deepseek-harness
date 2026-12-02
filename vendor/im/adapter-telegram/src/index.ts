/**
 * Telegram adapter over MTProto (mtcute): a bot or a user account, text and rich messages, albums, inline keyboards,
 * draft and edit streaming, and file transfer across data centers.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram
 */

import { TelegramBot } from './bot.ts'

export * from './config.ts'
export * from './storage.ts'
export * from './runtime.ts'
export * from './callback.ts'
export * from './errors.ts'
export * from './modes/shared.ts'
export * from './modes/text.ts'
export * from './modes/rich.ts'
export * from './prepare.ts'
export * from './send.ts'
export * from './stream.ts'
export * from './decode.ts'
export * from './bot.ts'

export default TelegramBot
