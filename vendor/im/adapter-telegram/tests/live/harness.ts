/** Live mount of the Telegram adapter: a real bot account, configured from the environment. */
import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, type Target } from '@deepseek-ai/cordis-plugin-im-core'
import * as Markdown from '@deepseek-ai/cordis-plugin-im-markdown'
import TelegramBot, {
  Config, type TelegramConfig, type TelegramGrant, type TelegramStateTable, type TelegramStateTables, type TelegramStore,
} from '@deepseek-ai/cordis-plugin-im-adapter-telegram'

/** Bot token and application credentials of the live account; the live suites skip without them. */
export const token = process.env.DSH_TELEGRAM_BOT_TOKEN
export const apiId = process.env.DSH_TELEGRAM_API_ID ? Number(process.env.DSH_TELEGRAM_API_ID) : undefined
export const apiHash = process.env.DSH_TELEGRAM_API_HASH

/** The private chat the live suites write into. */
export const direct: Target = { chat: { id: process.env.DSH_TELEGRAM_USER ?? '5192080494', type: 'direct' } }
/** The group the live suites write into. */
export const group: Target = { chat: { id: process.env.DSH_TELEGRAM_GROUP ?? '-5308013400', type: 'group' } }

/** A `telegram-store` in one JSON file, so live runs reuse one authorization instead of logging in every time. */
class FileStore implements TelegramStore {
  constructor(readonly path: string) {}

  private read(): Record<string, unknown> {
    try {
      return JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>
    } catch {
      // No file yet: an empty store.
      return {}
    }
  }

  private write(key: string, value: unknown) {
    const all = this.read()
    if (value === undefined) delete all[key]
    else all[key] = value
    writeFileSync(this.path, JSON.stringify(all))
  }

  async readGrant(account: string) {
    return this.read()[`grant:${account}`] as TelegramGrant | undefined
  }

  async writeGrant(account: string, grant: TelegramGrant | undefined) {
    this.write(`grant:${account}`, grant)
  }

  async readState<T extends TelegramStateTable>(account: string, table: T) {
    return this.read()[`${table}:${account}`] as TelegramStateTables[T] | undefined
  }

  async writeState<T extends TelegramStateTable>(account: string, table: T, value: TelegramStateTables[T]) {
    this.write(`${table}:${account}`, value)
  }
}

/** The live store file (outside the repository). */
export const storePath = join(tmpdir(), 'dsh-telegram-live-store.json')

/**
 * Mount the adapter against the live network and wait until it is online.
 *
 * @param input - configuration overrides.
 * @returns the bot and its context.
 */
export async function mountLive(input: Partial<TelegramConfig> = {}) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  await ctx.plugin(Markdown)
  ctx.provide('telegram-store', new FileStore(storePath))
  const config = Config({ apiId: apiId!, apiHash: apiHash!, account: { type: 'bot', token: token! }, ...input } as TelegramConfig)
  await ctx.plugin(TelegramBot, config)
  const bot = ctx.bots[0] as TelegramBot
  for (let i = 0; i < 600 && bot.status !== 1; i++) {
    if (bot.error) throw bot.error
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (bot.status !== 1) throw new Error(`bot did not come online: ${String(bot.error)}`)
  return { ctx, bot }
}

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes: Uint8Array): number {
  let c = 0xFFFFFFFF
  for (const byte of bytes) c = CRC[(c ^ byte) & 0xFF]! ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

/**
 * A solid-color PNG as a `data:` URL.
 *
 * @param rgb - the color.
 * @param size - width and height in pixels.
 * @returns the data URL.
 */
export function pngOf(rgb: [number, number, number], size = 320): string {
  const { deflateSync } = process.getBuiltinModule('node:zlib')
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())])
  const raw = Buffer.concat(Array.from({ length: size }, () => row))
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString('base64')}`
}
