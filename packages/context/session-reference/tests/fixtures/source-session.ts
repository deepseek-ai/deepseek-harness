/** Deterministic projected source shared by reference snapshot and Loader tests. */

import type { Context } from '@deepseek-ai/cordis'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { type SessionId } from '@deepseek-ai/dsh-session'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'

export const name = 'session-reference-source-fixture'
/** Real Store, data provider, and persistence backend: the source is stored like any live Session. */
export const inject = ['sessions', 'sessionData', 'sessionPersistence']

/**
 * Publish the source through the composition's own `sessionData` provider and
 * persistence backend, so a stored run records it like any live Session.
 * The source is unseeded and carries no `session/end-seed` marker; its assistant
 * message sits in a closed turn and step because the stored format requires it.
 * The header carries the workspace `cwd` because a stored snapshot role is
 * tokenized by it, and a fixed `createdAt` so the committed fixture keeps a
 * stable header.
 * @param ctx - fixture composition.
 */
export async function apply(ctx: Context): Promise<void> {
  const source = await createLiveSession(ctx, {
    id: brandString<SessionId>('reference-source'),
    meta: { cwd: process.cwd(), createdAt: 1_000 },
  })
  source.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'EARLY_SOURCE_FACT\n' + 'Historical detail 界.\n'.repeat(30)
      + 'x'.repeat(4096) + 'GIANT_LINE_MIDDLE_FACT' + 'y'.repeat(4096) }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  source.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'NESTED_REFERENCE_MUST_NOT_PROPAGATE' }],
    source: { kind: 'session-reference', form: 'recall', version: 1, references: [] },
  }), { surfaceOp: 'append' })
  source.append('turn/start', { turn: 1 })
  source.append('step/start', { turn: 1, step: 1 })
  source.append('assistant/message', {
    turn: 1,
    step: 1,
    stream: [],
    message: createMessage({
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'PRIVATE_REASONING_MUST_NOT_PROPAGATE' },
        { type: 'text', text: 'LATEST_SOURCE_FACT\nThe captured answer is forty-two.' },
      ],
      source: { kind: 'model', provider: 'fixture', model: 'fixture' },
    }),
  }, { surfaceOp: 'append' })
  source.append('step/end', { turn: 1, step: 1 })
  source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
}
