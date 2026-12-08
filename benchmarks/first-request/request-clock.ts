/** Compiled synthetic model for the shipped sdk profile: each reply is the wall-clock time its request arrived. */

import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'

class RequestClock extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, contextWindow: 1_000_000 })
  }

  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    // Epoch milliseconds in the same clock the worker reads, so the worker can subtract its submission time.
    const text = String(performance.timeOrigin + performance.now())
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** Loader plugin identity. */
export const name = 'first-request-benchmark-model'
/** The synthetic provider requires the production LLM registry. */
export const inject = ['llm']

/**
 * Register the synthetic provider without changing any runtime services or tools.
 * @param ctx - profile-owned plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.llm.registerAdapter(['bench'], new RequestClock()))
}
