/**
 * The Node runtime of the MTProto client: crypto, TCP transport and the platform hooks mtcute needs.
 *
 * These replace `@mtcute/node`, whose root entry imports `better-sqlite3` statically and installs process exit hooks;
 * here the storage is {@link TelegramStorage}, logs go to the Cordis logger and the client's lifetime is the bot's.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/runtime
 */

import { createCipheriv, createHash, createHmac, pbkdf2, randomFillSync } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { deflateSync, gunzipSync, inflateSync } from 'node:zlib'
import { connectTcp } from '@fuman/node'
import { type ICorePlatform, IntermediatePacketCodec, type TelegramTransport } from '@mtcute/core'
import { BaseCryptoProvider, type IAesCtr, type IEncryptionScheme } from '@mtcute/core/utils.js'
import { ige256Decrypt, ige256Encrypt, initSync, SIMD_AVAILABLE } from '@mtcute/wasm'

/** MTProto crypto over `node:crypto`, with AES-IGE from `@mtcute/wasm`. */
export class NodeCrypto extends BaseCryptoProvider {
  createAesCtr(key: Uint8Array, iv: Uint8Array): IAesCtr {
    const cipher = createCipheriv(`aes-${key.length * 8}-ctr`, key, iv)
    return { process: data => cipher.update(data) }
  }

  pbkdf2(password: Uint8Array, salt: Uint8Array, iterations: number, keylen = 64, algo = 'sha512'): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      pbkdf2(password, salt, iterations, keylen, algo, (error, buffer) => error ? reject(error) : resolve(buffer))
    })
  }

  sha1(data: Uint8Array): Uint8Array {
    return createHash('sha1').update(data).digest()
  }

  sha256(data: Uint8Array): Uint8Array {
    return createHash('sha256').update(data).digest()
  }

  hmacSha256(data: Uint8Array, key: Uint8Array): Uint8Array {
    return createHmac('sha256', key).update(data).digest()
  }

  gzip(data: Uint8Array, maxSize: number): Uint8Array | null {
    try {
      return deflateSync(data, { maxOutputLength: maxSize })
    } catch (error) {
      // The output would exceed `maxSize`: mtcute then sends the payload uncompressed.
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') return null
      throw error
    }
  }

  gunzip(data: Uint8Array): Uint8Array {
    return gunzipSync(data)
  }

  /** Inflate a zlib-deflated payload mtcute asks for, refusing to grow past `maxSize`. */
  inflate(data: Uint8Array, maxSize: number): Uint8Array {
    return inflateSync(data, { maxOutputLength: maxSize })
  }

  randomFill(buffer: Uint8Array): void {
    randomFillSync(buffer)
  }

  async initialize(): Promise<void> {
    const require = createRequire(import.meta.url)
    const file = require.resolve(`@mtcute/wasm/${SIMD_AVAILABLE ? 'mtcute-simd.wasm' : 'mtcute.wasm'}`)
    initSync(await readFile(file))
  }

  createAesIge(key: Uint8Array, iv: Uint8Array): IEncryptionScheme {
    return {
      encrypt: data => ige256Encrypt(data, key, iv),
      decrypt: data => ige256Decrypt(data, key, iv),
    }
  }
}

/** TCP transport with the intermediate packet codec (the one Telegram Desktop uses). */
export const tcpTransport: TelegramTransport = {
  async connect(dc, signal) {
    const connection = await connectTcp({ address: dc.ipAddress, port: dc.port }, signal)
    connection.setNoDelay(true)
    connection.setKeepAlive(true)
    return connection
  },
  packetCodec: () => new IntermediatePacketCodec(),
}

/** Where mtcute's log lines go. */
export interface TelegramLogSink {
  error(format: string, ...args: unknown[]): void
  warn(format: string, ...args: unknown[]): void
  info(format: string, ...args: unknown[]): void
  debug(format: string, ...args: unknown[]): void
}

/** mtcute log levels: 1 error, 2 warning, 3 info, 4 debug, 5 verbose. */
const LOG_LEVEL_WARN = 2

/**
 * The mtcute platform: logs into `sink`, no exit hook (the bot's `stop` destroys the client), device model naming
 * the adapter.
 *
 * @param sink - the logger.
 * @returns the platform object.
 */
export function createNodePlatform(sink: TelegramLogSink): ICorePlatform {
  return {
    beforeExit: () => () => {},
    log(_color, level, tag, format, args) {
      const line = `[${tag}] ${format}`
      if (level <= 1) sink.error(line, ...args)
      else if (level === 2) sink.warn(line, ...args)
      else if (level === 3) sink.info(line, ...args)
      else sink.debug(line, ...args)
    },
    getDefaultLogLevel: () => LOG_LEVEL_WARN,
    getDeviceModel: () => `dsh-im-telegram (Node.js ${process.version})`,
  }
}
