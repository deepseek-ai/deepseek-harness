/** Minimal CDP WebSocket client for Host specs against a real Inspector Worker. */

import WebSocket, { type RawData } from 'ws'
import { COVERAGE_TEST_TIMEOUT_ENV, coverageTestTimeoutOptions } from '../../../../../scripts/coverage-partitions.ts'

// A fixture request must retain the test lane's deadline under instrumented CI load.
const CDP_CALL_TIMEOUT_MS = coverageTestTimeoutOptions(process.env[COVERAGE_TEST_TIMEOUT_ENV]).testTimeout ?? 5_000

/** One CDP response or event. */
export interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { message: string }
}

/** Records events and correlates responses for one DevTools-like connection. */
export class TestCdpClient {
  private nextId = 0
  private readonly pending = new Map<number, {
    respond(message: CdpMessage): void
    disconnect(): void
  }>()
  readonly events: CdpMessage[] = []

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', (data) => {
      const message = JSON.parse(rawText(data)) as CdpMessage
      if (message.id !== undefined) this.pending.get(message.id)?.respond(message)
      else this.events.push(message)
    })
    socket.on('close', () => {
      for (const request of this.pending.values()) request.disconnect()
    })
  }

  static async connect(url: string): Promise<TestCdpClient> {
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => { resolve() })
      socket.once('error', reject)
    })
    return new TestCdpClient(socket)
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<CdpMessage> {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP call timed out: ${method}`))
      }, CDP_CALL_TIMEOUT_MS)
      this.pending.set(id, {
        respond: (message) => {
          clearTimeout(timer)
          this.pending.delete(id)
          resolve(message)
        },
        disconnect: () => {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(new Error('CDP connection closed'))
        },
      })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return
    const closed = new Promise<void>((resolve) => { this.socket.once('close', () => { resolve() }) })
    this.socket.close()
    await closed
  }
}

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}
