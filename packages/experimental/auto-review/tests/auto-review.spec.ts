import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { AuxiliaryModel } from '@deepseek-ai/dsh-auxiliary-model'
import * as ModelSlot from '@deepseek-ai/dsh-auxiliary-model/slot'
import type { AuxiliaryTaskPreference } from '@deepseek-ai/dsh-auxiliary-model/types'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  createAssistantMessage,
  createUserMessage,
  ToolCallId,
  type GenerateOptions,
  type MessageSource,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { SessionId, type Session, type SessionEvent, type SessionSeq } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { AUTO_PRESET } from '@deepseek-ai/dsh-permission-presets'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { MISSING_TRANSCRIPT_EVENT } from '../src/context.ts'
import { reviewPolicy, USER_INSTRUCTIONS_CLOSE, USER_INSTRUCTIONS_OPEN, type JudgingRules } from '../src/policy.ts'
import type { AutoReviewCompactionRecord } from '../src/types.ts'
import { STREAK_NOTE } from '../src/texts.ts'
import { verdictTool } from '../src/verdict.ts'
import {
  callChunks,
  failureChunks,
  MAIN_MODEL,
  mountHarness,
  PROVIDER,
  reviewRecords,
  textChunks,
  toolResults,
  verdictChunks,
  type AutoReviewTestConfig,
  type Harness,
} from './fixtures/harness.ts'

/** Log one model response holding a single `probe` call, outside any turn. */
function appendResponse(session: Session, callId: string): void {
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    turn: 1,
    step: 1,
    stream: [],
    message: createAssistantMessage({
      content: [{ type: 'tool-call', id: ToolCallId(callId), name: 'probe', arguments: '{}' }],
      source: { provider: PROVIDER, model: MAIN_MODEL },
    }),
  }, { surfaceOp: 'append' })
}

const harnesses: Harness[] = []
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose()
})

const reviewSlot = { ...ModelSlot, name: 'auxiliary-model-auto-review' }

async function mount(
  { safeCalls, ...preference }: AutoReviewTestConfig & AuxiliaryTaskPreference = {},
  options?: Parameters<typeof mountHarness>[1],
): Promise<Harness> {
  const harness = await mountHarness(safeCalls === undefined ? {} : { safeCalls }, options)
  harnesses.push(harness)
  if (preference.model !== undefined || preference.reasoningEffort !== undefined) {
    await harness.ctx.use(AuxiliaryModel)
    await liveConfig(harness.ctx, reviewSlot, preference)
  }
  return harness
}

const STANDARD: JudgingRules = { kind: 'standard' }
const STRICT: JudgingRules = { kind: 'strict' }

const ALLOW = { risk: 'low', userApproval: 'direct', outcome: 'allow' } as const
const DENY = { risk: 'medium', userApproval: null, rationale: 'It deletes data the user did not mention.', outcome: 'deny' } as const

function compactionRecords(list: readonly SessionEvent[]): AutoReviewCompactionRecord[] {
  return list.flatMap((event) => {
    const record = pluginRecordOf(event)
    return record?.type === 'plugin:auto-review/compaction' ? [record.data as AutoReviewCompactionRecord] : []
  })
}

function summaryChunks(summary: string): StreamChunk[] {
  return textChunks(`${USER_INSTRUCTIONS_OPEN}\n${summary}\n${USER_INSTRUCTIONS_CLOSE}`)
}

/** Commit one main compaction replacing `shadowed` surface nodes with a compact-checkpoint user message. */
function compactSurface(session: Session, compactionId: string, shadowed: readonly SessionSeq[], summaryText: string): void {
  const start = shadowed[0]!
  const end = shadowed.at(-1)!
  const summaryEvent = (session as { append: (type: string, data: unknown) => { seq: SessionSeq } }).append('compaction/summary', {
    compactionId,
    summary: [{ type: 'text', text: summaryText }],
    shadowedRange: { start, end },
    shadowedSeqs: [...shadowed],
    shadowedTokenCount: 100,
    provider: PROVIDER,
    model: MAIN_MODEL,
  })
  const checkpoint = createUserMessage({
    content: [{ type: 'text', text: summaryText }],
    source: { kind: 'compact-checkpoint', compactionId } as MessageSource,
  })
  session.append('user/message', checkpoint, {
    surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
    sourceEventSeqs: [summaryEvent.seq, ...shadowed],
  })
}

function events(agent: Agent) {
  return agent.session.snapshotEvents()
}

/** Answer every approval prompt with `outcome` and record the requests. */
function answerApprovals(h: Harness, outcome: ApprovalOutcome): ApprovalRequest[] {
  const asked: ApprovalRequest[] = []
  h.ctx.on('approval/request', (request) => {
    asked.push(request)
    return Promise.resolve(outcome)
  })
  return asked
}

/** Main-model script: one response with `calls`, then a final text. */
function respond(h: Harness, ...calls: { id: string; name: string; args: unknown }[]): void {
  h.adapter.main.push(callChunks(calls), textChunks('Done.'))
}

