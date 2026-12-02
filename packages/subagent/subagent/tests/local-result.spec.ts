/** Local result capture: fold errors and the diagnostic for how the accounting turn ended. */

import { describe, expect, it } from 'vitest'
import { SessionLogOffset, type SessionEvent, type TurnEndReason } from '@deepseek-ai/dsh-session'
import { captureLocalResult, foldLocalResult, type LocalActivation } from '../src/activation.ts'
import { AssistantOutputFold, finalAssistantOutput } from '../src/assistant-output.ts'

/** The fields result folding and capture read. */
function activation(failureAt?: SessionLogOffset): LocalActivation {
  return {
    kind: 'local', output: new AssistantOutputFold(), work: undefined,
    outputFailure: undefined, workFailure: undefined, structured: undefined, failureAt,
  } as LocalActivation
}

/** An event `Session.append` accepts but one fold cannot read. */
function malformed(event: object): SessionEvent {
  return JSON.parse(JSON.stringify(event)) as SessionEvent
}

const unreadableByStopReason = malformed({
  type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, outcome: 'canceled' },
})
const unreadableByOutput = malformed({ type: 'assistant/attempt', data: { turn: 1, step: 1 } })
const answer = malformed({ type: 'assistant/message', data: { stream: [], message: { content: [{ type: 'text', text: 'answer' }] } } })

/** One turn that entered a model step and then ended with `reason`. */
function turn(reason: TurnEndReason): SessionEvent[] {
  return [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1, reason } },
  ] as SessionEvent[]
}

describe('local result failure diagnostic', () => {
  it('names the code and HTTP status of the failure that ended the turn, without its message', () => {
    const subject = activation()
    for (const event of turn({ kind: 'error', error: { message: 'raw provider body', code: 'RATE_LIMIT', status: 429 } })) {
      foldLocalResult(subject, event)
    }

    expect(captureLocalResult(subject)).toEqual({
      output: [], stopReason: 'error', diagnostic: 'Subagent failure (code: RATE_LIMIT; HTTP status: 429)',
    })
  })

  it('omits the HTTP status a failure did not record', () => {
    const subject = activation()
    for (const event of turn({ kind: 'error', error: { message: 'disk full', code: 'UNKNOWN' } })) foldLocalResult(subject, event)

    expect(captureLocalResult(subject).diagnostic).toBe('Subagent failure (code: UNKNOWN)')
  })

  it('says when the user stopped the turn', () => {
    const subject = activation()
    for (const event of turn({ kind: 'aborted', reason: { kind: 'user' } })) foldLocalResult(subject, event)

    expect(captureLocalResult(subject)).toEqual({
      output: [], stopReason: 'aborted', diagnostic: 'The user stopped this subagent.',
    })
  })

  it('adds no diagnostic to other endings or to a live failure without a committed turn ending', () => {
    const truncated = activation()
    for (const event of turn({ kind: 'max-tokens' })) foldLocalResult(truncated, event)
    const stoppedByParent = activation()
    for (const event of turn({ kind: 'aborted', reason: { kind: 'parent' } })) foldLocalResult(stoppedByParent, event)
    const live = activation(SessionLogOffset(0))

    expect(captureLocalResult(truncated)).toEqual({ output: [], stopReason: 'max-tokens' })
    expect(captureLocalResult(stoppedByParent)).toEqual({ output: [], stopReason: 'aborted' })
    expect(captureLocalResult(live)).toEqual({ output: [], stopReason: 'error' })
  })

  it('does not name an earlier failure after a later live failure', () => {
    const subject = activation(SessionLogOffset(4))
    for (const event of turn({ kind: 'error', error: { message: 'busy', code: 'RATE_LIMIT', status: 429 } })) {
      foldLocalResult(subject, event)
    }

    expect(captureLocalResult(subject)).toEqual({ output: [], stopReason: 'error' })
  })
})

describe('local result fold failures', () => {
  it('settles an epoch that committed no event as completed with no output', () => {
    expect(captureLocalResult(activation())).toEqual({ output: [], stopReason: 'completed' })
  })

  it('rethrows the first error the stop-reason fold threw', () => {
    const subject = activation()
    foldLocalResult(subject, unreadableByStopReason)
    const first = subject.workFailure
    foldLocalResult(subject, unreadableByStopReason)

    expect(subject.workFailure).toBe(first)
    expect(() => captureLocalResult(subject)).toThrow(TypeError)
  })

  it('keeps folding output after the stop-reason fold failed, and skips that fold after a live failure', () => {
    const subject = activation(SessionLogOffset(0))
    foldLocalResult(subject, unreadableByStopReason)
    foldLocalResult(subject, answer)

    expect(captureLocalResult(subject)).toEqual({ output: [{ type: 'text', text: 'answer' }], stopReason: 'error' })
  })

  it('rethrows the output fold error ahead of the stop-reason fold error', () => {
    const subject = activation()
    foldLocalResult(subject, unreadableByStopReason)
    foldLocalResult(subject, unreadableByOutput)
    foldLocalResult(subject, answer)
    let expected: unknown
    try { finalAssistantOutput([unreadableByStopReason, unreadableByOutput, answer]) } catch (error: unknown) { expected = error }

    expect(expected).toBeInstanceOf(TypeError)
    expect(() => captureLocalResult(subject)).toThrow((expected as TypeError).message)
  })
})
