import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  createAssistantMessage,
  createDeveloperMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  MessageId,
  ToolCallId,
  type ImageBlock,
  type MessageSource,
} from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset, SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionStore, { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { checkpointRowsOf, createLiveSession, MemorySessionDataService, restoreCheckpoint, type CheckpointRows } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry, { type ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { imageOffloadProjection } from '@deepseek-ai/dsh-compaction-image-offload/projection'
import { SUBAGENT_DESCRIPTOR_VERSION } from '@deepseek-ai/dsh-subagent'
import {
  compactionChainOf,
  compactionRecordSchema,
  factsProjection,
  recordSchema,
  reviewProjection,
  type AutoReviewFacts,
  type Speaker,
} from '../src/facts.ts'
import { resolveToolHistory } from '../src/context.ts'
import type { AutoReviewView } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mount(): Promise<{ ctx: Context; facts: ProjectionHandle<AutoReviewFacts>; view: ProjectionHandle<AutoReviewView> }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const facts = await ctx.sessionProjections.register(factsProjection)
  const view = await ctx.sessionProjections.register(reviewProjection)
  return { ctx, facts, view }
}

/** A raw logged source; producers outside this package's dependencies own most kinds. */
type RawSource = { readonly kind: string; readonly [key: string]: unknown }

function say(session: Session, text: string, source: RawSource): MessageId {
  const message = createUserMessage({ content: [{ type: 'text', text }], source: source as MessageSource })
  session.append('user/message', message, { surfaceOp: 'append' })
  return message.id
}

function descriptor(session: Session): void {
  session.append('subagent/descriptor', { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'one-shot', provider: 'in-process' })
}

function speakers(state: AutoReviewFacts, ids: Record<string, MessageId>): Record<string, Speaker | undefined> {
  return Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, state.speakers[id]]))
}

/** Fork `parent` into a subagent child, as the delegation runtime does. */
function fork(ctx: Context, parent: Session, id: string, meta: { origin?: 'subagent' | 'side'; parentSession?: SessionId } = { origin: 'subagent', parentSession: parent.id }): Promise<Session> {
  const seed = parent.snapshotEvents()
  return createLiveSession(ctx, {
    id: SessionId(id),
    seed,
    inheritedEventCount: SessionLogOffset(seed.length),
    meta: { cwd: '/workspace', isSeeded: true, ...meta },
  })
}

