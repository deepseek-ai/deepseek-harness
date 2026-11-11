/** Script only the external reviewer; the shipped tool pipeline executes or refuses each body. */
import type { Context } from '@deepseek-ai/cordis'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
// Declares the `auto-review` request purpose.
import type {} from '@deepseek-ai/dsh-experimental-auto-review'

/** Test-only review result selection; omission selects by each pending call's arguments. */
export interface Config {
  mode?: 'allow' | 'deny' | 'malformed' | 'failed'
}

export const name = 'headless-auto-review-fixture'
export const inject = ['llm']

/** Prefix of the host line that introduces one call; its number counts calls across the conversation. */
const CALL_LINE = /^Agent call (\d+), "[^"]*":\n/u

/** Reason the fixture gives every denied call. */
export const DENY_REASON = 'The caller did not authorize this target.'

/** One verdict line in the reviewer protocol. */
function verdict(index: number, outcome: 'allow' | 'deny'): string {
  return JSON.stringify(outcome === 'deny'
    ? { index, risk: 'medium', userApproval: null, rationale: DENY_REASON, outcome }
    : { index, risk: 'low', userApproval: 'direct', outcome })
}

/**
 * Supply deterministic reviewer responses without intercepting main-agent calls.
 * Without a fixed mode, a call whose arguments name `denied` is denied, and a
 * response naming `malformed` or `failed` gets an invalid answer or a provider failure.
 * @param ctx - fixture plugin context.
 * @param config - optional fixed response for the CLI smoke.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.on('llm/stream', async function* (options, next): AsyncIterable<StreamChunk> {
    if (options.purpose !== 'auto-review') {
      yield* next()
      return
    }
    const blocks = options.messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []))
    if (!blocks.some(text => text.startsWith('User:\n'))) throw new Error('headless task has no user authority')
    // The reviewed calls end the last step message; a retry may append the previous answer and a follow-up turn after it.
    const callsOf = (message: (typeof options.messages)[number]) => message.content.flatMap((block) => {
      const number = block.type === 'text' ? CALL_LINE.exec(block.text)?.[1] : undefined
      return block.type === 'text' && number !== undefined ? [{ number: Number(number), text: block.text }] : []
    })
    const pending = options.messages.map(callsOf).findLast(calls => calls.length > 0) ?? []
    if (pending.length === 0) throw new Error('review request does not end with the reviewed calls')
    const mode = config.mode ?? (pending.some(call => call.text.includes('malformed')) ? 'malformed'
      : pending.some(call => call.text.includes('failed')) ? 'failed' : undefined)
    if (mode === 'failed') {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'review provider unavailable' } } }
      return
    }
    const response = mode === 'malformed'
      ? '{"risk":"low","decision":"deny"}'
      : pending.map(call => verdict(call.number, mode === 'deny' || (mode === undefined && call.text.includes('denied')) ? 'deny' : 'allow')).join('\n')
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: response }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: response } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, { prepend: true })
}
