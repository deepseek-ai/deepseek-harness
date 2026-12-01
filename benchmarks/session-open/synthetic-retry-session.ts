/** Deterministic current-generation Zstandard Session whose turns retry a failing request many times. */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock, LlmFailure, MessageId, StreamChunk } from '@deepseek-ai/dsh-llm'
import { AssistantStreamAccumulator } from '@deepseek-ai/dsh-llm/assistant-stream'
import { SESSION_FORMAT_VERSION, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import { eventLines, toHeaderLine } from '../../packages/session/session-persistence-jsonl/src/format.ts'
import { compressZstdFrame } from '../../packages/session/session-persistence-jsonl/src/zstd.ts'
import { SYNTHETIC_SESSION_CWD, SYNTHETIC_SESSION_DIRECTORY, SYNTHETIC_SESSION_ID } from './session-open.constants.ts'
import { SYNTHETIC_CURRENT_FILENAME } from './synthetic-released-v0-session.ts'

/** Fixed workload parameters of the retry-heavy Session. */
export interface SyntheticRetrySessionShape {
  /** Completed turns, each with one step whose reply succeeds after its failed attempts. */
  readonly turns: number
  /** Failed attempts per turn; each logs `assistant/attempt`, `llm/retry`, and `llm/retry-started`. */
  readonly retriesPerTurn: number
}

/** Physical and logical facts of the written retry-heavy Session. */
export interface SyntheticRetrySessionWrite {
  readonly path: string
  readonly events: number
  readonly retryEvents: number
  readonly frames: number
  readonly logicalBytes: number
  readonly compressedBytes: number
}

const TIME_ZERO = 1_700_000_000_000
const PROVIDER = 'bench'
const MODEL = 'bench'
/** Unbounded retry policy with 1–30 s exponential backoff and no jitter. */
const POLICY = { initialDelayMs: 1_000, maxDelayMs: 30_000 } as const
/** Key `dsh-llm-retry` derives for {@link POLICY}. */
const POLICY_KEY = JSON.stringify(['always', POLICY.initialDelayMs, POLICY.maxDelayMs, 0])
const FAILURE: LlmFailure = { message: 'synthetic rate limit', code: 'RATE_LIMIT', status: 429 }
/** Pending frame compressions; each holds one native Zstandard context. */
const COMPRESSION_BATCH = 64

/** Event builder that records each durable write batch as one Zstandard frame. */
class RetryLog {
  readonly events: SessionEvent[] = []
  readonly frameStarts: number[] = []

  append(type: string, data: object, surface: { readonly surfaceOp?: 'append' } = {}): void {
    const seq = this.events.length
    this.events.push({ type, seq, time: TIME_ZERO + seq * 1_000, data, ...surface } as SessionEvent)
  }

  flush(): void {
    this.frameStarts.push(this.events.length)
  }

  stream(chunks: readonly StreamChunk[]): unknown[] {
    const stream = new AssistantStreamAccumulator()
    const time = TIME_ZERO + this.events.length * 1_000
    for (const [index, chunk] of chunks.entries()) stream.push({ time: time + index, chunk })
    return [...stream.snapshot()]
  }
}

function reply(turn: number): { readonly content: ContentBlock[]; readonly chunks: StreamChunk[] } {
  const text = `Synthetic reply ${String(turn)} after its retries.`
  const block: ContentBlock = { type: 'text', text }
  return {
    content: [block],
    chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'block-end', index: 0, block },
      { type: 'usage', usage: { inputTokens: 1_000, outputTokens: 10 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  }
}

function authorEvents(shape: SyntheticRetrySessionShape): RetryLog {
  const log = new RetryLog()
  for (let turn = 1; turn <= shape.turns; turn += 1) {
    const step = 1
    log.flush()
    log.append('turn/start', { turn })
    log.append('step/start', { turn, step })
    if (turn === 1) {
      log.append('system/message', {
        turn, step,
        message: { id: brandString<MessageId>('system-head'), role: 'system', content: [{ type: 'text', text: 'Synthetic system prompt.' }], source: { kind: 'system-prompt' } },
      }, { surfaceOp: 'append' })
    }
    log.append('user/message', {
      id: brandString<MessageId>(`prompt-${String(turn)}`), role: 'user',
      content: [{ type: 'text', text: `Synthetic prompt ${String(turn)}.` }], source: { kind: 'user' },
    }, { surfaceOp: 'append' })
    if (turn === 1) {
      log.append('request/header', { header: { config: { provider: PROVIDER, model: MODEL } }, reason: 'initial' })
      log.append('request/context', { provider: PROVIDER, model: MODEL })
    }
    const retryId = `retry-${String(turn)}`
    for (let retry = 1; retry <= shape.retriesPerTurn; retry += 1) {
      log.flush()
      log.append('assistant/attempt', { turn, step, stream: log.stream([{ type: 'finish', reason: { kind: 'error', failure: FAILURE } }]) })
      const delayMs = Math.min(POLICY.initialDelayMs * 2 ** (retry - 1), POLICY.maxDelayMs)
      log.append('llm/retry', { retryId, turn, step, provider: PROVIDER, mode: 'always', policyKey: POLICY_KEY, retry, delayMs, failure: FAILURE })
      log.flush()
      log.append('llm/retry-started', { retryId, turn, step, retry })
    }
    const { content, chunks } = reply(turn)
    log.flush()
    log.append('assistant/message', {
      turn, step, stream: log.stream(chunks),
      message: { id: brandString<MessageId>(`reply-${String(turn)}`), role: 'assistant', content, source: { kind: 'model', provider: PROVIDER, model: MODEL } },
    }, { surfaceOp: 'append' })
    log.append('step/end', { turn, step })
    log.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  return log
}

/**
 * Write one deterministic current-generation Zstandard Session.
 * @param root - JSONL persistence root.
 * @param shape - workload size.
 * @returns physical and logical workload facts.
 */
export async function writeSyntheticRetrySession(
  root: string,
  shape: SyntheticRetrySessionShape,
): Promise<SyntheticRetrySessionWrite> {
  const log = authorEvents(shape)
  const header = toHeaderLine({
    version: SESSION_FORMAT_VERSION,
    id: brandString<SessionId>(SYNTHETIC_SESSION_ID),
    createdAt: TIME_ZERO,
    cwd: SYNTHETIC_SESSION_CWD,
    isSeeded: false,
    delegationDepth: 0,
  })
  const texts = [`${JSON.stringify(header)}\n`]
  for (const [index, start] of log.frameStarts.entries()) {
    texts.push(`${eventLines(log.events.slice(start, log.frameStarts[index + 1]))}\n`)
  }
  const frames: Buffer[] = []
  for (let index = 0; index < texts.length; index += COMPRESSION_BATCH) {
    frames.push(...await Promise.all(texts.slice(index, index + COMPRESSION_BATCH).map(text => compressZstdFrame(text))))
  }
  const physical = Buffer.concat(frames)
  const directory = join(root, SYNTHETIC_SESSION_DIRECTORY)
  await mkdir(directory, { recursive: true })
  const path = join(directory, SYNTHETIC_CURRENT_FILENAME)
  await writeFile(path, physical)
  return {
    path,
    events: log.events.length,
    retryEvents: 2 * shape.turns * shape.retriesPerTurn,
    frames: texts.length,
    logicalBytes: texts.reduce((total, text) => total + Buffer.byteLength(text), 0),
    compressedBytes: physical.byteLength,
  }
}