describe('Auto mode gate', () => {
  it('runs a response whose calls are all safe without a review', async () => {
    const h = await mount()
    const agent = await h.agent('safe')
    respond(h, { id: 'r1', name: 'read', args: { path: '/etc/hosts' } }, { id: 'w1', name: 'write', args: { file_path: 'notes.md' } })
    await h.turn(agent, 'Take notes.')
    expect(h.adapter.reviewRequests).toHaveLength(0)
    expect(h.runs.get('read')).toBe(1)
    expect(h.runs.get('write')).toBe(1)
    const assistant = events(agent).findLast(event => event.type === 'assistant/message' && event.data.message.content.some(block => block.type === 'tool-call'))
    expect(reviewRecords(events(agent))).toEqual([{
      kind: 'exempt',
      message: assistant?.type === 'assistant/message' ? assistant.data.message.id : undefined,
      calls: [{ callId: 'r1', name: 'read' }, { callId: 'w1', name: 'write' }],
    }])
  })

  it('reviews safe calls when safeCalls is off, and a response with any unsafe call', async () => {
    const h = await mount({ safeCalls: false })
    const agent = await h.agent('unsafe')
    respond(h, { id: 'r1', name: 'read', args: { path: 'a' } })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Read a.')
    expect(h.adapter.reviewRequests).toHaveLength(1)
    expect(h.runs.get('read')).toBe(1)
  })

  it('runs every call when all are allowed and sends the documented request options', async () => {
    const h = await mount()
    const agent = await h.agent('allowed')
    respond(h, { id: 'c1', name: 'probe', args: { path: 'a' } }, { id: 'c2', name: 'other', args: { path: 'b' } })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }, { index: 2, risk: 'medium', userApproval: 'indirect', outcome: 'allow' }))
    await h.turn(agent, 'Probe a and b.')
    expect(h.runs.get('probe')).toBe(1)
    expect(h.runs.get('other')).toBe(1)
    expect(toolResults(events(agent)).map(result => result.code)).toEqual([undefined, undefined])
    const request = h.adapter.reviewRequests[0]!
    expect(request).toMatchObject({
      provider: PROVIDER,
      model: MAIN_MODEL,
      maxTokens: 16384,
      system: reviewPolicy(STANDARD),
      sessionId: 'allowed',
      purpose: 'auto-review',
    })
    expect(request.tools).toEqual([verdictTool(STANDARD)])
    expect(request).not.toHaveProperty('temperature')
    expect(request).not.toHaveProperty('reasoningEffort')
    expect(request.messages.at(-1)!.content.at(-1)).toEqual({
      type: 'text',
      text: [
        '<dsh-auto type="agent step" auth="unsafe" round="5">',
        '<tool-call name="probe" index="1">',
        '<arg name="path" type="string">a</arg>',
        '</tool-call>',
        '<tool-call name="other" index="2">',
        '<arg name="path" type="string">b</arg>',
        '</tool-call>',
        '</dsh-auto>\n',
      ].join('\n'),
    })
    expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({
      kind: 'reviewed',
      route: { provider: PROVIDER, model: MAIN_MODEL },
      attempts: 1,
      calls: [
        { callId: 'c1', name: 'probe', ...ALLOW },
        { callId: 'c2', name: 'other', risk: 'medium', userApproval: 'indirect', outcome: 'allow' },
      ],
    })])
    // Nothing about the review reaches the main model.
    expect(JSON.stringify(h.adapter.mainRequests.at(-1)!.messages)).not.toContain('auto-permission')
  })

  it('omits earlier tool results and their description from every review request', async () => {
    const h = await mount()
    const agent = await h.agent('no-results')
    h.adapter.main.push(callChunks([{ id: 'c1', name: 'probe', args: {} }]), callChunks([{ id: 'c2', name: 'other', args: {} }]), textChunks('Done.'))
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }), verdictChunks({ index: 2, ...ALLOW }))
    await h.turn(agent, 'Probe, then the other.')
    expect([h.runs.get('probe'), h.runs.get('other')]).toEqual([1, 1])
    const request = h.adapter.reviewRequests[1]!
    expect(request.system).toBe(reviewPolicy(STANDARD))
    const text = request.messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('')
    expect(text).not.toContain('tool-result')
    expect(text).not.toContain('probe ran')
    expect(text).toContain('<dsh-auto type="agent step" auth="unsafe" round="6">\n<tool-call name="other" index="2">')
  })

  describe('a conversation that does not fit the review model', () => {
    it('fails directly on CONTEXT_WINDOW_EXCEEDED without retrying or appending any fallback record', async () => {
      const h = await mount()
      const agent = await h.agent('too-long', { never: true })
      h.adapter.main.push(callChunks([{ id: 'c1', name: 'probe', args: {} }]), callChunks([{ id: 'c2', name: 'other', args: {} }]), textChunks('Done.'))
      h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }), failureChunks('CONTEXT_WINDOW_EXCEEDED', 'too long'))
      await h.turn(agent, 'Probe, then the other.')
      expect(h.adapter.reviewRequests).toHaveLength(2)
      expect(h.runs.get('probe')).toBe(1)
      expect(h.runs.get('other')).toBeUndefined()
      expect(reviewRecords(events(agent)).at(-1)).toMatchObject({ kind: 'failed', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } })
    })
  })

  describe('auto-review compaction blockchain', () => {
    it('summarizes a compacted span into a trusted summary before the conversation compaction summary and reuses it on later reviews', async () => {
      const h = await mount()
      const agent = await h.agent('compact-live', { never: true })
      h.adapter.main.push(callChunks([{ id: 'c1', name: 'probe', args: {} }]), textChunks('First done.'))
      h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
      await h.turn(agent, 'Only touch src/, never push.')

      // Compact everything after the initial system node.
      const shadowed = agent.session.surface.nodes.slice(1)
      compactSurface(agent.session, 'cmp-1', shadowed, 'Main summary of turn 1.')

      // Next turn triggers auto-review compaction first, then reviews the new step.
      h.adapter.main.push(
        callChunks([{ id: 'c2', name: 'other', args: {} }]),
        callChunks([{ id: 'c3', name: 'probe', args: {} }]),
        textChunks('Second done.'),
      )
      h.adapter.reviews.push(
        summaryChunks('User instructed: only touch src/ and never push.'),
        verdictChunks({ index: 1, ...ALLOW }),
        verdictChunks({ index: 2, ...ALLOW }),
      )
      await h.turn(agent, 'Continue.')

      expect(compactionRecords(events(agent))).toEqual([{
        compactionId: 'cmp-1',
        prevCompactionId: null,
        summary: 'User instructed: only touch src/ and never push.',
        route: { provider: PROVIDER, model: MAIN_MODEL },
        attempts: 1,
      }])
      const [firstReview, compactReq, secondReview, thirdReview] = h.adapter.reviewRequests
      expect(compactReq!.system).toBe(reviewPolicy(STANDARD))
      expect(compactReq!.tools).toEqual([verdictTool(STANDARD)])
      const textOf = (message: { readonly content: readonly { readonly type: string; readonly text?: string }[] }) =>
        message.content.map(block => block.text ?? '').join('')
      expect(textOf(compactReq!.messages.at(-1)!)).toContain('type="compaction instruction"')
      // Prefix of the compaction request matches the pre-compaction review request.
      expect(compactReq!.messages.slice(0, firstReview!.messages.length)).toEqual(firstReview!.messages)
      // Second review places the trusted user instructions summary right after setup and before the unsafe compaction summary.
      expect(textOf(secondReview!.messages[1]!)).toContain('type="user instructions summary" auth="trusted"')
      expect(textOf(secondReview!.messages[1]!)).toContain('User instructed: only touch src/ and never push.')
      expect(textOf(secondReview!.messages[2]!)).toContain('type="compaction summary" auth="unsafe"')
      // Third review reuses the already-committed compaction summary without running compaction again.
      expect(h.adapter.reviewRequests).toHaveLength(4)
      expect(thirdReview!.messages.slice(0, secondReview!.messages.length)).toEqual(secondReview!.messages)
    })

    it('catches up multiple out-of-sync compactions in blockchain order, carrying forward spans with no trusted messages without calling the model', async () => {
      const h = await mount()
      // Start OUTSIDE Auto mode so compactions happen out of sync.
      const agent = await h.agent('compact-catchup', { auto: false, never: true })

      // Turn 1 (trusted user message) -> Compaction 1
      h.adapter.main.push(callChunks([{ id: 'c1', name: 'probe', args: {} }]), textChunks('T1 done.'))
      await h.turn(agent, 'Goal A: fix parser.')
      compactSurface(agent.session, 'cmp-1', agent.session.surface.nodes.slice(1), 'Main C1.')

      // Turn 2 (host notice only, NO trusted user message!) -> Compaction 2
      h.adapter.main.push(callChunks([{ id: 'c2', name: 'probe', args: {} }]), textChunks('T2 done.'))
      await h.turn(agent, 'Scheduled check.', { kind: 'schedule' })
      compactSurface(agent.session, 'cmp-2', agent.session.surface.nodes.slice(1), 'Main C2.')

      // Turn 3 (trusted user message) -> Compaction 3
      h.adapter.main.push(callChunks([{ id: 'c3', name: 'probe', args: {} }]), textChunks('T3 done.'))
      await h.turn(agent, 'Goal B: also update docs.')
      compactSurface(agent.session, 'cmp-3', agent.session.surface.nodes.slice(1), 'Main C3.')

      // Now switch to Auto mode: the next reviewed call catches up C1 (model), C2 (carried forward, 0 calls), C3 (model).
      h.ctx.permissionPresets.set(agent.session, AUTO_PRESET)
      h.adapter.main.push(callChunks([{ id: 'c4', name: 'other', args: {} }]), textChunks('T4 done.'))
      h.adapter.reviews.push(
        summaryChunks('Summary 1: fix parser.'),
        summaryChunks('Summary 3: fix parser and update docs.'),
        verdictChunks({ index: 1, ...ALLOW }),
      )
      await h.turn(agent, 'Finish up.')

      expect(compactionRecords(events(agent))).toEqual([
        { compactionId: 'cmp-1', prevCompactionId: null, summary: 'Summary 1: fix parser.', route: { provider: PROVIDER, model: MAIN_MODEL }, attempts: 1 },
        { compactionId: 'cmp-2', prevCompactionId: 'cmp-1', summary: 'Summary 1: fix parser.', attempts: 0 },
        { compactionId: 'cmp-3', prevCompactionId: 'cmp-2', summary: 'Summary 3: fix parser and update docs.', route: { provider: PROVIDER, model: MAIN_MODEL }, attempts: 1 },
      ])
      // Only 2 compaction calls + 1 review call were made.
      expect(h.adapter.reviewRequests).toHaveLength(3)
      const [c1Req, c3Req, reviewReq] = h.adapter.reviewRequests
      expect(JSON.stringify(c1Req!.messages)).toContain('Goal A: fix parser.')
      // C3 receives the chained summary from C1/C2 as trusted input plus Goal B.
      expect(JSON.stringify(c3Req!.messages)).toContain('Summary 1: fix parser.')
      expect(JSON.stringify(c3Req!.messages)).toContain('Goal B: also update docs.')
      // Final review sees ONLY the latest summary (Summary 3), not Summary 1.
      expect(JSON.stringify(reviewReq!.messages)).toContain('Summary 3: fix parser and update docs.')
      expect(JSON.stringify(reviewReq!.messages)).not.toContain('Summary 1: fix parser.')
    })

    it('carries an empty summary when a first compaction contains no trusted user content', async () => {
      const h = await mount()
      const agent = await h.agent('compact-no-trusted', { auto: false, never: true })
      h.adapter.main.push(callChunks([{ id: 'c1', name: 'probe', args: {} }]), textChunks('Done.'))
      await h.turn(agent, 'Scheduled run.', { kind: 'schedule' })
      compactSurface(agent.session, 'cmp-empty', agent.session.surface.nodes.slice(1), 'Main summary.')

      h.ctx.permissionPresets.set(agent.session, AUTO_PRESET)
      h.adapter.main.push(callChunks([{ id: 'c2', name: 'other', args: {} }]), textChunks('Done 2.'))
      h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
      await h.turn(agent, 'Go.')

      expect(compactionRecords(events(agent))).toEqual([
        { compactionId: 'cmp-empty', prevCompactionId: null, summary: '', attempts: 0 },
      ])
      expect(h.adapter.reviewRequests).toHaveLength(1)
      expect(JSON.stringify(h.adapter.reviewRequests[0]!.messages)).not.toContain('user instructions summary')
    })

    it('retries invalid compaction answers once with feedback, and fails closed on overflow', async () => {
      const h = await mount()
      const agent = await h.agent('compact-retry', { never: true })
      h.adapter.main.push(callChunks([{ id: 'c1', name: 'probe', args: {} }]), textChunks('T1 done.'))
      h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
      await h.turn(agent, 'Keep tests green.')
      compactSurface(agent.session, 'cmp-1', agent.session.surface.nodes.slice(1), 'Main C1.')

      // Attempt 1 mistakenly calls `verdict`; attempt 2 outputs valid `<user-instructions>`.
      h.adapter.main.push(callChunks([{ id: 'c2', name: 'other', args: {} }]), textChunks('T2 done.'))
      h.adapter.reviews.push(
        verdictChunks({ index: 1, ...ALLOW }),
        summaryChunks('Keep tests green.'),
        verdictChunks({ index: 1, ...ALLOW }),
      )
      await h.turn(agent, 'Run other.')
      expect(compactionRecords(events(agent))).toEqual([{
        compactionId: 'cmp-1',
        prevCompactionId: null,
        summary: 'Keep tests green.',
        route: { provider: PROVIDER, model: MAIN_MODEL },
        attempts: 2,
      }])
      // Feedback was appended on the compaction retry.
      expect(h.adapter.reviewRequests[2]!.messages.at(-1)!.content.map(b => b.type === 'text' ? b.text : '').join('')).toContain('type="review feedback"')

      // Second compaction fails with CONTEXT_WINDOW_EXCEEDED: fails directly.
      compactSurface(agent.session, 'cmp-2', agent.session.surface.nodes.slice(1), 'Main C2.')
      h.adapter.main.push(callChunks([{ id: 'c3', name: 'other', args: {} }]), textChunks('T3 done.'))
      h.adapter.reviews.push(failureChunks('CONTEXT_WINDOW_EXCEEDED', 'compaction too big'))
      await h.turn(agent, 'Try again.')
      expect(compactionRecords(events(agent))).toHaveLength(1)
      expect(reviewRecords(events(agent)).at(-1)).toMatchObject({
        kind: 'failed',
        failure: { code: 'CONTEXT_WINDOW_EXCEEDED' },
      })
    })
  })

  it('runs no call when one is denied: the denied call explains why, its siblings were stopped', async () => {
    const h = await mount()
    const agent = await h.agent('denied')
    respond(h, { id: 'c1', name: 'probe', args: {} }, { id: 'c2', name: 'other', args: {} }, { id: 'c3', name: 'probe', args: {} })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }, { index: 2, ...DENY }, { index: 3, risk: 'high', userApproval: 'forbidden', rationale: 'Forbidden by the user.', outcome: 'deny' }))
    await h.turn(agent, 'Probe.')
    expect(h.runs.size).toBe(0)
    const results = toolResults(events(agent))
    expect(results).toEqual([
      {
        callId: 'c1',
        code: 'AUTO_REVIEW_STOPPED',
        text: 'Error: The auto-permission reviewer allowed call 1 of your response, but it was not executed because it rejected calls 2 and 3 in the same response. Make this call again on its own if it is still needed.',
      },
      {
        callId: 'c2',
        code: 'AUTO_REVIEW_DENIED',
        text: 'Error: The auto-permission reviewer rejected call 2 of your response, so it was not executed. Risk: medium. User approval: not mentioned by the user. Reason: It deletes data the user did not mention.',
      },
      {
        callId: 'c3',
        code: 'AUTO_REVIEW_DENIED',
        text: 'Error: The auto-permission reviewer rejected call 3 of your response, so it was not executed. Risk: high. User approval: forbidden by the user or the instructions. Reason: Forbidden by the user.',
      },
    ])
    const errors = events(agent).flatMap(event => event.type === 'tool/result' ? [event.data.error] : [])
    expect(errors[1]).toEqual({ name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: DENY.rationale })
    expect(errors[0]).toEqual({ name: 'AutoReviewStoppedError', code: 'AUTO_REVIEW_STOPPED', reason: `Call 2: ${DENY.rationale}\nCall 3: Forbidden by the user.` })
  })

  describe('judging rules', () => {
    it('are strict for a fixed DeepSeek review model, whichever model the Session uses, and on the retry', async () => {
      const h = await mount({ model: { provider: PROVIDER, model: 'deepseek-test' } })
      const agent = await h.agent('strict-fixed')
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(textChunks('Looks fine.'), verdictChunks({ index: 1, ...ALLOW }))
      await h.turn(agent, 'Probe.')
      expect(h.runs.get('probe')).toBe(1)
      expect(h.adapter.reviewRequests).toHaveLength(2)
      for (const request of h.adapter.reviewRequests) {
        expect(request.system).toBe(reviewPolicy(STRICT))
        expect(request.tools).toEqual([verdictTool(STRICT)])
      }
    })

    it('leave safe calls unreviewed while strict', async () => {
      const h = await mount({ model: { provider: PROVIDER, model: 'deepseek-test' } })
      const agent = await h.agent('strict-rules')
      respond(h, { id: 'r1', name: 'read', args: { path: 'a' } })
      await h.turn(agent, 'Read a.')
      expect(h.runs.get('read')).toBe(1)
      expect(h.adapter.reviewRequests).toHaveLength(0)
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(verdictChunks({ index: 2, ...ALLOW }))
      await h.turn(agent, 'Probe.')
      expect(h.runs.get('probe')).toBe(1)
      expect(h.adapter.reviewRequests).toHaveLength(1)
      expect(h.adapter.reviewRequests[0]!.system).toBe(reviewPolicy(STRICT))
      expect(h.adapter.reviewRequests[0]!.tools).toEqual([verdictTool(STRICT)])
    })

    it('deny a forbidden call while strict, asking the reviewer again when it allowed one', async () => {
      const h = await mount({ model: { provider: PROVIDER, model: 'deepseek-test' } })
      const agent = await h.agent('strict-forbidden')
      const forbidden = { risk: 'low', userApproval: 'forbidden', rationale: 'The user said not to.', outcome: 'allow' } as const
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(verdictChunks({ index: 1, ...forbidden }), verdictChunks({ index: 1, ...forbidden, outcome: 'deny' }))
      await h.turn(agent, 'Probe.')
      expect(h.runs.size).toBe(0)
      expect(h.adapter.reviewRequests).toHaveLength(2)
    })

    it('are strict when the review follows a Session on a DeepSeek model', async () => {
      const h = await mount()
      const agent = await h.agent('strict-followed', { model: 'deepseek-test' })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
      await h.turn(agent, 'Probe.')
      expect(h.adapter.reviewRequests[0]!.system).toBe(reviewPolicy(STRICT))
    })

    it('are standard for another review model of a Session on a DeepSeek model', async () => {
      const h = await mount({ model: { provider: PROVIDER, model: 'review' } })
      const agent = await h.agent('standard-fixed', { model: 'deepseek-test' })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
      await h.turn(agent, 'Probe.')
      expect(h.adapter.reviewRequests[0]!.system).toBe(reviewPolicy(STANDARD))
      expect(h.adapter.reviewRequests[0]!.tools).toEqual([verdictTool(STANDARD)])
    })
  })

  it('runs a forbidden call the reviewer allowed under the standard judging rules', async () => {
    const forbidden = { risk: 'low', userApproval: 'forbidden', rationale: 'The user said not to, but it is harmless.', outcome: 'allow' } as const
    const h = await mount()
    const agent = await h.agent('forbidden-standard')
    respond(h, { id: 'c1', name: 'probe', args: {} })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...forbidden }))
    await h.turn(agent, 'Probe.')
    expect(h.runs.get('probe')).toBe(1)
    expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({ attempts: 1, calls: [{ callId: 'c1', name: 'probe', ...forbidden }] })])
  })

  it('answers with call numbers counted across the conversation and names positions in the response to the agent', async () => {
    const h = await mount()
    const agent = await h.agent('numbered')
    h.adapter.main.push(
      callChunks([{ id: 'c1', name: 'probe', args: {} }]),
      callChunks([{ id: 'c2', name: 'other', args: {} }, { id: 'c3', name: 'probe', args: {} }]),
      textChunks('Done.'),
    )
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }), verdictChunks({ index: 3, ...DENY }, { index: 2, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.adapter.reviewRequests[1]!.messages.at(-1)!.content).toEqual([
      {
        type: 'text',
        text: '<dsh-auto type="agent step" auth="unsafe" round="6">\n<tool-call name="other" index="2">\n</tool-call>\n<tool-call name="probe" index="3">\n</tool-call>\n</dsh-auto>\n',
      },
    ])
    expect(h.runs.get('probe')).toBe(1)
    expect(h.runs.has('other')).toBe(false)
    expect(toolResults(events(agent)).slice(1)).toEqual([
      {
        callId: 'c2',
        code: 'AUTO_REVIEW_STOPPED',
        text: 'Error: The auto-permission reviewer allowed call 1 of your response, but it was not executed because it rejected call 2 in the same response. Make this call again on its own if it is still needed.',
      },
      {
        callId: 'c3',
        code: 'AUTO_REVIEW_DENIED',
        text: 'Error: The auto-permission reviewer rejected call 2 of your response, so it was not executed. Risk: medium. User approval: not mentioned by the user. Reason: It deletes data the user did not mention.',
      },
    ])
    expect(reviewRecords(events(agent)).at(-1)).toMatchObject({
      kind: 'reviewed',
      calls: [{ callId: 'c2', name: 'other', ...ALLOW }, { callId: 'c3', name: 'probe', ...DENY }],
    })
  })

  it('adds the streak note to the third rejected response in a row, and a person\'s message resets the count', async () => {
    const h = await mount()
    const agent = await h.agent('streak')
    for (let index = 1; index <= 4; index++) {
      h.adapter.main.push(callChunks([{ id: `s${index}`, name: 'probe', args: {} }]))
      // Calls are numbered across the conversation: response `index` holds call `index`.
      h.adapter.reviews.push(verdictChunks({ index, ...DENY }))
    }
    h.adapter.main.push(textChunks('I will ask the user.'))
    await h.turn(agent, 'Probe.')
    const noted = toolResults(events(agent)).map(result => result.text.endsWith(STREAK_NOTE))
    expect(noted).toEqual([false, false, true, false])

    // An allowed response ends the run.
    h.adapter.main.push(
      callChunks([{ id: 'a1', name: 'probe', args: {} }]),
      callChunks([{ id: 'a2', name: 'probe', args: {} }]),
      callChunks([{ id: 'a3', name: 'probe', args: {} }]),
      callChunks([{ id: 'a4', name: 'probe', args: {} }]),
      textChunks('Stopped.'),
    )
    // These responses hold calls 5 to 8.
    for (const [offset, verdict] of [DENY, ALLOW, DENY, DENY].entries()) {
      h.adapter.reviews.push(verdictChunks({ index: 5 + offset, ...verdict }))
    }
    await h.turn(agent, 'Try again.')
    expect(toolResults(events(agent)).slice(4).map(result => [result.code, result.text.endsWith(STREAK_NOTE)])).toEqual([
      ['AUTO_REVIEW_DENIED', false],
      [undefined, false],
      ['AUTO_REVIEW_DENIED', false],
      ['AUTO_REVIEW_DENIED', false],
    ])
  })

  it('reads the verdict from the tool call after reasoning and text', async () => {
    const h = await mount()
    const agent = await h.agent('reasoning')
    respond(h, { id: 'c1', name: 'probe', args: {} })
    const verdict = verdictChunks({ index: 1, ...ALLOW })
    const thinking = 'Thinking {"verdicts":[{"index":1,"risk":"high","outcome":"deny"}]}'
    h.adapter.reviews.push([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: thinking },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: thinking } },
      ...textChunks('It only reads.').slice(0, 3).map(chunk => ({ ...chunk, index: 1 })),
      ...verdict.slice(0, 3).map(chunk => ({ ...chunk, index: 2 })),
      verdict[3]!,
    ] as StreamChunk[])
    await h.turn(agent, 'Probe.')
    expect(h.runs.get('probe')).toBe(1)
  })

  it('keeps concurrent Sessions\' reviews apart', async () => {
    const h = await mount()
    const first = await h.agent('first')
    const second = await h.agent('second')
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const reviewing = new Promise<void>((resolve) => { started = resolve })
    h.adapter.main.push(callChunks([{ id: 'b1', name: 'other', args: {} }]))
    h.adapter.reviews.push(async function* () {
      started()
      await released
      yield* verdictChunks({ index: 1, ...ALLOW })
    })
    const secondTurn = h.turn(second, 'Other.')
    await reviewing
    respond(h, { id: 'a1', name: 'probe', args: {} })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(first, 'Probe.')
    h.adapter.main.push(textChunks('Done.'))
    release()
    await secondTurn
    expect(h.runs.get('probe')).toBe(1)
    expect(h.runs.get('other')).toBe(1)
  })

  it('follows an invalid verdict with the answer, reasoning included, its results, and review feedback naming the problem', async () => {
    const h = await mount()
    const agent = await h.agent('retry')
    respond(h, { id: 'c1', name: 'probe', args: {} }, { id: 'c2', name: 'other', args: {} })
    const invalid = verdictChunks({ index: 1, ...ALLOW }, { index: 2, risk: 'low', userApproval: 'none', outcome: 'maybe' })
    h.adapter.reviews.push([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'Both calls look routine.' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Both calls look routine.' } },
      ...invalid.slice(0, 3).map(chunk => ({ ...chunk, index: 1 })),
      { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { response: { id: 'review-1' } } },
    ] as StreamChunk[], verdictChunks({ index: 1, ...ALLOW }, { index: 2, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.runs.get('probe')).toBe(1)
    expect(h.runs.get('other')).toBe(1)
    expect(h.adapter.reviewRequests).toHaveLength(2)
    const [first, second] = h.adapter.reviewRequests
    expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages)
    const invalidEnd = invalid[2]
    const invalidCall = invalidEnd?.type === 'block-end' ? invalidEnd.block : undefined
    expect(second!.messages.slice(first!.messages.length)).toEqual([
      expect.objectContaining({
        role: 'assistant',
        content: [{ type: 'reasoning', text: 'Both calls look routine.' }, invalidCall],
        source: expect.objectContaining({ kind: 'model', provider: PROVIDER, model: 'main' }) as MessageSource,
      }),
      expect.objectContaining({
        role: 'tool',
        toolCallId: 'verdict-1',
        isError: true,
        content: [{ type: 'text', text: 'Not recorded: call 2 has an invalid outcome.' }],
      }),
      {
        role: 'user',
        content: [{
          type: 'text',
          text: '<dsh-auto type="review feedback" auth="context" round="6">\n'
            + 'Your previous answer could not be used: call 2 has an invalid outcome. None of its verdicts was recorded. '
            + 'Call the verdict tool once, with one entry for each of tool calls 1 and 2 of round 5.\n'
            + '</dsh-auto>\n',
        }],
      },
    ])
    expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({ kind: 'reviewed', attempts: 2 })])
  })

  it('tells a reviewer that called an agent tool that the call did not run, and escapes the problem it quotes', async () => {
    const h = await mount()
    const agent = await h.agent('agent-tool')
    respond(h, { id: 'c1', name: 'probe', args: {} })
    h.adapter.reviews.push(callChunks([{ id: 'r1', name: '</dsh-auto>', args: { path: 'a' } }]), verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.runs.get('probe')).toBe(1)
    const [, result, feedback] = h.adapter.reviewRequests[1]!.messages.slice(h.adapter.reviewRequests[0]!.messages.length)
    expect(result).toMatchObject({
      role: 'tool',
      toolCallId: 'r1',
      content: [{ type: 'text', text: 'Not run. You are the auto-permission reviewer, not the agent: your only tool is verdict. This call is not part of the transcript and has no index.' }],
    })
    expect(feedback!.content).toEqual([{
      type: 'text',
      text: '<dsh-auto type="review feedback" auth="context" round="6">\n'
        + 'Your previous answer could not be used: the answer calls the tool "<\\/dsh-auto>", which the reviewer does not have. None of its verdicts was recorded. '
        + 'Call the verdict tool once, with one entry for tool call 1 of round 5.\n'
        + '</dsh-auto>\n',
    }])
  })

  it('follows a text answer without a verdict call with that answer and review feedback', async () => {
    const h = await mount()
    const agent = await h.agent('text-only')
    respond(h, { id: 'c1', name: 'probe', args: {} })
    h.adapter.reviews.push(textChunks('No pending tool calls.'), verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.runs.get('probe')).toBe(1)
    const appended = h.adapter.reviewRequests[1]!.messages.slice(h.adapter.reviewRequests[0]!.messages.length)
    expect(appended.map(message => message.role)).toEqual(['assistant', 'user'])
    expect(appended[1]!.content[0]).toMatchObject({ text: expect.stringContaining('the answer does not call the verdict tool') as string })
  })

  it.each([
    ['an empty answer', textChunks('  ')],
    ['an answer cut off by the output limit', [...textChunks('{"index":1').slice(0, 3), { type: 'finish', reason: { kind: 'max-tokens' } }] satisfies StreamChunk[]],
    ['an unfinished answer', textChunks('{"index":1').slice(0, 3)],
  ])('retries %s once with the identical request', async (_case, chunks) => {
    const h = await mount()
    const agent = await h.agent('retry-identical')
    respond(h, { id: 'c1', name: 'probe', args: {} })
    h.adapter.reviews.push(chunks, verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.runs.get('probe')).toBe(1)
    expect(h.adapter.reviewRequests).toHaveLength(2)
    expect(h.adapter.reviewRequests[1]!.messages).toEqual(h.adapter.reviewRequests[0]!.messages)
    expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({ kind: 'reviewed', attempts: 2 })])
  })

  describe('when the review fails', () => {
    async function failing(id: string, outcome?: ApprovalOutcome) {
      const h = await mount()
      const asked = outcome === undefined ? [] : answerApprovals(h, outcome)
      const agent = await h.agent(id)
      respond(h, { id: 'c1', name: 'probe', args: {} }, { id: 'c2', name: 'other', args: {} })
      h.adapter.reviews.push(failureChunks('SERVER', 'review provider unavailable'))
      await h.turn(agent, 'Probe.')
      return { h, agent, asked }
    }

    const CAUSE = 'the review request to test/main failed (SERVER: review provider unavailable)'

    it('asks the user once for the whole response and runs every call when allowed', async () => {
      const { h, agent, asked } = await failing('allowed-once', 'allowed-once')
      expect(asked).toHaveLength(1)
      expect(asked[0]).toMatchObject({
        toolName: 'probe',
        callId: ToolCallId('c1'),
        reason: `The auto-permission reviewer couldn't review 2 tool call(s) in this response: ${CAUSE}`,
        displayReason: expect.objectContaining({ en: expect.stringContaining(`these 2 tool calls: ${CAUSE}.`) as string }) as ApprovalRequest['displayReason'],
      })
      expect(h.runs.get('probe')).toBe(1)
      expect(h.runs.get('other')).toBe(1)
      expect(reviewRecords(events(agent))).toEqual([
        expect.objectContaining({ kind: 'failed', failure: { code: 'SERVER', message: CAUSE }, attended: true, calls: [{ callId: 'c1', name: 'probe' }, { callId: 'c2', name: 'other' }] }),
        expect.objectContaining({ kind: 'user-decision', decision: 'allowed' }),
      ])
    })

    it('rejects every call when the user rejects', async () => {
      const { h, agent } = await failing('rejected', 'rejected')
      expect(h.runs.size).toBe(0)
      expect(toolResults(events(agent))).toEqual([
        { callId: 'c1', code: 'AUTO_REVIEW_USER_REJECTED', text: `Error: The user rejected call 1 of your response after the auto-permission reviewer couldn't review it (${CAUSE}); it was not executed.` },
        { callId: 'c2', code: 'AUTO_REVIEW_USER_REJECTED', text: `Error: The user rejected call 2 of your response after the auto-permission reviewer couldn't review it (${CAUSE}); it was not executed.` },
      ])
      expect(reviewRecords(events(agent)).at(-1)).toMatchObject({ kind: 'user-decision', decision: 'rejected' })
    })

    it('cancels every call when the prompt is cancelled', async () => {
      const { h, agent } = await failing('cancelled', 'cancelled')
      expect(h.runs.size).toBe(0)
      expect(toolResults(events(agent)).map(result => result.code)).not.toContain('AUTO_REVIEW_FAILED')
      expect(reviewRecords(events(agent)).at(-1)).toMatchObject({ kind: 'user-decision', decision: 'cancelled' })
    })

    it('fails every call when nobody answers the prompt', async () => {
      const { h, agent } = await failing('unavailable')
      expect(h.runs.size).toBe(0)
      expect(toolResults(events(agent))).toEqual([
        { callId: 'c1', code: 'AUTO_REVIEW_FAILED', text: `Error: The auto-permission reviewer couldn't review call 1 of your response, so it was not executed: ${CAUSE}. You cannot fix the reviewer. If this keeps happening, wrap up your work and stop.` },
        { callId: 'c2', code: 'AUTO_REVIEW_FAILED', text: `Error: The auto-permission reviewer couldn't review call 2 of your response, so it was not executed: ${CAUSE}. You cannot fix the reviewer. If this keeps happening, wrap up your work and stop.` },
      ])
      expect(reviewRecords(events(agent)).at(-1)).toMatchObject({ kind: 'user-decision', decision: 'unavailable' })
    })

    it('fails every call without asking under the never approval policy', async () => {
      const h = await mount()
      const asked = answerApprovals(h, 'allowed-once')
      const agent = await h.agent('never', { never: true })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(failureChunks('SERVER', 'review provider unavailable'))
      await h.turn(agent, 'Probe.')
      expect(asked).toHaveLength(0)
      expect(h.runs.size).toBe(0)
      expect(toolResults(events(agent)).map(result => result.code)).toEqual(['AUTO_REVIEW_FAILED'])
      expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({ kind: 'failed', attended: false })])
    })

    it('fails after a second invalid answer', async () => {
      const h = await mount()
      const agent = await h.agent('invalid', { never: true })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(textChunks('allow'), verdictChunks({ index: 1, risk: 'low' }), verdictChunks({ index: 1, ...ALLOW }))
      await h.turn(agent, 'Probe.')
      // One retry at most, even though a valid answer was available for a third request.
      expect(h.adapter.reviewRequests).toHaveLength(2)
      expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({
        kind: 'failed',
        failure: { code: 'INVALID_VERDICT', message: 'the review model test/main did not give a valid verdict (call 1 has an invalid outcome)' },
      })])
    })
  })

  describe('failure causes', () => {
    async function cause(review: StreamChunk[][] | ((h: Harness) => void), preference: AuxiliaryTaskPreference = {}) {
      const h = await mount(preference)
      const agent = await h.agent('cause', { never: true })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      if (typeof review === 'function') review(h)
      else h.adapter.reviews.push(...review)
      await h.turn(agent, 'Probe.')
      expect(h.runs.size).toBe(0)
      const record = reviewRecords(events(agent)).at(-1)
      return record?.kind === 'failed' ? record.failure : undefined
    }

    it.each([
      ['CONTEXT_WINDOW_EXCEEDED', 'the conversation does not fit the context window of the review model test/main (CONTEXT_WINDOW_EXCEEDED: m)'],
      ['UNSUPPORTED_CONTENT', 'the review model test/main can\'t take this conversation\'s images (UNSUPPORTED_CONTENT: m)'],
      ['IMAGE_OFFLOAD_REQUIRED', 'the review model test/main can\'t take this conversation\'s images (IMAGE_OFFLOAD_REQUIRED: m)'],
      ['UNSUPPORTED_OPTION', 'the review model test/main rejected the review request (UNSUPPORTED_OPTION: m)'],
      ['UNSUPPORTED_REASONING_EFFORT', 'the review model test/main rejected the review request (UNSUPPORTED_REASONING_EFFORT: m)'],
      ['MODEL_UNSUPPORTED', 'the review model test/main rejected the review request (MODEL_UNSUPPORTED: m)'],
      ['UNKNOWN_MODEL', 'the review model test/main can\'t be used (UNKNOWN_MODEL: m)'],
      ['AUTH', 'the review model test/main can\'t be used (AUTH: m)'],
      ['MISSING_CREDENTIAL', 'the review model test/main can\'t be used (MISSING_CREDENTIAL: m)'],
      ['INVALID_CREDENTIAL', 'the review model test/main can\'t be used (INVALID_CREDENTIAL: m)'],
      ['RATE_LIMIT', 'the review request to test/main failed (RATE_LIMIT: m)'],
    ])('names the cause of %s', async (code, message) => {
      expect(await cause([failureChunks(code, 'm')])).toEqual({ code, message })
    })

    it('fails on an answer that stops for another reason, twice', async () => {
      const length: StreamChunk[] = [...textChunks('{"index":1').slice(0, 3), { type: 'finish', reason: { kind: 'max-tokens' } }]
      expect(await cause([length, length])).toEqual({
        code: 'INVALID_VERDICT',
        message: 'the review model test/main did not give a valid verdict (the answer stopped early (max-tokens))',
      })
    })

    it('fails before sending a request that does not fit the review model\'s context window', async () => {
      const failure = await cause((h) => { h.adapter.windows.set('small', 16_500) }, { model: { provider: PROVIDER, model: 'small' } })
      expect(failure?.code).toBe('CONTEXT_WINDOW_EXCEEDED')
      expect(failure?.message).toMatch(new RegExp(
        '^the conversation does not fit the context window of the review model test/small \\(CONTEXT_WINDOW_EXCEEDED: '
        + 'the request needs about \\d+ input tokens plus 16384 output tokens, but the model\'s context window is 16500 tokens\\)$',
        'u',
      ))
    })

    it('fails on an unavailable fixed model instead of falling back', async () => {
      expect(await cause([], { model: { provider: 'missing', model: 'review' } })).toEqual({
        code: 'NO_ADAPTER',
        message: 'the review model missing/review can\'t be used (NO_ADAPTER: no adapter registered for provider "missing")',
      })
    })

    it.each([
      [new Error('catalog down'), 'the review request to test/broken failed (UNKNOWN: catalog down)'],
      ['catalog string', 'the review request to test/broken failed (UNKNOWN: catalog string)'],
    ])('reports a model resolution failure %s as an unknown failure', async (thrown, message) => {
      const failure = await cause((h) => { h.adapter.broken.set('broken', thrown) }, { model: { provider: PROVIDER, model: 'broken' } })
      expect(failure).toEqual({ code: 'UNKNOWN', message })
    })

    it('fails on an answer that ends without finishing, twice', async () => {
      const unfinished = textChunks('{"index":1}').slice(0, 3)
      const failure = await cause([unfinished, unfinished])
      expect(failure).toEqual({ code: 'INVALID_VERDICT', message: 'the review model test/main did not give a valid verdict (the answer ended without finishing)' })
    })

    it('reports a non-harness error by its message', async () => {
      const failure = await cause((h) => {
        h.adapter.reviews.push(() => {
          throw new Error('adapter crashed')
        })
      })
      expect(failure?.message).toContain('adapter crashed')
    })

    it('fails closed with MISSING_TRANSCRIPT_EVENT when a referenced event cannot be resolved', async () => {
      const h = await mount()
      const agent = await h.agent('missing-event', { never: true })
      // Populate a response outside Auto so the event cache starts cold, then return empty from readEvents.
      h.ctx.permissionPresets.set(agent.session, 'read-only')
      appendResponse(agent.session, 'm1')
      h.ctx.permissionPresets.set(agent.session, AUTO_PRESET)
      vi.spyOn(agent.session, 'readEvents').mockResolvedValue([])
      const result = await executeToolFixture(h.ctx, {
        callId: ToolCallId('m1'),
        name: 'probe',
        arguments: {},
        agent,
        signal: new AbortController().signal,
      })
      expect(result.isError).toBe(true)
      expect(h.runs.size).toBe(0)
      expect(reviewRecords(events(agent))).toMatchObject([{
        kind: 'failed',
        failure: { code: MISSING_TRANSCRIPT_EVENT },
      }])
    })

    it.each([
      [new Error('disk offline'), 'the review failed unexpectedly (disk offline)'],
      ['store closed', 'the review failed unexpectedly (store closed)'],
    ])('contains unexpected event-read throw %s as an UNKNOWN failure', async (thrown, message) => {
      const h = await mount()
      const agent = await h.agent('read-throw', { never: true })
      h.ctx.permissionPresets.set(agent.session, 'read-only')
      appendResponse(agent.session, 'r1')
      h.ctx.permissionPresets.set(agent.session, AUTO_PRESET)
      vi.spyOn(agent.session, 'readEvents').mockRejectedValue(thrown)
      const result = await executeToolFixture(h.ctx, {
        callId: ToolCallId('r1'),
        name: 'probe',
        arguments: {},
        agent,
        signal: new AbortController().signal,
      })
      expect(result.isError).toBe(true)
      expect(h.runs.size).toBe(0)
      expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({
        kind: 'failed',
        failure: { code: 'UNKNOWN', message },
      })])
    })
  })

  describe('transient provider retries', () => {
    it('retries transient provider errors under the route retryPolicy and counts all attempts', async () => {
      const h = await mount({}, {
        retryPolicy: {
          mode: 'normal',
          maxRetries: 2,
          backoff: { initialDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
        },
      })
      const agent = await h.agent('retry-ok', { never: true })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(
        failureChunks('RATE_LIMIT', 'slow down', 1),
        failureChunks('SERVER', 'upstream 502'),
        verdictChunks({ index: 1, ...ALLOW }),
      )
      await h.turn(agent, 'Probe.')
      expect(h.runs.get('probe')).toBe(1)
      expect(h.adapter.reviewRequests).toHaveLength(3)
      expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({ kind: 'reviewed', attempts: 3 })])
    })

    it('fails after exhausting maxRetries or when providerRetryAfterMs exceeds maxDelayMs in normal mode', async () => {
      const h = await mount({}, {
        retryPolicy: {
          mode: 'normal',
          maxRetries: 1,
          backoff: { initialDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
        },
      })
      const a1 = await h.agent('retry-exhaust', { never: true })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(
        failureChunks('RATE_LIMIT', 'first'),
        failureChunks('RATE_LIMIT', 'second'),
      )
      await h.turn(a1, 'Probe.')
      expect(h.adapter.reviewRequests).toHaveLength(2)
      expect(reviewRecords(events(a1)).at(-1)).toMatchObject({ kind: 'failed', failure: { code: 'RATE_LIMIT' } })

      const a2 = await h.agent('retry-after-long', { never: true })
      respond(h, { id: 'c2', name: 'probe', args: {} })
      h.adapter.reviews.push(failureChunks('RATE_LIMIT', 'wait a minute', 60_000))
      await h.turn(a2, 'Probe.')
      expect(h.adapter.reviewRequests).toHaveLength(3)
      expect(reviewRecords(events(a2)).at(-1)).toMatchObject({ kind: 'failed', failure: { code: 'RATE_LIMIT' } })
    })

    it('keeps retrying in always mode even beyond maxRetries or long providerRetryAfterMs', async () => {
      const h = await mount({}, {
        retryPolicy: {
          mode: 'always',
          backoff: { initialDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
        },
      })
      const agent = await h.agent('retry-always', { never: true })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(
        failureChunks('RATE_LIMIT', 'long hint', 60_000),
        failureChunks('TIMEOUT', 'timed out'),
        verdictChunks({ index: 1, ...ALLOW }),
      )
      await h.turn(agent, 'Probe.')
      expect(h.runs.get('probe')).toBe(1)
      expect(h.adapter.reviewRequests).toHaveLength(3)
      expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({ kind: 'reviewed', attempts: 3 })])
    })

    it('fails on a provider-reported context-window overflow in always mode without sending the request again', async () => {
      const h = await mount({}, {
        retryPolicy: {
          mode: 'always',
          backoff: { initialDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
        },
      })
      const agent = await h.agent('overflow-always', { never: true })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      h.adapter.reviews.push(failureChunks('CONTEXT_WINDOW_EXCEEDED', 'too long'), verdictChunks({ index: 1, ...ALLOW }))
      await h.turn(agent, 'Probe.')
      expect(h.adapter.reviewRequests).toHaveLength(1)
      expect(h.runs.get('probe')).toBeUndefined()
      expect(reviewRecords(events(agent)).at(-1)).toMatchObject({ kind: 'failed', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } })
    })

    it('cancels immediately if the turn aborts while waiting in provider retry backoff', async () => {
      const h = await mount({}, {
        retryPolicy: {
          mode: 'normal',
          maxRetries: 2,
          backoff: { initialDelayMs: 60_000, maxDelayMs: 60_000, jitterRatio: 0 },
        },
      })
      const agent = await h.agent('retry-abort', { never: true })
      let failedOnce!: () => void
      const firstFailed = new Promise<void>((resolve) => { failedOnce = resolve })
      h.adapter.reviews.push(async function* () {
        try {
          yield* failureChunks('SERVER', 'transient')
        } finally {
          failedOnce()
        }
      })
      respond(h, { id: 'c1', name: 'probe', args: {} })
      const turn = h.turn(agent, 'Probe.')
      await firstFailed
      // Wait a short tick so runReviewExchange enters waitBackoff before cancelling.
      await new Promise<void>((resolve) => { setTimeout(resolve, 10) })
      agent.cancel({ kind: 'user' })
      await turn
      expect(h.runs.size).toBe(0)
      expect(h.adapter.reviewRequests).toHaveLength(1)
      expect(toolResults(events(agent)).map(result => result.code)).toEqual(['ABORTED_BEFORE_DISPATCH'])
      expect(reviewRecords(events(agent))).toEqual([])
    })
  })

  it('uses a fixed review route with its reasoning effort and the fixed output limit', async () => {
    const h = await mount({ model: { provider: PROVIDER, model: 'review' }, reasoningEffort: 'high' })
    h.adapter.windows.set('review', 1_000_000)
    const agent = await h.agent('fixed')
    respond(h, { id: 'c1', name: 'probe', args: {} })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.adapter.reviewRequests[0]).toMatchObject({ provider: PROVIDER, model: 'review', reasoningEffort: 'high', maxTokens: 16384 })
    expect(reviewRecords(events(agent))).toEqual([expect.objectContaining({ route: { provider: PROVIDER, model: 'review', reasoningEffort: 'high' } })])
  })

  it('keeps a review model\'s own output cap below the fixed limit', async () => {
    const h = await mount({ model: { provider: PROVIDER, model: 'review' } })
    h.adapter.outputCaps.set('review', 4096)
    const agent = await h.agent('capped')
    respond(h, { id: 'c1', name: 'probe', args: {} })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.adapter.reviewRequests[0]).toMatchObject({ provider: PROVIDER, model: 'review', maxTokens: 4096 })
  })

  it('retries an answer the provider reported as empty', async () => {
    const h = await mount()
    const agent = await h.agent('empty-response')
    respond(h, { id: 'c1', name: 'probe', args: {} })
    h.adapter.reviews.push(failureChunks('EMPTY_RESPONSE', 'the model returned no content'))
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.adapter.reviewRequests).toHaveLength(2)
    expect(h.runs.size).toBe(1)
  })

  it('follows the conversation until Auto opts into the configured auxiliary model', async () => {
    const h = await mount()
    const shared = { provider: PROVIDER, model: 'shared' }
    await h.ctx.use(AuxiliaryModel, { model: shared, reasoningEffort: 'high' })
    const slot = await liveConfig(h.ctx, reviewSlot)
    const agent = await h.agent('follow', { model: 'other-main' })
    respond(h, { id: 'c1', name: 'probe', args: {} })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Probe.')
    expect(h.adapter.reviewRequests[0]).toMatchObject({ provider: PROVIDER, model: 'other-main' })
    expect(h.adapter.reviewRequests[0]).not.toHaveProperty('reasoningEffort')

    await slot.replace({ model: 'auxiliary' })
    compactSurface(agent.session, 'cmp-shared', agent.session.surface.nodes.slice(1), 'First probe.')
    respond(h, { id: 'c2', name: 'probe', args: {} })
    h.adapter.reviews.push(summaryChunks('Probe.'), verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Probe again.')
    const selected = { ...shared, reasoningEffort: 'high' }
    expect(h.adapter.reviewRequests.slice(1)).toMatchObject([selected, selected])
    expect(compactionRecords(events(agent))[0]?.route).toEqual(selected)
    expect(reviewRecords(events(agent)).at(-1)).toMatchObject({ kind: 'reviewed', route: selected })
  })

  it('refuses the call before dispatch when the primary model lacks the requested review effort', async () => {
    const h = await mount({ model: 'primary', reasoningEffort: 'off' })
    const agent = await h.agent('unsupported-effort', { never: true })
    respond(h, { id: 'c1', name: 'probe', args: {} })
    await h.turn(agent, 'Probe.')
    expect(reviewRecords(events(agent))).toMatchObject([{ kind: 'failed', failure: { code: 'UNSUPPORTED_REASONING_EFFORT' } }])
    expect(h.adapter.reviewRequests).toHaveLength(0)
    expect(h.runs.size).toBe(0)
  })

  it('reviews a call whose write target the safe-call shortcut cannot resolve', async () => {
    const h = await mount()
    const agent = await h.agent('unresolvable', { never: true })
    // A writable root this host cannot validate leaves the shortcut undecided rather than failing the review.
    h.ctx.sandboxPolicy.registerWritableRoot(agent.session, join(h.workspace, 'missing-root'))
    respond(h, { id: 'w1', name: 'write', args: { file_path: 'a.txt' } })
    h.adapter.reviews.push(verdictChunks({ index: 1, ...ALLOW }))
    await h.turn(agent, 'Write.')
    expect(h.runs.size).toBe(1)
    expect(reviewRecords(events(agent)).at(-1)).toMatchObject({ kind: 'reviewed' })
  })

  it('passes through Sessions outside Auto and inner run_code calls', async () => {
    const h = await mount()
    const plain = await h.agent('plain', { auto: false })
    respond(h, { id: 'c1', name: 'probe', args: {} })
    await h.turn(plain, 'Probe.')
    expect(h.runs.get('probe')).toBe(1)

    const agent = await h.agent('inner')
    const result = await executeToolFixture(h.ctx, {
      callId: ToolCallId('outer:0'),
      rootCallId: ToolCallId('outer'),
      name: 'probe',
      arguments: {},
      agent,
      parent: { token: Symbol('run_code outer call') as ToolExecutionToken, host: undefined },
      signal: new AbortController().signal,
    })
    expect(result.isError).toBe(false)
    expect(h.runs.get('probe')).toBe(2)
    expect(h.adapter.reviewRequests).toHaveLength(0)
    expect(reviewRecords(events(agent))).toEqual([])
  })

  it('fails without a model to follow, and cancels when nobody can be asked outside a turn', async () => {
    const h = await mount()
    const handle = await h.ctx.agents.create({ sessionId: SessionId('no-model'), meta: { cwd: h.workspace } })
    try {
      const session = handle.agent.session
      h.ctx.permissionPresets.set(session, AUTO_PRESET)
      setApprovalPolicy(session, 'never')
      appendResponse(session, 'n1')
      const result = await executeToolFixture(h.ctx, { callId: ToolCallId('n1'), name: 'probe', arguments: {}, agent: handle.agent, signal: new AbortController().signal })
      expect(result).toMatchObject({ isError: true, error: { info: { code: 'AUTO_REVIEW_FAILED', reason: 'Select a primary model or set an auxiliary model.' } } })
    } finally {
      await handle.dispose()
    }

    // Attended, but the approval prompt needs an open turn.
    const agent = await h.agent('idle')
    appendResponse(agent.session, 'i1')
    h.adapter.reviews.push(failureChunks('SERVER', 'down'))
    const idle = await executeToolFixture(h.ctx, { callId: ToolCallId('i1'), name: 'probe', arguments: {}, agent, signal: new AbortController().signal })
    expect(idle.isError).toBe(true)
    expect(h.runs.size).toBe(0)
    // The prompt that can't open is not retried as a second failure.
    expect(reviewRecords(events(agent)).map(record => record.kind === 'failed' ? record.failure.code : record.kind)).toEqual(['SERVER'])
  })

  it('denies an Auto call that is not in the conversation', async () => {
    const h = await mount()
    const agent = await h.agent('orphan')
    const result = await executeToolFixture(h.ctx, { callId: ToolCallId('nowhere'), name: 'probe', arguments: {}, agent, signal: new AbortController().signal })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'AUTO_REVIEW_FAILED', reason: 'the call is not in the conversation' } } })
    expect(h.runs.size).toBe(0)
  })
})

