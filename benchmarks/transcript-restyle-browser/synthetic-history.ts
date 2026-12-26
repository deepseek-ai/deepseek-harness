/** Synthetic current-generation history with Tool rows, and the replies streamed after it. */
import type { Context } from '@deepseek-ai/cordis'
import { createUnpublishedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { type SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'

/** Closed turns in the measured Session; the page opens with the newest ones and loads the rest. */
export const HISTORY_TURNS = 80
/** Identity of the measured Session, private to each isolated scaffold. */
export const SESSION_ID = 'benchmark-transcript-restyle'
/** One-turn Sessions that give the Session list rows to hover. */
export const LIST_SESSION_IDS = ['benchmark-list-a', 'benchmark-list-b', 'benchmark-list-c'] as const
/** Last text of every streamed reply. */
export const DONE = 'SYNTHETIC_REPLY_DONE'
/** Replay delay per stream chunk, in milliseconds. */
export const PACE_MS = 16

const SOURCE = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }
const ARGS = '{"path":"src/a.ts"}'

function prose(turn: number): string {
  const paragraph = `Turn ${String(turn)} synthetic analysis: the renderer measures every row, wraps mixed text 混合中文段落用于换行测量, and keeps \`inline code\` beside **bold** words. `
  // Blank lines between the items make Markdown wrap each one in a paragraph.
  const parts = [...Array.from({ length: 4 }, () => paragraph), Array.from({ length: 8 }, (_, i) => `- item ${String(i)}: ${paragraph.slice(0, 120)}`).join('\n\n')]
  if (turn % 4 === 0) parts.push('```ts\n' + Array.from({ length: 24 }, (_, i) => `const value${String(i)} = compute(${String(i)}, "${'x'.repeat(30)}")`).join('\n') + '\n```')
  if (turn % 6 === 0) parts.push('| a | b | c |\n|---|---|---|\n' + Array.from({ length: 8 }, (_, i) => `| ${String(i)} | ${paragraph.slice(0, 60)} | ${String(i * 3)} |`).join('\n'))
  return parts.join('\n\n')
}

/**
 * Create reasoning, Tool calls, prose, lists, code and tables without reading user data.
 * @param ctx - the benchmark case's Memory-mounted Context that provides the independent log.
 * @param id - Session identity.
 * @param turns - closed turns to write.
 * @returns Current Session JSONL accepted by the shared Web seeder.
 */
export async function syntheticHistory(ctx: Context, id: string, turns: number): Promise<string> {
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>(id) })
  for (let turn = 1; turn <= turns; turn++) {
    session.append('turn/start', { turn })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) session.append('system/message', { turn, step: 1, message: createSystemMessage('') }, { surfaceOp: 'append' })
    const user = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `Question ${String(turn)}: ` + '请检查宽度变化时的排版。 '.repeat(6) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    if (turn === 1) session.append('session/title', { title: id, messageSeqs: [user.seq], source: { kind: 'fallback' } })
    const callIds = [1, 2].map(call => brandString<ToolCallId>(`synthetic-call-${String(turn)}-${String(call)}`))
    session.append('assistant/message', {
      turn, step: 1, stream: [],
      message: createAssistantMessage({
        source: SOURCE,
        content: [
          { type: 'reasoning', text: 'Compare the synthetic module and test. '.repeat(10) },
          ...callIds.map(callId => ({ type: 'tool-call' as const, id: callId, name: 'synthetic_tool', arguments: ARGS })),
        ],
      }),
      usage: { inputTokens: 4000, outputTokens: 800 },
    }, { surfaceOp: 'append' })
    for (const callId of callIds) {
      const call = session.append('tool/call', { turn, step: 1, callId, name: 'synthetic_tool', arguments: ARGS })
      session.append('tool/result', { turn, step: 1, message: createToolResultMessage({
        callId, isError: false, content: [{ type: 'text', text: 'Synthetic tool output line.\n'.repeat(20) }],
      }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    }
    session.append('step/end', { turn, step: 1 })
    session.append('step/start', { turn, step: 2 })
    session.append('assistant/message', {
      turn, step: 2, stream: [],
      message: createAssistantMessage({ source: SOURCE, content: [{ type: 'text', text: prose(turn) }] }),
      usage: { inputTokens: 4000, outputTokens: 800 },
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 2 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const header = { type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 1700000000000, cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }
  return [JSON.stringify(header), ...(await session.readEvents()).map(event => JSON.stringify(event)), ''].join('\n')
}

/**
 * Create one paced reply that keeps adding paragraphs, list items and highlighted code lines.
 * @param short - stream {@link DONE} alone.
 * @returns Stream chunks ending in {@link DONE}.
 */
export function syntheticReply(short = false): StreamChunk[] {
  const text = short ? DONE : ['Synthetic reply with **bold** words and `inline code`. '.repeat(4),
    Array.from({ length: 10 }, (_, i) => `- streamed item ${String(i)} with \`code\``).join('\n'),
    '```ts\n' + Array.from({ length: 20 }, (_, i) => `const streamed${String(i)} = compute(${String(i)}, "text")`).join('\n') + '\n```',
    DONE].join('\n\n')
  const deltas = text.match(/[\s\S]{1,12}/g)!
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    ...deltas.map(delta => ({ type: 'text-delta' as const, index: 0, text: delta })),
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 4000, outputTokens: 800 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}
