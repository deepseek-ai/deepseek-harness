/** Script only the external reviewer; the shipped tool pipeline executes or refuses each body. */
import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm'
// Declares the `auto-review` request purpose.
import type {} from '@deepseek-ai/dsh-experimental-auto-review'

/** Test-only review result selection; omission selects by each pending call's arguments. */
export interface Config {
  mode?: 'allow' | 'deny' | 'malformed' | 'failed'
}

export const name = 'headless-auto-review-fixture'
export const inject = ['llm']

/** One reviewed call in the last agent step: its index across the conversation and its arguments. */
const CALL = /<tool-call name="[^"]*" index="(\d+)">\n([\s\S]*?)<\/tool-call>/gu

/** Reason the fixture gives every denied call. */
export const DENY_REASON = 'The caller did not authorize this target.'

/** One entry of the verdict tool's list. */
function verdict(index: number, outcome: 'allow' | 'deny'): Record<string, unknown> {
  return outcome === 'deny'
    ? { index, risk: 'medium', userApproval: 'none', rationale: DENY_REASON, outcome }
    : { index, risk: 'low', userApproval: 'direct', outcome }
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
    if (!blocks.some(text => text.startsWith('<dsh-auto type="user message" auth="trusted"'))) throw new Error('headless task has no user authority')
    // The reviewed calls are in the last agent step; a retry may append the previous answer and review feedback after it.
    const step = blocks.findLast(text => text.startsWith('<dsh-auto type="agent step"') && text.includes('<tool-call '))
    const pending = step === undefined ? [] : [...step.matchAll(CALL)].map(match => ({ number: Number(match[1]), text: match[2]! }))
    if (pending.length === 0) throw new Error('review request does not end with the reviewed calls')
    let mode = config.mode
    if (mode === undefined && pending.some(call => call.text.includes('malformed'))) mode = 'malformed'
    else if (mode === undefined && pending.some(call => call.text.includes('failed'))) mode = 'failed'
    if (mode === 'failed') {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'review provider unavailable' } } }
      return
    }
    const args = JSON.stringify(mode === 'malformed'
      ? { risk: 'low', decision: 'deny' }
      : { verdicts: pending.map(call => verdict(call.number, mode === 'deny' || (mode === undefined && call.text.includes('denied')) ? 'deny' : 'allow')) })
    const id = ToolCallId('headless-verdict')
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name: 'verdict', argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'verdict', arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }, { prepend: true })
}