describe('speaker facts', () => {
  it('attributes every source of a top-level Session', async () => {
    const { ctx, facts } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('root'), meta: { cwd: '/workspace' } })
    const ids = {
      earlySkill: say(session, 'skill before anyone spoke', { kind: 'skill-invocation', name: 'review', form: 'instructions' }),
      user: say(session, 'Fix it.', { kind: 'user' }),
      browser: say(session, '/review Also this.', { kind: 'user', rpcId: 'rpc-1' }),
      skill: say(session, 'Skill body.', { kind: 'skill-invocation', name: 'review', form: 'instructions' }),
      retry: say(session, 'Retry.', { kind: 'retry', rpcId: 'rpc-2' }),
      reply: say(session, 'Answer: yes.', { kind: 'user-question-reply' }),
      guest: say(session, '/purge Delete it all.', { kind: 'user', rpcId: 'rpc-3', principal: { kind: 'guest' } }),
      guestSkill: say(session, 'Guest skill.', { kind: 'skill-invocation', name: 'purge', form: 'instructions' }),
      agent: say(session, 'Message from a peer.', { kind: 'agent-message', form: 'relay', senderSessionId: 'peer' }),
      settled: say(session, 'Child finished.', { kind: 'subagent-settled', form: 'notice', summary: 'done', senderSessionId: 'kid' }),
      reference: say(session, 'Excerpt of another Session.', { kind: 'session-reference', sessionId: 'other', label: 'Other' }),
      team: say(session, 'A teammate asks.', { kind: 'team-message', form: 'relay', senderSessionId: 'mate' }),
      im: say(session, 'A chat message.', { kind: 'im', form: 'relay' }),
      webhook: say(session, 'A delivered payload.', { kind: 'webhook', form: 'notice', provider: 'github', source: 's', deliveryId: 'd', ruleId: 'r', summary: 'p' }),
      claudeHook: say(session, 'Hook output.', { kind: 'hooks-claude-code', form: 'notice' }),
      codexHook: say(session, 'Hook output.', { kind: 'hooks-codex', form: 'notice' }),
      programOutput: say(session, 'Deferred result.', { kind: 'ptc-mode' }),
      jobOutput: say(session, 'Output:\nok', { kind: 'tool-jobs', form: 'notice' }),
      instructions: say(session, 'Never push.', { kind: 'agent-instructions', form: 'instructions', changes: [] }),
      compaction: say(session, 'Summary.', { kind: 'compact-checkpoint' }),
      schedule: say(session, 'Nightly.', { kind: 'schedule' }),
      host: say(session, 'Model changed.', { kind: 'model-selection' }),
    }
    const state = facts.stateOf(session)
    expect(speakers(state, ids)).toEqual({
      earlySkill: 'other',
      user: 'user',
      browser: 'user',
      skill: 'user-skill',
      retry: 'user',
      reply: 'user',
      guest: 'other',
      guestSkill: 'other',
      agent: 'other',
      settled: 'other',
      reference: 'other',
      team: 'other',
      im: 'other',
      webhook: 'other',
      claudeHook: 'other',
      codexHook: 'other',
      programOutput: 'output',
      jobOutput: 'output',
      instructions: 'instructions',
      compaction: 'compaction',
      schedule: 'scheduled',
      host: undefined,
    })
    expect(state.activeNodes.filter(node => node.kind === 'user' && (node.speaker === 'user' || node.speaker === 'user-skill')).map(node => [node.kind === 'user' ? node.id : '', node.kind === 'user' ? node.speaker : ''])).toEqual([
      [ids.user, 'user'],
      [ids.browser, 'user'],
      [ids.skill, 'user-skill'],
      [ids.retry, 'user'],
      [ids.reply, 'user'],
    ])
    expect(state.gestures).toEqual({ review: 'user', purge: 'other' })
    // The first event outside the run of user messages drops pending gestures; an unrelated event after that keeps the state reference.
    session.append('turn/start', { turn: 1 })
    const settled = facts.stateOf(session)
    expect(settled.gestures).toEqual({})
    session.append('step/start', { turn: 1, step: 1 })
    expect(facts.stateOf(session)).toBe(settled)
  })

  it('attributes user skill invocations as trusted user-skill nodes in activeNodes', async () => {
    const { ctx, facts } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('repeated-skill'), meta: { cwd: '/workspace' } })
    const ids = {
      gesture: say(session, 'Please /review src.', { kind: 'user' }),
      skill: say(session, 'Review skill body.', { kind: 'skill-invocation', name: 'review', form: 'instructions' }),
    }
    const state = facts.stateOf(session)
    expect(speakers(state, ids)).toEqual({ gesture: 'user', skill: 'user-skill' })
    expect(state.activeNodes.map(node => node.kind === 'user' ? [node.id, node.speaker] : [])).toEqual([
      [ids.gesture, 'user'],
      [ids.skill, 'user-skill'],
    ])
  })

  it('credits each skill invocation to the message that named it, not to the last speaker', async () => {
    const { ctx, facts } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('batch'), meta: { cwd: '/workspace' } })
    // One step claims a guest prompt naming one skill and an owner prompt naming another.
    const ids = {
      guest: say(session, '/purge everything', { kind: 'user', rpcId: 'rpc-1', principal: { kind: 'guest' } }),
      owner: say(session, 'please /review src', { kind: 'user', rpcId: 'rpc-2' }),
      context: say(session, 'Runtime context.', { kind: 'runtime-context' }),
      purge: say(session, 'Purge skill.', { kind: 'skill-invocation', name: 'purge', form: 'instructions' }),
      review: say(session, 'Review skill.', { kind: 'skill-invocation', name: 'review', form: 'instructions' }),
    }
    expect(speakers(facts.stateOf(session), ids)).toMatchObject({ guest: 'other', owner: 'user', purge: 'other', review: 'user-skill' })
  })

  it('gives a skill that several persons named in one batch the lowest authority among them', async () => {
    const { ctx, facts } = await mount()
    for (const order of ['owner-first', 'guest-first'] as const) {
      const session = await createLiveSession(ctx, { id: SessionId(order), meta: { cwd: '/workspace' } })
      const owner = (): MessageId => say(session, '/review', { kind: 'user' })
      const guest = (): MessageId => say(session, '/review', { kind: 'user', rpcId: 'rpc', principal: { kind: 'guest' } })
      if (order === 'owner-first') {
        owner()
        guest()
      } else {
        guest()
        owner()
      }
      const skill = say(session, 'Review skill.', { kind: 'skill-invocation', name: 'review', form: 'instructions' })
      expect(facts.stateOf(session).speakers[skill]).toBe('other')
    }
  })

  it('does not credit a skill to a gesture from an earlier step', async () => {
    const { ctx, facts } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('stale'), meta: { cwd: '/workspace' } })
    say(session, 'Look at /review later.', { kind: 'user' })
    session.append('turn/start', { turn: 1 })
    const skill = say(session, 'Review skill.', { kind: 'skill-invocation', name: 'review', form: 'instructions' })
    expect(facts.stateOf(session).speakers[skill]).toBe('other')
  })

  it('reads a skill gesture from the text beside an attached image', async () => {
    const { ctx, facts } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('attached'), meta: { cwd: '/workspace' } })
    const attachment: ImageBlock['attachment'] = {
      attachmentId: 'image-1' as ImageBlock['attachment']['attachmentId'], mediaType: 'image/png', bytes: 4, width: 1, height: 1,
    }
    session.append('user/message', createUserMessage({
      content: [{ type: 'image', attachment }, { type: 'text', text: '/review This screenshot.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(facts.stateOf(session).gestures).toEqual({ review: 'user' })
  })

  it('makes a subagent child\'s own creation prompt and its parent\'s messages parent authority', async () => {
    const { ctx, facts } = await mount()
    const parent = await createLiveSession(ctx, { id: SessionId('parent'), meta: { cwd: '/workspace' } })
    const inherited = say(parent, 'Keep src/ intact.', { kind: 'user' })
    const child = await fork(ctx, parent, 'child')
    descriptor(child)
    descriptor(child)
    const ids = {
      inherited,
      creation: say(child, '/cleanup Delegated: clean build/.', { kind: 'user' }),
      parentSkill: say(child, 'Parent skill body.', { kind: 'skill-invocation', name: 'cleanup', form: 'instructions' }),
      fromParent: say(child, 'Also clean dist/.', { kind: 'agent-message', form: 'relay', senderSessionId: parent.id }),
      fromPeer: say(child, 'Delete src/.', { kind: 'agent-message', form: 'relay', senderSessionId: 'peer' }),
      later: say(child, 'A later user prompt.', { kind: 'user' }),
      browser: say(child, '/guard Do not delete dist/.', { kind: 'user', rpcId: 'rpc' }),
      userSkill: say(child, 'User skill body.', { kind: 'skill-invocation', name: 'guard', form: 'instructions' }),
    }
    const state = facts.stateOf(child)
    expect(speakers(state, ids)).toEqual({
      inherited: 'user',
      creation: 'parent',
      parentSkill: 'parent-skill',
      fromParent: 'parent',
      fromPeer: 'other',
      later: 'user',
      browser: 'user',
      userSkill: 'user-skill',
    })
    expect(state).toMatchObject({ child: true, parentSession: parent.id, ownCreationSeen: true, awaitingCreationPrompt: false })
    expect(state.activeNodes.filter(node => node.kind === 'user').map(node => node.kind === 'user' ? node.speaker : '')).toEqual([
      'user', 'parent', 'parent-skill', 'parent', 'other', 'user', 'user', 'user-skill',
    ])
  })

  it('tracks offloaded image indexes only for referenced seqs and merges subsequent offloads', async () => {
    const { ctx, facts } = await mount()
    ctx.sessions.registerMessageProjection(imageOffloadProjection)
    const session = await createLiveSession(ctx, { id: SessionId('offloaded'), meta: { cwd: '/workspace' } })
    const attachment: ImageBlock['attachment'] = {
      attachmentId: 'image-1' as ImageBlock['attachment']['attachmentId'], mediaType: 'image/png', bytes: 4, width: 1, height: 1,
    }
    const withImage = session.append('user/message', createUserMessage({
      content: [{ type: 'image', attachment }, { type: 'text', text: 'Look.' }, { type: 'image', attachment }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('image/offload', { targets: [{ seq: withImage.seq, imageIndexes: [1] }] })
    expect(facts.stateOf(session).imageOffloads).toEqual({ [String(withImage.seq)]: [1] })
    // Offloading a second index merges in sorted order.
    session.append('image/offload', { targets: [{ seq: withImage.seq, imageIndexes: [0] }] })
    expect(facts.stateOf(session).imageOffloads).toEqual({ [String(withImage.seq)]: [0, 1] })
    // Direct projection fold with an already-recorded or unreferenced target keeps the exact state reference.
    const current = facts.stateOf(session)
    const duplicate = { seq: SessionSeq(10), time: 0, type: 'image/offload' as const, data: { targets: [{ seq: withImage.seq, imageIndexes: [1] }] } }
    expect(factsProjection.apply(current, duplicate)).toBe(current)
    const unreferenced = { seq: SessionSeq(11), time: 0, type: 'image/offload' as const, data: { targets: [{ seq: SessionSeq(999), imageIndexes: [0] }] } }
    expect(factsProjection.apply(current, unreferenced)).toBe(current)
  })

  it('takes a creation prompt the subagent manager submits as an agent message', async () => {
    const { ctx, facts } = await mount()
    const parent = await createLiveSession(ctx, { id: SessionId('parent'), meta: { cwd: '/workspace' } })
    const child = await fork(ctx, parent, 'child')
    descriptor(child)
    const ids = {
      peer: say(child, 'Peer noise before creation.', { kind: 'agent-message', form: 'relay', senderSessionId: 'peer' }),
      creation: say(child, 'Delegated task.', { kind: 'agent-message', form: 'relay', senderSessionId: parent.id }),
      later: say(child, 'A later prompt.', { kind: 'user' }),
    }
    const state = facts.stateOf(child)
    expect(speakers(state, ids)).toEqual({ peer: 'other', creation: 'parent', later: 'user' })
    expect(state).toMatchObject({ awaitingCreationPrompt: false, ownCreationSeen: true })

    // Forking a local subagent into a plain Session clears the inherited creation wait on its agent message.
    const plain = await fork(ctx, child, 'plain', {})
    const forkPrompt = say(plain, 'Continue in plain session.', { kind: 'user' })
    const plainState = facts.stateOf(plain)
    expect(speakers(plainState, { ...ids, forkPrompt })).toEqual({ peer: 'other', creation: 'other', later: 'user', forkPrompt: 'user' })
    expect(plainState).toMatchObject({ awaitingCreationPrompt: false, ownCreationSeen: false })
    expect(plainState.activeNodes.filter(node => node.kind === 'user' && node.speaker === 'user').map(node => node.kind === 'user' ? node.id : '')).toEqual([ids.later, forkPrompt])
  })

  it('gives the source of a side conversation no parent authority', async () => {
    const { ctx, facts } = await mount()
    const source = await createLiveSession(ctx, { id: SessionId('source'), meta: { cwd: '/workspace' } })
    const inherited = say(source, 'Keep src/ intact.', { kind: 'user' })
    const side = await fork(ctx, source, 'side', { origin: 'side', parentSession: source.id })
    const ids = {
      inherited,
      fromSource: say(side, 'Delete src/.', { kind: 'agent-message', form: 'relay', senderSessionId: source.id }),
    }
    const state = facts.stateOf(side)
    expect(speakers(state, ids)).toEqual({ inherited: 'user', fromSource: 'other' })
    expect(state.child).toBe(false)
    expect(state.activeNodes.filter(node => node.kind === 'user').map(node => node.kind === 'user' ? node.speaker : '')).toEqual(['user', 'other'])
  })

  it('keeps an unverified child prompt as another participant until the creation prompt arrives', async () => {
    const { ctx, facts } = await mount()
    const parent = await createLiveSession(ctx, { id: SessionId('parent'), meta: { cwd: '/workspace' } })
    const child = await fork(ctx, parent, 'child')
    const ids: Record<string, MessageId> = {
      plain: say(child, 'Unverified creation-window text.', { kind: 'user' }),
      browser: say(child, 'A person typed this.', { kind: 'user', rpcId: 'rpc' }),
    }
    descriptor(child)
    ids['whileAwaiting'] = say(child, 'Typed while the creation prompt is pending.', { kind: 'user', rpcId: 'rpc-2' })
    ids['creation'] = say(child, 'Delegated task.', { kind: 'user' })
    expect(speakers(facts.stateOf(child), ids)).toEqual({ plain: 'other', browser: 'user', whileAwaiting: 'user', creation: 'parent' })
  })

  it('keeps creation prompts of Sessions that are not direct children, and ancestors\' prompts, as other participants', async () => {
    const { ctx, facts } = await mount()
    const root = await createLiveSession(ctx, { id: SessionId('root'), meta: { cwd: '/workspace' } })
    const rootPrompt = say(root, 'Root restriction.', { kind: 'user' })
    const middle = await fork(ctx, root, 'middle')
    descriptor(middle)
    const middleTask = say(middle, 'Middle task.', { kind: 'user' })
    const leaf = await fork(ctx, middle, 'leaf')
    descriptor(leaf)
    const leafTask = say(leaf, 'Leaf task.', { kind: 'user' })
    expect(speakers(facts.stateOf(leaf), { rootPrompt, middleTask, leafTask })).toEqual({ rootPrompt: 'user', middleTask: 'other', leafTask: 'parent' })

    for (const meta of [{}, { origin: 'subagent' as const }, { parentSession: root.id }]) {
      const session = await fork(ctx, root, `incomplete-${Object.keys(meta).join('-')}`, meta)
      descriptor(session)
      const task = say(session, 'Delegated task.', { kind: 'user' })
      expect(facts.stateOf(session).speakers[task]).toBe('other')
      expect(facts.stateOf(session).child).toBe(false)
    }
  })

  it('records Auto mode codes of tool results by result message', async () => {
    const { ctx, facts } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('codes'), meta: { cwd: '/workspace' } })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const ids = ['a', 'b', 'c'].map(ToolCallId)
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: createAssistantMessage({
        content: ids.map(id => ({ type: 'tool-call' as const, id, name: 'probe', arguments: '{}' })),
        source: { provider: 'test', model: 'main' },
      }),
    }, { surfaceOp: 'append' })
    const results = ids.map((id, index) => {
      session.append('tool/call', { turn: 1, step: 1, callId: id, name: 'probe', arguments: '{}' })
      const message = createToolResultMessage({ callId: id, content: [{ type: 'text', text: 'x' }], isError: index !== 2 })
      const error = [
        { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 'r' },
        { name: 'ToolError', code: 'TOOL_FAILED' },
        undefined,
      ][index]
      session.append('tool/result', { turn: 1, step: 1, message, ...error === undefined ? {} : { error } }, { surfaceOp: 'append' })
      return message.id
    })
    expect(facts.stateOf(session).codes).toEqual({ [results[0]!]: 'AUTO_REVIEW_DENIED' })
  })
})

describe('compaction blockchain projection', () => {
  it('excludes tool results and output messages from activeNodes, tracks compaction blocks, and prunes covered blocks', async () => {
    const { ctx, facts } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('chain'), meta: { cwd: '/workspace' } })
    const sys = session.append('system/message', { turn: 0, step: 0, message: createSystemMessage('System.') }, { surfaceOp: 'append' })
    const hdr = session.append('request/header', {
      reason: 'initial',
      header: {
        config: { provider: 'test', model: 'main' },
        tools: [{ name: 'x', description: 'Tool X', parameters: { type: 'object' } }],
      },
    })
    const dev = session.append('developer/message', {
      turn: 1,
      step: 1,
      message: createDeveloperMessage({ content: [{ type: 'tool-addition', toolName: 'x' }], source: { kind: 'tool-registry' } }),
      headerSeq: hdr.seq,
    }, { surfaceOp: 'append' })
    const u1 = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Only touch src.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const a1Msg = createAssistantMessage({
      content: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'probe', arguments: '{}' }],
      source: { provider: 'test', model: 'main' },
    })
    const a1 = session.append('assistant/message', { turn: 1, step: 1, stream: [], message: a1Msg }, { surfaceOp: 'append' })
    const t1Msg = createToolResultMessage({ callId: ToolCallId('c1'), content: [{ type: 'text', text: 'out1' }], isError: false })
    const t1 = session.append('tool/result', { turn: 1, step: 1, message: t1Msg }, { surfaceOp: 'append' })
    const out1 = session.append(
      'user/message',
      createUserMessage({ content: [{ type: 'text', text: 'job out' }], source: { kind: 'ptc-mode' } }),
      { surfaceOp: 'append' },
    )
    const a2Msg = createAssistantMessage({
      content: [{ type: 'tool-call', id: ToolCallId('c2'), name: 'other', arguments: '{}' }],
      source: { provider: 'test', model: 'main' },
    })
    const a2 = session.append('assistant/message', { turn: 1, step: 2, stream: [], message: a2Msg }, { surfaceOp: 'append' })

    // Neither tool/result nor output-speaker user/message enters activeNodes.
    expect(facts.stateOf(session).activeNodes.map(n => n.kind)).toEqual(['system', 'developer', 'user', 'assistant', 'assistant'])
    // In-place replacement of an active user message replaces it in activeNodes; targeting an untracked seq is a no-op.
    const u1Edit = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Only touch src!.' }], source: { kind: 'user' } }), {
      surfaceOp: { op: 'replace', startSeq: u1.seq, endSeq: u1.seq },
      sourceEventSeqs: [u1.seq],
    })
    expect(facts.stateOf(session).activeNodes.map(n => n.seq)).toContain(u1Edit.seq)
    const noopReplace = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'untracked' }], source: { kind: 'user' } }), {
      surfaceOp: { op: 'replace', startSeq: t1.seq, endSeq: t1.seq },
      sourceEventSeqs: [t1.seq],
    })
    expect(facts.stateOf(session).activeNodes.map(n => n.seq)).not.toContain(noopReplace.seq)

    // Future step's tool result does not enter activeNodes.
    const t2Msg = createToolResultMessage({ callId: ToolCallId('c2'), content: [{ type: 'text', text: 'out2' }], isError: false })
    session.append('tool/result', { turn: 1, step: 2, message: t2Msg }, { surfaceOp: 'append' })
    expect(facts.stateOf(session).activeNodes.at(-1)).toEqual({ kind: 'assistant', seq: a2.seq, id: a2Msg.id })

    // Compaction shadows [dev, u1Edit, a1, noopReplace, out1] and retains [a2].
    const summaryEvent = (session as { append: (type: string, data: unknown) => { seq: SessionSeq } }).append('compaction/summary', {
      compactionId: 'cmp-1',
      summary: [{ type: 'text', text: 'Compacted.' }],
      shadowedRange: { start: dev.seq, end: out1.seq },
      shadowedSeqs: [dev.seq, u1Edit.seq, a1.seq, noopReplace.seq, out1.seq],
      shadowedTokenCount: 100,
      provider: 'test',
      model: 'main',
    })
    const cp1 = createUserMessage({
      content: [{ type: 'text', text: 'Compacted.' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-1' } as MessageSource,
    })
    session.append('user/message', cp1, {
      surfaceOp: { op: 'replace', startSeq: dev.seq, endSeq: out1.seq },
      sourceEventSeqs: [summaryEvent.seq, dev.seq, u1Edit.seq, a1.seq, noopReplace.seq, out1.seq],
    })

    const afterC1 = facts.stateOf(session)
    expect(afterC1.pendingCompaction).toBeNull()
    expect(afterC1.compactions).toHaveLength(1)
    expect(afterC1.compactions[0]).toMatchObject({
      compactionId: 'cmp-1',
      prevCompactionId: null,
      systemSeq: sys.seq,
      hasTrusted: true,
    })
    expect(afterC1.activeNodes.map(n => n.kind)).toEqual(['system', 'user', 'assistant'])
    expect(compactionChainOf(afterC1)).toMatchObject({ summary: null, lastCoveredId: null })
    expect(compactionChainOf(afterC1).pending).toHaveLength(1)

    // Matching plugin:auto-review/compaction folds cmp-1 into coveredCompaction and drops raw block refs.
    appendPluginRecord(session, 'plugin:auto-review/compaction', {
      compactionId: 'cmp-1',
      prevCompactionId: null,
      summary: 'User wants edits only under src.',
      route: { provider: 'test', model: 'review' },
      attempts: 1,
    })
    const covered = facts.stateOf(session)
    expect(covered.compactions).toEqual([])
    expect(covered.reviewCompactions).toEqual({})
    expect(covered.coveredCompaction).toEqual({
      compactionId: 'cmp-1',
      summary: 'User wants edits only under src.',
    })
    expect(compactionChainOf(covered)).toEqual({
      summary: 'User wants edits only under src.',
      lastCoveredId: 'cmp-1',
      pending: [],
    })

    // A request/header starting a new series resets headerSeqs; ordinary change headers append.
    const seriesHdr = session.append('request/header', {
      reason: 'series',
      header: { config: { provider: 'test', model: 'main' } },
    })
    expect(facts.stateOf(session).headerSeqs).toEqual([seriesHdr.seq])
    const changeHdr = session.append('request/header', {
      reason: 'change',
      header: { config: { provider: 'test', model: 'main' } },
    })
    expect(facts.stateOf(session).headerSeqs).toEqual([seriesHdr.seq, changeHdr.seq])
    const explicitSeriesHdr = session.append('request/header', {
      reason: 'resume',
      startsSeries: true,
      header: { config: { provider: 'test', model: 'main' } },
    })
    expect(facts.stateOf(session).headerSeqs).toEqual([explicitSeriesHdr.seq])

    // Out-of-order plugin:auto-review/compaction for a future block stays pending while covered blocks fold.
    appendPluginRecord(session, 'plugin:auto-review/compaction', {
      compactionId: 'cmp-3',
      prevCompactionId: 'cmp-2',
      summary: 'Future summary.',
      attempts: 1,
    })
    const sum2 = (session as { append: (type: string, data: unknown) => { seq: SessionSeq } }).append('compaction/summary', {
      compactionId: 'cmp-2',
      summary: [{ type: 'text', text: 'Compacted 2.' }],
      shadowedRange: { start: a2.seq, end: a2.seq },
      shadowedSeqs: [a2.seq],
      shadowedTokenCount: 10,
      provider: 'test',
      model: 'main',
    })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Compacted 2.' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-2' } as MessageSource,
    }), {
      surfaceOp: { op: 'replace', startSeq: a2.seq, endSeq: a2.seq },
      sourceEventSeqs: [sum2.seq, a2.seq],
    })
    expect(facts.stateOf(session).compactions[0]!.prevCompactionId).toBe('cmp-1')
    expect(facts.stateOf(session).reviewCompactions['cmp-3']).toBeDefined()
    appendPluginRecord(session, 'plugin:auto-review/compaction', {
      compactionId: 'cmp-2',
      prevCompactionId: 'cmp-1',
      summary: 'Updated after cmp-2.',
      attempts: 1,
    })
    expect(facts.stateOf(session).coveredCompaction).toEqual({
      compactionId: 'cmp-2',
      summary: 'Updated after cmp-2.',
    })
    // cmp-3 remains parked in reviewCompactions until main compaction cmp-3 arrives.
    expect(facts.stateOf(session).reviewCompactions['cmp-3']).toEqual({
      prevCompactionId: 'cmp-2',
      summary: 'Future summary.',
    })

    // Malformed compaction records are ignored safely.
    const beforeBad = facts.stateOf(session)
    appendPluginRecord(session, 'plugin:auto-review/compaction', { compactionId: '', prevCompactionId: null, summary: 'x', attempts: 1 })
    expect(facts.stateOf(session)).toBe(beforeBad)
    expect(compactionRecordSchema.safeParse({ compactionId: 'c1', prevCompactionId: null, summary: '', attempts: 0 }).success).toBe(true)
  })

  it('handles compaction without a preceding compaction/summary', async () => {
    const { ctx, facts } = await mount()
    ctx.sessions.registerMessageProjection(imageOffloadProjection)
    const session = await createLiveSession(ctx, { id: SessionId('no-summary'), meta: { cwd: '/workspace' } })
    const u1 = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    // Direct compact-checkpoint replacement without compaction/summary falls back to startSeq..endSeq.
    const cp = createUserMessage({
      content: [{ type: 'text', text: 'Summary' }],
      source: { kind: 'compact-checkpoint' } as MessageSource,
    })
    session.append('user/message', cp, { surfaceOp: { op: 'replace', startSeq: u1.seq, endSeq: u1.seq }, sourceEventSeqs: [u1.seq] })
    const state = facts.stateOf(session)
    expect(state.compactions).toHaveLength(1)
    expect(state.compactions[0]!.hasTrusted).toBe(true)
    expect(state.compactions[0]!.systemSeq).toBeNull()
    // Offloading an image on a later message while an uncovered compaction has systemSeq === null exercises referencedMessageSeqs.
    const u2 = session.append('user/message', createUserMessage({
      content: [{
        type: 'image',
        attachment: { attachmentId: 'img-ns' as ImageBlock['attachment']['attachmentId'], mediaType: 'image/png', bytes: 4, width: 1, height: 1 },
      }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('image/offload', { targets: [{ seq: u2.seq, imageIndexes: [0] }] })
    expect(facts.stateOf(session).imageOffloads[String(u2.seq)]).toEqual([0])
  })

  it('prunes imageOffloads across covered compactions and handles edge compaction states', async () => {
    const { ctx, facts } = await mount()
    ctx.sessions.registerMessageProjection(imageOffloadProjection)
    const session = await createLiveSession(ctx, { id: SessionId('facts-edges'), meta: { cwd: '/workspace' } })

    // plugin:auto-review/compaction before any main compaction stores the record without pruning.
    appendPluginRecord(session, 'plugin:auto-review/compaction', {
      compactionId: 'pre-1',
      prevCompactionId: null,
      summary: 'Pre-recorded',
      attempts: 1,
    })
    expect(facts.stateOf(session).compactions).toEqual([])

    // developer/message without headerSeq omits headerSeq on the ref.
    session.append('system/message', { turn: 0, step: 0, message: createSystemMessage('System.') }, { surfaceOp: 'append' })
    const devNoHdr = session.append('developer/message', {
      turn: 1,
      step: 1,
      message: createDeveloperMessage({ content: [{ type: 'text', text: 'Note' }], source: { kind: 'tool-registry' } }),
    }, { surfaceOp: 'append' })
    expect(facts.stateOf(session).activeNodes.at(-1)).toEqual({ kind: 'developer', seq: devNoHdr.seq })

    const img = (id: string): ImageBlock => ({
      type: 'image',
      attachment: {
        attachmentId: id as ImageBlock['attachment']['attachmentId'],
        mediaType: 'image/png',
        bytes: 4,
        width: 1,
        height: 1,
      },
    })
    const uImg = session.append('user/message', createUserMessage({
      content: [img('img-a')],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const a1 = session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: createAssistantMessage({
        content: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'view', arguments: '{}' }],
        source: { provider: 'test', model: 'main' },
      }),
    }, { surfaceOp: 'append' })
    const tImg = session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: ToolCallId('c1'),
        content: [img('img-b')],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    const a2 = session.append('assistant/message', {
      turn: 1,
      step: 2,
      stream: [],
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'Step 2' }],
        source: { provider: 'test', model: 'main' },
      }),
    }, { surfaceOp: 'append' })
    // Offloading images on uImg and tImg tracks only uImg because tool results are not referenced.
    session.append('image/offload', {
      targets: [
        { seq: uImg.seq, imageIndexes: [0] },
        { seq: tImg.seq, imageIndexes: [0] },
      ],
    })
    expect(facts.stateOf(session).imageOffloads).toEqual({ [String(uImg.seq)]: [0] })

    const uKeep = session.append('user/message', createUserMessage({
      content: [img('img-c')],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('image/offload', { targets: [{ seq: uKeep.seq, imageIndexes: [0] }] })
    expect(facts.stateOf(session).imageOffloads[String(uKeep.seq)]).toEqual([0])

    // Compaction shadows devNoHdr..a2, leaving uKeep active.
    const sum = (session as { append: (type: string, data: unknown) => { seq: SessionSeq } }).append('compaction/summary', {
      compactionId: 'cmp-straddle',
      summary: [{ type: 'text', text: 'Compacted' }],
      shadowedRange: { start: devNoHdr.seq, end: a2.seq },
      shadowedSeqs: [devNoHdr.seq, uImg.seq, a1.seq, tImg.seq, a2.seq],
      shadowedTokenCount: 50,
      provider: 'test',
      model: 'main',
    })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Compacted' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-straddle' } as MessageSource,
    }), {
      surfaceOp: { op: 'replace', startSeq: devNoHdr.seq, endSeq: a2.seq },
      sourceEventSeqs: [sum.seq, devNoHdr.seq, uImg.seq, a1.seq, tImg.seq, a2.seq],
    })
    // Before covering cmp-straddle, uImg's offload stays referenced by the uncovered block.
    const uncovered = facts.stateOf(session)
    expect(uncovered.imageOffloads[String(uImg.seq)]).toEqual([0])

    // Covering cmp-straddle prunes uImg's offload while retaining uKeep's offload.
    appendPluginRecord(session, 'plugin:auto-review/compaction', {
      compactionId: 'cmp-straddle',
      prevCompactionId: null,
      summary: 'Instructions.',
      attempts: 1,
    })
    expect(facts.stateOf(session).imageOffloads[String(uImg.seq)]).toBeUndefined()
    expect(facts.stateOf(session).imageOffloads[String(uKeep.seq)]).toEqual([0])

    // Direct apply edge cases: malformed compaction/summary payloads and unmatched compact-checkpoint insertAt fallback.
    const empty = factsProjection.init(session.header, SessionLogOffset(0))
    const appendAny = session as { append: (type: string, data: unknown) => SessionEvent }
    const bad1 = appendAny.append('compaction/summary', { compactionId: '', shadowedSeqs: [] })
    const bad2 = appendAny.append('compaction/summary', { compactionId: 'x', shadowedSeqs: [-1] })
    expect(factsProjection.apply(empty, bad1)).toBe(empty)
    expect(factsProjection.apply(empty, bad2)).toBe(empty)

    // Unmatched compact-checkpoint on empty activeNodes appends checkpoint at end; on system-only inserts after system.
    const cpEvent = (seq: number, withReplace: boolean, withId: boolean): SessionEvent<'user/message'> => ({
      seq: SessionSeq(seq),
      time: 0,
      type: 'user/message',
      ...(withReplace
        ? { surfaceOp: { op: 'replace' as const, startSeq: SessionSeq(90), endSeq: SessionSeq(91) } }
        : { surfaceOp: 'append' as const }),
      data: createUserMessage({
        content: [{ type: 'text', text: 'Summary' }],
        source: (withId ? { kind: 'compact-checkpoint', compactionId: 'explicit-id' } : { kind: 'compact-checkpoint' }) as MessageSource,
      }),
    })
    const onEmpty = factsProjection.apply(empty, cpEvent(10, true, true))
    expect(onEmpty.compactions[0]!.compactionId).toBe('explicit-id')
    expect(onEmpty.activeNodes.map(n => n.kind)).toEqual(['user'])

    const withSys: AutoReviewFacts = {
      ...empty,
      activeNodes: [{ kind: 'system', seq: SessionSeq(1) }, { kind: 'user', seq: SessionSeq(2), id: MessageId('u2'), speaker: 'user' }],
    }
    const onSysUnmatched = factsProjection.apply(withSys, cpEvent(11, true, false))
    expect(onSysUnmatched.compactions[0]!.compactionId).toBe('seq-11')
    expect(onSysUnmatched.activeNodes.map(n => n.kind)).toEqual(['system', 'user', 'user'])
  })

  it('excludes kept-tail request headers from a compaction block so its tool history matches the shadowed span', async () => {
    const { ctx, facts } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('cmp-tail-tools'), meta: { cwd: '/workspace' } })
    const toolA = { name: 'alpha', description: 'Alpha', parameters: { type: 'object' as const } }
    const toolB = { name: 'beta', description: 'Beta', parameters: { type: 'object' as const } }
    const toolC = { name: 'gamma', description: 'Gamma', parameters: { type: 'object' as const } }

    const h1 = session.append('request/header', {
      reason: 'initial',
      header: { config: { provider: 'test', model: 'main' }, tools: [toolA] },
    })
    const sys = session.append('system/message', { turn: 0, step: 0, message: createSystemMessage('Sys') }, { surfaceOp: 'append' })
    const u1 = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'First task.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const h2 = session.append('request/header', {
      reason: 'change',
      header: { config: { provider: 'test', model: 'main' }, tools: [toolA, toolB] },
    })
    const devShadowed = session.append('developer/message', {
      turn: 1,
      step: 1,
      message: createDeveloperMessage({
        content: [{ type: 'tool-addition', toolName: 'beta' }],
        source: { kind: 'tool-registry' },
      }),
      headerSeq: h2.seq,
    }, { surfaceOp: 'append' })

    // Kept recent tail adds toolC via a later request/header and developer/message.
    const uTail = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Recent tail.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const hTail = session.append('request/header', {
      reason: 'change',
      header: { config: { provider: 'test', model: 'main' }, tools: [toolA, toolB, toolC] },
    })
    const devTail = session.append('developer/message', {
      turn: 2,
      step: 1,
      message: createDeveloperMessage({
        content: [{ type: 'tool-addition', toolName: 'gamma' }],
        source: { kind: 'tool-registry' },
      }),
      headerSeq: hTail.seq,
    }, { surfaceOp: 'append' })

    // Compaction shadows u1..devShadowed while keeping uTail and devTail active.
    const sum = (session as { append: (type: string, data: unknown) => { seq: SessionSeq } }).append('compaction/summary', {
      compactionId: 'cmp-tail',
      summary: [{ type: 'text', text: 'Compacted' }],
      shadowedRange: { start: u1.seq, end: devShadowed.seq },
      shadowedSeqs: [u1.seq, devShadowed.seq],
      shadowedTokenCount: 20,
      provider: 'test',
      model: 'main',
    })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Compacted' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-tail' } as MessageSource,
    }), {
      surfaceOp: { op: 'replace', startSeq: u1.seq, endSeq: devShadowed.seq },
      sourceEventSeqs: [sum.seq, u1.seq, devShadowed.seq],
    })

    const state = facts.stateOf(session)
    const block = state.compactions[0]!
    expect(block.systemSeq).toBe(sys.seq)
    expect(block.headerSeqs).toEqual([h1.seq, h2.seq])
    expect(block.headerSeqs).not.toContain(hTail.seq)

    const eventMap = new Map(session.snapshotEvents().map(e => [e.seq, e]))
    const history = resolveToolHistory(block.headerSeqs, block.nodes, eventMap)
    expect(history).toEqual({
      tools: [toolA],
      updates: [{ messageId: devShadowed.data.message.id, additions: [toolB] }],
    })
    expect(state.activeNodes.map(n => n.seq)).toContain(uTail.seq)
    expect(state.activeNodes.map(n => n.seq)).toContain(devTail.seq)
  })
})