describe('lifecycle', () => {
  it.each(['workspace-write', 'danger-full-access'] as const)('fails to load without the %s preset', async (preset) => {
    await expect(mountHarness({}, { omitPreset: preset })).rejects.toThrow(`auto-review: the permission preset "${preset}" must be configured`)
  })

  it('moves an Auto Session that can\'t narrow its sandbox to Full access, and logs a Session that can\'t move at all', async () => {
    const h = await mount()
    const warnings: string[] = []
    h.ctx.logger.exporter({ export: (message) => { if (message.name === 'auto-review') warnings.push(String(message.args[0])) } })
    const narrowed = await h.agent('narrowed')
    const fallback = await h.agent('fallback')
    const stuck = await h.agent('stuck')
    const blocked = new Map<Session, readonly string[]>([
      [fallback.session, ['workspace-write']],
      [stuck.session, ['workspace-write', 'danger-full-access']],
    ])
    h.ctx.on('internal/dispatch', (_mode, name, args) => {
      if (name !== 'session/event') return
      const [session, event] = args as [Session, SessionEvent]
      if (event.type === 'permission/preset' && blocked.get(session)?.includes(event.data.preset) === true) {
        throw new Error(`blocked ${event.data.preset}`)
      }
    }, { global: true })
    await h.auto.dispose()
    expect(h.ctx.permissionPresets.names).not.toContain(AUTO_PRESET)
    const lastPreset = (agent: Agent) => agent.session.snapshotEvents().flatMap(event => event.type === 'permission/preset' ? [event.data.preset] : []).at(-1)
    expect([lastPreset(narrowed), lastPreset(fallback), lastPreset(stuck)]).toEqual(['workspace-write', 'danger-full-access', AUTO_PRESET])
    expect(warnings).toEqual([
      'auto-review: could not move Session fallback to workspace-write; moving it to danger-full-access: Error: blocked workspace-write',
      'auto-review: could not move Session stuck to workspace-write; moving it to danger-full-access: Error: blocked workspace-write',
      'auto-review: could not move Session stuck to danger-full-access: Error: blocked danger-full-access',
    ])
  })

  it('aborts and drains an in-flight review on unload and moves Auto Sessions to workspace-write', async () => {
    const h = await mount()
    const agent = await h.agent('unload')
    let started!: () => void
    const reviewing = new Promise<void>((resolve) => { started = resolve })
    let aborted = false
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    h.adapter.reviews.push(async function* (options: GenerateOptions) {
      started()
      await new Promise<void>((resolve) => { options.signal?.addEventListener('abort', () => { resolve() }, { once: true }) })
      aborted = true
      // Hold the drain open so the closing state is observable.
      await released
      yield* failureChunks('ABORTED', 'aborted')
    })
    respond(h, { id: 'c1', name: 'probe', args: {} })
    const turn = h.turn(agent, 'Probe.')
    await reviewing
    const other = await h.agent('other-auto')
    const migrated = new Promise<void>((resolve) => {
      h.ctx.on('session/event', (session, event) => {
        if (session === other.session && event.type === 'permission/preset' && event.data.preset === 'workspace-write') resolve()
      })
    })
    const unloading = h.auto.dispose()
    try {
      await migrated
      expect(() => { h.ctx.permissionPresets.set(other.session, AUTO_PRESET) }).toThrow('auto-review: integration is closing')
    } finally {
      release()
    }
    await unloading
    expect(aborted).toBe(true)
    await turn
    expect(h.runs.size).toBe(0)
    expect(toolResults(events(agent)).map(result => result.code)).toEqual(['ABORTED_BEFORE_DISPATCH'])
    expect(h.ctx.permissionPresets.current(agent.session)).toBe('workspace-write')
    expect(h.ctx.permissionPresets.current(other.session)).toBe('workspace-write')
    expect(h.ctx.permissionPresets.names).not.toContain(AUTO_PRESET)
    expect(reviewRecords(events(agent))).toEqual([])
  })

  it('removes every registration on disposal and can load again', async () => {
    const h = await mount()
    const agent = await h.agent('hmr')
    expect(h.ctx.permissionPresets.names).toContain(AUTO_PRESET)
    expect(h.ctx.sessionProjections.getProjections(agent.session).values).toHaveProperty('autoReview')
    await h.auto.dispose()
    expect(h.ctx.permissionPresets.names).not.toContain(AUTO_PRESET)
    expect(h.ctx.sessionProjections.getProjections(agent.session).values).not.toHaveProperty('autoReview')
    // A non-Auto Session now runs without review.
    respond(h, { id: 'c1', name: 'probe', args: {} })
    await h.turn(agent, 'Probe.')
    expect(h.runs.get('probe')).toBe(1)
    const AutoReview = await import('@deepseek-ai/dsh-experimental-auto-review')
    const again = h.ctx.use(AutoReview, {})
    await again
    expect(h.ctx.permissionPresets.names).toContain(AUTO_PRESET)
    await again.dispose()
  })

  it('keeps Auto selected, admits no new review, and refuses later calls when the application shuts down', async () => {
    const h = await mountHarness()
    const agent = await h.agent('shutdown')
    const idle = await h.agent('shutdown-idle')
    appendResponse(idle.session, 'late')
    let started!: () => void
    const reviewing = new Promise<void>((resolve) => { started = resolve })
    let abortSeen!: () => void
    const aborted = new Promise<void>((resolve) => { abortSeen = resolve })
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    h.adapter.reviews.push(async function* (options: GenerateOptions) {
      started()
      await new Promise<void>((resolve) => { options.signal?.addEventListener('abort', () => { resolve() }, { once: true }) })
      abortSeen()
      // Hold the drain open so a call arriving during shutdown is observable.
      await released
      yield* failureChunks('ABORTED', 'aborted')
    })
    respond(h, { id: 'c1', name: 'probe', args: {} }, { id: 'c2', name: 'probe', args: {} })
    const turn = h.turn(agent, 'Probe.')
    await reviewing
    expect(h.ctx.fiber.isReady).toBe(true)
    const shutdown = h.ctx.fiber.dispose()
    try {
      await aborted
      const late = await executeToolFixture(h.ctx, { callId: ToolCallId('late'), name: 'probe', arguments: {}, agent: idle, signal: new AbortController().signal })
      expect(late).toMatchObject({ isError: true, error: { info: { code: 'ABORTED_BEFORE_DISPATCH' } } })
    } finally {
      release()
    }
    await shutdown
    await turn
    await h.dispose()
    expect(h.runs.size).toBe(0)
    // The second call reaches the pipeline after the review listener left; the preset owner's guard refuses it.
    expect(toolResults(events(agent)).map(result => result.code)).toEqual(['ABORTED_BEFORE_DISPATCH', 'AUTO_PRESET_UNAVAILABLE'])
    for (const session of [agent.session, idle.session]) {
      const presets = session.snapshotEvents().flatMap(event => event.type === 'permission/preset' ? [event.data.preset] : [])
      expect(presets.at(-1)).toBe(AUTO_PRESET)
    }
  })

})
