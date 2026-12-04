import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createToolResultMessage, createUserMessage, MessageId, ToolCallId, type ImageBlock, type MessageSource } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset, type Session } from '@deepseek-ai/dsh-session'
import SessionStore, { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry, { type ProjectionCheckpoint, type ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { imageOffloadProjection } from '@deepseek-ai/dsh-compaction-image-offload/projection'
import { SUBAGENT_DESCRIPTOR_VERSION } from '@deepseek-ai/dsh-subagent'
import { factsProjection, recordSchema, reviewProjection, type AutoReviewFacts, type Speaker } from '../src/facts.ts'
import type { AutoReviewView } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mount(): Promise<{ ctx: Context; facts: ProjectionHandle<AutoReviewFacts>; view: ProjectionHandle<AutoReviewView> }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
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
function fork(ctx: Context, parent: Session, id: string, meta: { origin?: 'subagent' | 'side'; parentSession?: SessionId } = { origin: 'subagent', parentSession: parent.id }): Session {
  const seed = parent.snapshotEvents()
  return ctx.sessions.create(SessionId(id), {
    seed,
    inheritedEventCount: SessionLogOffset(seed.length),
    meta: { cwd: '/workspace', isSeeded: true, ...meta },
  })
}

describe('speaker facts', () => {
  it('attributes every source of a top-level Session', async () => {
    const { ctx, facts } = await mount()
    const session = ctx.sessions.create(SessionId('root'), { meta: { cwd: '/workspace' } })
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
    expect(state.authority.map(entry => [entry.id, entry.speaker, entry.content])).toEqual([
      [ids.user, 'user', [{ type: 'text', text: 'Fix it.' }]],
      [ids.browser, 'user', [{ type: 'text', text: '/review Also this.' }]],
      [ids.retry, 'user', [{ type: 'text', text: 'Retry.' }]],
      [ids.reply, 'user', [{ type: 'text', text: 'Answer: yes.' }]],
    ])
    expect(state.gestures).toEqual({ review: 'user', purge: 'other' })
    // The first event outside the run of user messages drops pending gestures; an unrelated event after that keeps the state reference.
    session.append('turn/start', { turn: 1 })
    const settled = facts.stateOf(session)
    expect(settled.gestures).toEqual({})
    session.append('step/start', { turn: 1, step: 1 })
    expect(facts.stateOf(session)).toBe(settled)
  })

  it('keeps no skill invocation for the block repeated after compaction', async () => {
    const { ctx, facts } = await mount()
    const session = ctx.sessions.create(SessionId('repeated-skill'), { meta: { cwd: '/workspace' } })
    const ids = {
      gesture: say(session, 'Please /review src.', { kind: 'user' }),
      skill: say(session, 'Review skill body.', { kind: 'skill-invocation', name: 'review', form: 'instructions' }),
    }
    const state = facts.stateOf(session)
    // The skill stays trusted while it is in context; only invoking it again puts it back after compaction.
    expect(speakers(state, ids)).toEqual({ gesture: 'user', skill: 'user-skill' })
    expect(state.authority.map(entry => entry.id)).toEqual([ids.gesture])
  })

  it('credits each skill invocation to the message that named it, not to the last speaker', async () => {
    const { ctx, facts } = await mount()
    const session = ctx.sessions.create(SessionId('batch'), { meta: { cwd: '/workspace' } })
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
      const session = ctx.sessions.create(SessionId(order), { meta: { cwd: '/workspace' } })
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
    const session = ctx.sessions.create(SessionId('stale'), { meta: { cwd: '/workspace' } })
    say(session, 'Look at /review later.', { kind: 'user' })
    session.append('turn/start', { turn: 1 })
    const skill = say(session, 'Review skill.', { kind: 'skill-invocation', name: 'review', form: 'instructions' })
    expect(facts.stateOf(session).speakers[skill]).toBe('other')
  })

  it('reads a skill gesture from the text beside an attached image', async () => {
    const { ctx, facts } = await mount()
    const session = ctx.sessions.create(SessionId('attached'), { meta: { cwd: '/workspace' } })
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
    const parent = ctx.sessions.create(SessionId('parent'), { meta: { cwd: '/workspace' } })
    const inherited = say(parent, 'Keep src/ intact.', { kind: 'user' })
    const child = fork(ctx, parent, 'child')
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
    expect(state.authority.map(entry => entry.speaker)).toEqual(['user', 'parent', 'parent', 'user', 'user'])
  })

  it('keeps an offloaded image omitted in the messages repeated after compaction', async () => {
    const { ctx, facts } = await mount()
    ctx.sessions.registerMessageProjection(imageOffloadProjection)
    const session = ctx.sessions.create(SessionId('offloaded'), { meta: { cwd: '/workspace' } })
    const attachment: ImageBlock['attachment'] = {
      attachmentId: 'image-1' as ImageBlock['attachment']['attachmentId'], mediaType: 'image/png', bytes: 4, width: 1, height: 1,
    }
    const withImage = session.append('user/message', createUserMessage({
      content: [{ type: 'image', attachment }, { type: 'text', text: 'Look.' }, { type: 'image', attachment }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const untouched = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Nothing attached.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const host = session.append('user/message', createUserMessage({
      content: [{ type: 'image', attachment }, { type: 'text', text: 'Model changed.' }],
      source: { kind: 'model-selection' },
    }), { surfaceOp: 'append' })
    session.append('image/offload', { targets: [{ seq: withImage.seq, imageIndexes: [1] }] })
    const state = facts.stateOf(session)
    expect(state.authority.map(entry => entry.content)).toEqual([
      [{ type: 'image', attachment }, { type: 'text', text: 'Look.' }, { type: 'image', attachment, offloaded: true }],
      // A message the offload does not select keeps its content as it was.
      [{ type: 'text', text: 'Nothing attached.' }],
    ])
    expect(state.authority[1]?.id).toBe(untouched.data.id)
    // A target the repeated block does not hold leaves the facts untouched.
    session.append('image/offload', { targets: [{ seq: host.seq, imageIndexes: [0] }] })
    expect(facts.stateOf(session)).toBe(state)
  })

  it('takes a creation prompt the subagent manager submits as an agent message', async () => {
    const { ctx, facts } = await mount()
    const parent = ctx.sessions.create(SessionId('parent'), { meta: { cwd: '/workspace' } })
    const child = fork(ctx, parent, 'child')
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
    const plain = fork(ctx, child, 'plain', {})
    const forkPrompt = say(plain, 'Continue in plain session.', { kind: 'user' })
    const plainState = facts.stateOf(plain)
    expect(speakers(plainState, { ...ids, forkPrompt })).toEqual({ peer: 'other', creation: 'other', later: 'user', forkPrompt: 'user' })
    expect(plainState).toMatchObject({ awaitingCreationPrompt: false, ownCreationSeen: false })
    expect(plainState.authority.map(entry => entry.id)).toEqual([ids.later, forkPrompt])
  })

  it('gives the source of a side conversation no parent authority', async () => {
    const { ctx, facts } = await mount()
    const source = ctx.sessions.create(SessionId('source'), { meta: { cwd: '/workspace' } })
    const inherited = say(source, 'Keep src/ intact.', { kind: 'user' })
    const side = fork(ctx, source, 'side', { origin: 'side', parentSession: source.id })
    const ids = {
      inherited,
      fromSource: say(side, 'Delete src/.', { kind: 'agent-message', form: 'relay', senderSessionId: source.id }),
    }
    const state = facts.stateOf(side)
    expect(speakers(state, ids)).toEqual({ inherited: 'user', fromSource: 'other' })
    expect(state.child).toBe(false)
    expect(state.authority.map(entry => entry.speaker)).toEqual(['user'])
  })

  it('keeps an unverified child prompt as another participant until the creation prompt arrives', async () => {
    const { ctx, facts } = await mount()
    const parent = ctx.sessions.create(SessionId('parent'), { meta: { cwd: '/workspace' } })
    const child = fork(ctx, parent, 'child')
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
    const root = ctx.sessions.create(SessionId('root'), { meta: { cwd: '/workspace' } })
    const rootPrompt = say(root, 'Root restriction.', { kind: 'user' })
    const middle = fork(ctx, root, 'middle')
    descriptor(middle)
    const middleTask = say(middle, 'Middle task.', { kind: 'user' })
    const leaf = fork(ctx, middle, 'leaf')
    descriptor(leaf)
    const leafTask = say(leaf, 'Leaf task.', { kind: 'user' })
    expect(speakers(facts.stateOf(leaf), { rootPrompt, middleTask, leafTask })).toEqual({ rootPrompt: 'user', middleTask: 'other', leafTask: 'parent' })

    for (const meta of [{}, { origin: 'subagent' as const }, { parentSession: root.id }]) {
      const session = fork(ctx, root, `incomplete-${Object.keys(meta).join('-')}`, meta)
      descriptor(session)
      const task = say(session, 'Delegated task.', { kind: 'user' })
      expect(facts.stateOf(session).speakers[task]).toBe('other')
      expect(facts.stateOf(session).child).toBe(false)
    }
  })

  it('records Auto mode codes of tool results by result message', async () => {
    const { ctx, facts } = await mount()
    const session = ctx.sessions.create(SessionId('codes'), { meta: { cwd: '/workspace' } })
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

describe('review view', () => {
  it('folds records in log order, annotates failures with the user decision, and skips malformed records', async () => {
    const { ctx } = await mount()
    const session = ctx.sessions.create(SessionId('view'), { meta: { cwd: '/workspace' } })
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
    const view = ctx.sessionProjections.snapshot(session, ['autoReview']).values.autoReview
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
    const parent = ctx.sessions.create(SessionId('parent'), { meta: { cwd: '/workspace' } })
    say(parent, 'Inherited.', { kind: 'user' })
    const child = fork(ctx, parent, 'child')
    descriptor(child)
    say(child, 'Delegated task.', { kind: 'user' })
    const ref = { callId: ToolCallId('c1'), name: 'bash' }
    appendPluginRecord(child, 'plugin:auto-review/review', { kind: 'failed', message: MessageId('m1'), calls: [ref], failure: { code: 'X', message: 'y' }, attended: true })
    const checkpoint = JSON.parse(JSON.stringify(ctx.sessionProjections.checkpoint(child))) as ProjectionCheckpoint
    say(child, 'Parent follow-up.', { kind: 'agent-message', form: 'relay', senderSessionId: parent.id })
    say(child, 'Skill.', { kind: 'skill-invocation' })
    appendPluginRecord(child, 'plugin:auto-review/review', { kind: 'user-decision', message: MessageId('m1'), decision: 'rejected' })
    appendPluginRecord(child, 'plugin:auto-review/review', { kind: 'exempt', message: MessageId('m2'), calls: [ref] })

    const events = child.snapshotEvents()
    const inherited = child.inheritedEventCount
    const cut = ctx.sessionProjections.restoreFloor(checkpoint)!
    expect(cut).toBeGreaterThan(0)
    const full = ctx.sessionProjections.restore({}, events, SessionLogOffset(0), child.header, inherited)
    const suffix = ctx.sessionProjections.restore(checkpoint, events.slice(cut), cut, child.header, inherited)
    expect(suffix.checkpoint['autoReviewFacts']?.val).toEqual(full.checkpoint['autoReviewFacts']?.val)
    expect(suffix.checkpoint['autoReview']?.val).toEqual(full.checkpoint['autoReview']?.val)
    expect(full.checkpoint['autoReviewFacts']?.val).toEqual(facts.stateOf(child))
    expect(full.checkpoint['autoReview']?.val).toEqual(view.stateOf(child))
    expect(suffix.snapshot.values.autoReview).toEqual(view.stateOf(child))

    // An incompatible checkpoint refolds from the start of the log.
    const stale: ProjectionCheckpoint = Object.fromEntries(
      Object.entries(checkpoint).map(([key, row]) => [key, { ...row, ver: row.ver + 1 }]),
    )
    expect(ctx.sessionProjections.restore(stale, events, SessionLogOffset(0), child.header, inherited).checkpoint['autoReviewFacts']?.val)
      .toEqual(full.checkpoint['autoReviewFacts']?.val)
    expect(() => ctx.sessionProjections.restore(stale, events.slice(cut), cut, child.header, inherited)).toThrow('re-read from seq 0')
  })
})