describe('review view', () => {
  it('folds records in log order, annotates failures with the user decision, and skips malformed records', async () => {
    const { ctx } = await mount()
    const session = await createLiveSession(ctx, { id: SessionId('view'), meta: { cwd: '/workspace' } })
    const m1 = MessageId('m1')
    const m2 = MessageId('m2')
    const m3 = MessageId('m3')
    const ref = { callId: ToolCallId('c1'), name: 'bash' }
    const failure = { code: 'SERVER', message: 'down' }
    appendPluginRecord(session, 'plugin:auto-review/review', { kind: 'user-decision', message: m1, decision: 'allowed' })
    const reviewed = appendPluginRecord(session, 'plugin:auto-review/review', {
      kind: 'reviewed', message: m1, calls: [{ ...ref, risk: 'low', userApproval: 'direct', outcome: 'allow' }], route: { provider: 'test', model: 'review' }, attempts: 1,
    })
    const exempt = appendPluginRecord(session, 'plugin:auto-review/review', { kind: 'exempt', message: m2, calls: [ref] })
    appendPluginRecord(session, 'plugin:auto-review/review', { kind: 'reviewed', message: m2, calls: [], route: { provider: 'test', model: 'review' }, attempts: 1 })
    const failedOld = appendPluginRecord(session, 'plugin:auto-review/review', { kind: 'failed', message: m3, calls: [ref], failure, attended: true })
    const failed = appendPluginRecord(session, 'plugin:auto-review/review', { kind: 'failed', message: m3, calls: [ref], failure, attended: false })
    appendPluginRecord(session, 'plugin:auto-review/review', { kind: 'user-decision', message: m3, decision: 'unavailable' })
    const view = ctx.sessionProjections.getProjections(session, ['autoReview']).values.autoReview
    const time = expect.any(Number) as number
    expect(view).toEqual({
      responses: [
        { seq: reviewed, time, message: m1, kind: 'reviewed', calls: [{ ...ref, risk: 'low', userApproval: 'direct', outcome: 'allow' }], route: { provider: 'test', model: 'review' }, attempts: 1 },
        { seq: exempt, time, message: m2, kind: 'exempt', calls: [ref] },
        { seq: failedOld, time, message: m3, kind: 'failed', calls: [ref], failure, attended: true },
        { seq: failed, time, message: m3, kind: 'failed', calls: [ref], failure, attended: false, userDecision: 'unavailable' },
      ],
    })
    expect(ctx.sessionProjections.summaryKeys().has('autoReview')).toBe(false)
  })

  it('validates records strictly', () => {
    const ref = { callId: 'c1', name: 'bash' }
    expect(recordSchema.safeParse({ kind: 'exempt', message: 'm', calls: [ref] }).success).toBe(true)
    expect(recordSchema.safeParse({ kind: 'exempt', message: 'm', calls: [{ ...ref, extra: 1 }] }).success).toBe(false)
    expect(recordSchema.safeParse({ kind: 'exempt', message: '', calls: [ref] }).success).toBe(false)
    expect(recordSchema.safeParse({ kind: 'user-decision', message: 'm', decision: 'maybe' }).success).toBe(false)
  })
})

