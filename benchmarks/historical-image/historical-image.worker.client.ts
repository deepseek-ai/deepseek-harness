/** Compiled worker for decoding one stored Conversation image through the production Client Session. */

import { performance } from 'node:perf_hooks'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import type { SessionRemote } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionAttachmentValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// The Client Session class has no plain-Node export; only this adapter is bundled.
import { Session } from '../../packages/api/session-controller/src/client/sessions/session.ts'
import type { SessionRemotes } from '../../packages/api/session-controller/src/client/sessions/remotes.ts'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'

/** Which base64 decoder the runtime offers: `Uint8Array.fromBase64` or `atob` alone. */
export type HistoricalImageDecoder = 'fromBase64' | 'atob'

/** One `readAttachment` call on a fresh Session and a fresh payload string. */
export interface HistoricalImageSample {
  readonly ms: number
  /** Process CPU time over the same interval. */
  readonly cpuMs: number
}

/** Result of `<bytes> <samples>`: measured samples in execution order, excluding warm-up. */
export interface HistoricalImageReport {
  readonly decoder: HistoricalImageDecoder
  readonly bytes: number
  /** Decoded bytes of the last sample, checked against `bytes`. */
  readonly decodedBytes: number
  readonly warmupSamples: number
  readonly samples: readonly HistoricalImageSample[]
  /** Whole-process peak resident set size. */
  readonly maxRssMb: number
}

const WARMUP_SAMPLES = 2
/** xorshift32 seed; each sample advances it, so no two samples decode the same string. */
const SEED = 0x9438_2026

/**
 * Bytes with no repeating structure, standing in for compressed image data.
 * @param length - byte count.
 * @param seed - xorshift32 state; zero becomes one.
 * @returns `length` xorshift32 bytes from `seed`.
 */
function payload(length: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(length)
  let state = seed >>> 0 || 1
  for (let index = 0; index < length; index++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    bytes[index] = state & 0xff
  }
  return bytes
}

/** A Remote face answering only `session.attachment`, the one call `readAttachment` makes. */
function attachmentRemote(value: SessionAttachmentValue): SessionRemotes {
  const attachment: SessionRemote['attachment'] = () => Promise.resolve({ ok: true, value })
  return { session: { attachment } } as SessionRemotes
}

async function sample(bytes: number, seed: number): Promise<HistoricalImageSample & { readonly decodedBytes: number }> {
  const attachment: ImageAttachmentRef = {
    attachmentId: brandString<AttachmentId>(`historical-image-${String(seed)}`),
    mediaType: 'image/png', bytes, width: 1024, height: 1024,
  }
  // Encoded as the Host's SessionCommandController.attachment encodes stored bytes.
  const data = Buffer.from(payload(bytes, seed)).toString('base64')
  const session = new Session(brandString<SessionId>('historical-image'), attachmentRemote({ attachment, data }))
  try {
    const cpuStart = process.cpuUsage()
    const start = performance.now()
    const result = await session.readAttachment(attachment)
    const ms = performance.now() - start
    const cpu = process.cpuUsage(cpuStart)
    if (!result.ok) throw new Error(`readAttachment failed: ${result.error.code}`)
    return { ms, cpuMs: (cpu.user + cpu.system) / 1_000, decodedBytes: result.value.data.byteLength }
  } finally {
    await session.dispose()
  }
}

function positiveInteger(value: string | undefined, name: string): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`)
  return parsed
}

assertBuiltBenchmarkRuntime(import.meta.url, {
  '@deepseek-ai/dsh-util-crypto': import.meta.resolve('@deepseek-ai/dsh-util-crypto'),
  '@deepseek-ai/dsh-util-workspace-path': import.meta.resolve('@deepseek-ai/dsh-util-workspace-path'),
})
const [bytesArgument, samplesArgument] = process.argv.slice(2)
const bytes = positiveInteger(bytesArgument, 'bytes')
const count = positiveInteger(samplesArgument, 'samples')
const samples: HistoricalImageSample[] = []
let decodedBytes = 0
for (let index = 0; index < WARMUP_SAMPLES + count; index++) {
  const measured = await sample(bytes, SEED + index)
  decodedBytes = measured.decodedBytes
  if (index >= WARMUP_SAMPLES) samples.push({ ms: measured.ms, cpuMs: measured.cpuMs })
}
const report: HistoricalImageReport = {
  decoder: 'fromBase64' in Uint8Array ? 'fromBase64' : 'atob',
  bytes,
  decodedBytes,
  warmupSamples: WARMUP_SAMPLES,
  samples,
  maxRssMb: process.resourceUsage().maxRSS / 1024,
}
console.log(JSON.stringify(report))
