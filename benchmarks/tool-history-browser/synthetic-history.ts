/** Synthetic current-generation history whose turns are mostly Tool calls. */
import type { Context } from '@deepseek-ai/cordis'
import { createUnpublishedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { type SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'

/** Closed turns in the workload. */
export const HISTORY_TURNS = 120
const TOOL_STEPS = 4
const TOOLS_PER_STEP = 4
/** Tool results in the whole history. */
export const TOOL_RESULTS = HISTORY_TURNS * TOOL_STEPS * TOOLS_PER_STEP
/** Identity private to each isolated scaffold. */
export const SESSION_ID = 'benchmark-tool-history'
const SOURCE = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }

/** Each step calls the same four Tools: two keyed toolviews, the search toolview and the generic card. */
function toolCall(turn: number, step: number, index: number): { name: string; args: string; output: string } {
  const id = `${String(turn)}-${String(step)}-${String(index)}`
  switch (index) {
    case 0: return { name: 'bash', args: JSON.stringify({ command: `ls -la src/module-${id}`, description: 'List module files' }), output: 'total 8\nindex.ts\nmodule.test.ts\n'.repeat(6) }
    case 1: return { name: 'read', args: JSON.stringify({ file_path: `src/module-${id}/index.ts` }), output: Array.from({ length: 24 }, (_, line) => `${String(line + 1)}\tconst value${String(line)} = ${String(line)}`).join('\n') }
    case 2: return { name: 'grep', args: JSON.stringify({ pattern: `symbol${String(index)}`, path: 'src' }), output: `src/module-${id}/index.ts:3:symbol${String(index)}\n`.repeat(4) }
    default: return { name: 'synthetic_tool', args: JSON.stringify({ turn, step, index, payload: 'x'.repeat(80) }), output: 'Synthetic tool output line.\n'.repeat(12) }
  }
}

/**
 * Create turns of four Tool steps with four calls each, then a text answer, without reading user data.
 * @param ctx - benchmark Context with its own Memory provider mounted.
 * @returns Current Session JSONL accepted by the shared Web seeder.
 */
export async function syntheticHistory(ctx: Context): Promise<string> {
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>(SESSION_ID) })
  for (let turn = 1; turn <= HISTORY_TURNS; turn++) {
    session.append('turn/start', { turn })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) session.append('system/message', { turn, step: 1, message: createSystemMessage('') }, { surfaceOp: 'append' })
    const user = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `Synthetic change ${String(turn)}: inspect the modules and report. ` + 'Check the call sites. '.repeat(8) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    if (turn === 1) session.append('session/title', { title: 'SYNTHETIC_TOOL_HISTORY', messageSeqs: [user.seq], source: { kind: 'fallback' } })
    for (let step = 1; step <= TOOL_STEPS; step++) {
      if (step > 1) session.append('step/start', { turn, step })
      const calls = Array.from({ length: TOOLS_PER_STEP }, (_, index) => ({
        callId: brandString<ToolCallId>(`call-${String(turn)}-${String(step)}-${String(index)}`), ...toolCall(turn, step, index),
      }))
      session.append('assistant/message', {
        stream: [], turn, step, usage: { inputTokens: 6000, outputTokens: 200 },
        message: createAssistantMessage({
          source: SOURCE,
          content: [{ type: 'reasoning', text: `Run ${String(TOOLS_PER_STEP)} tools.` }, ...calls.map(call => ({ type: 'tool-call' as const, id: call.callId, name: call.name, arguments: call.args }))],
        }),
      }, { surfaceOp: 'append' })
      const events = calls.map(call => session.append('tool/call', { turn, step, callId: call.callId, name: call.name, arguments: call.args }))
      for (const [index, call] of calls.entries()) {
        session.append('tool/result', { turn, step, message: createToolResultMessage({
          callId: call.callId, isError: false, content: [{ type: 'text', text: call.output }],
        }) }, { surfaceOp: 'append', sourceEventSeqs: [events[index]!.seq] })
      }
      session.append('step/end', { turn, step })
    }
    const step = TOOL_STEPS + 1
    session.append('step/start', { turn, step })
    session.append('assistant/message', {
      stream: [], turn, step, usage: { inputTokens: 8000, outputTokens: 300 },
      message: createAssistantMessage({ source: SOURCE, content: [{ type: 'text', text: `Synthetic summary ${String(turn)}. ` + 'All checks passed. '.repeat(20) }] }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  return [JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 1700000000000, cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }), ...session.snapshotEvents().map(event => JSON.stringify(event)), ''].join('\n')
}