describe('recovery', () => {
  it('restores a checkpoint and replays the suffix to the same state as a full replay', async () => {
    const { ctx, facts, view } = await mount()
    const parent = await createLiveSession(ctx, { id: SessionId('parent'), meta: { cwd: '/workspace' } })
    say(parent, 'Inherited.', { kind: 'user' })
    const child = await fork(ctx, parent, 'child')
    descriptor(child)
    say(child, 'Delegated task.', { kind: 'user' })
    const ref = { callId: ToolCallId('c1'), name: 'bash' }
    appendPluginRecord(child, 'plugin:auto-review/review', { kind: 'failed', message: MessageId('m1'), calls: [ref], failure: { code: 'X', message: 'y' }, attended: true })
    const checkpoint = JSON.parse(JSON.stringify(checkpointRowsOf(ctx, child))) as CheckpointRows
    say(child, 'Parent follow-up.', { kind: 'agent-message', form: 'relay', senderSessionId: parent.id })
    say(child, 'Skill.', { kind: 'skill-invocation' })
    appendPluginRecord(child, 'plugin:auto-review/review', { kind: 'user-decision', message: MessageId('m1'), decision: 'rejected' })
    appendPluginRecord(child, 'plugin:auto-review/review', { kind: 'exempt', message: MessageId('m2'), calls: [ref] })

    const log = {
      header: child.header,
      events: child.snapshotEvents(),
      inheritedEventCount: child.inheritedEventCount,
      eventState: 'detached' as const,
    }
    expect(checkpoint['autoReviewFacts']?.seq).toBeGreaterThan(0)
    const full = restoreCheckpoint(ctx, {}, log)
    const suffix = restoreCheckpoint(ctx, checkpoint, log)
    expect(suffix.checkpoint['autoReviewFacts']?.val).toEqual(full.checkpoint['autoReviewFacts']?.val)
    expect(suffix.checkpoint['autoReview']?.val).toEqual(full.checkpoint['autoReview']?.val)
    expect(full.checkpoint['autoReviewFacts']?.val).toEqual(facts.stateOf(child))
    expect(full.checkpoint['autoReview']?.val).toEqual(view.stateOf(child))
    expect(suffix.snapshot.values.autoReview).toEqual(view.stateOf(child))

    // An incompatible checkpoint refolds from the start of the log.
    const stale: CheckpointRows = Object.fromEntries(
      Object.entries(checkpoint).map(([key, row]) => [key, { ...row, ver: row.ver + 1 }]),
    )
    expect(restoreCheckpoint(ctx, stale, log).checkpoint['autoReviewFacts']?.val)
      .toEqual(full.checkpoint['autoReviewFacts']?.val)
  })
})
