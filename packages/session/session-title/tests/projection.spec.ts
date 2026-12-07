import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { type SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session, SessionSeq as SessionSeqType } from '@deepseek-ai/dsh-session'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionTitleService from '@deepseek-ai/dsh-session-title'
import { brandString } from '@deepseek-ai/dsh-brand'
import { checkpointRowsOf, createLiveSession, MemorySessionDataService, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { DecodedSessionLog } from '@deepseek-ai/dsh-agent-loop-testkit'

const CONFIG = { fallbackMaxWords: 8, fallbackMaxBytes: 64, maxTitleBytes: 256 }

async function harness(withTitleService: boolean): Promise<{ ctx: Context; session: Session }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  if (withTitleService) await ctx.plugin(SessionTitleService, CONFIG)
  return { ctx, session: await createLiveSession(ctx, { id: brandString<SessionId>('titled') }) }
}

/** The complete decoded log of a live Session, for a checkpoint replay. */
function logOf(session: Session): DecodedSessionLog {
  return {
    header: session.header,
    events: session.snapshotEvents(),
    inheritedEventCount: session.inheritedEventCount,
    eventState: 'shared-frozen',
  }
}

function appendTitle(session: Session, title: string): SessionSeqType {
  const messageSeq = session.snapshotEvents().find(event =>
    event.type === 'user/message' && event.data.source.kind === 'user')?.seq
    ?? session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Title source' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq
  return session.append('session/title', {
    title, messageSeqs: [messageSeq], source: { kind: 'fallback' },
  }).seq
}

describe('title projection unit', () => {
  it('serves null before the first title event', async () => {
    const { ctx, session } = await harness(true)
    const snapshot = ctx.sessionProjections.getProjections(session)
    expect(snapshot.values.title).toBeNull()
    expect(checkpointRowsOf(ctx, session).title).toEqual({ ver: 1, seq: -1, val: null })
  })

  it('serves the latest title last-wins and notifies the change feed with the causing seq', async () => {
    const { ctx, session } = await harness(true)
    const changes: { key: string; value: unknown; seq: SessionSeqType }[] = []
    ctx.sessionProjections.onChanged((_session, key, value, seq) => {
      changes.push({ key, value, seq })
    })
    const firstSeq = appendTitle(session, 'First title')
    const secondSeq = appendTitle(session, 'Second title')
    session.append('turn/start', { turn: 1 })
    expect(changes.filter(change => change.key === 'title')).toEqual([
      // The first driven event (the appended user/message) publishes the initial null view once.
      { key: 'title', value: null, seq: SessionSeq(firstSeq - 1) },
      { key: 'title', value: 'First title', seq: firstSeq },
      { key: 'title', value: 'Second title', seq: secondSeq },
    ])
    const snapshot = ctx.sessionProjections.getProjections(session)
    expect(snapshot.values.title).toBe('Second title')
    expect(snapshot.asOfSeq).toBe(session.seq - 1)
  })

  it('reads the version-1 string checkpoint format used by existing title caches', async () => {
    const { ctx, session } = await harness(true)
    const logged = appendTitle(session, 'Logged title')

    // A row at the log end is served as stored: the logged title stays unseen.
    const { snapshot } = restoreCheckpoint(ctx, {
      title: { ver: 1, seq: logged, val: 'Cached title' },
    }, logOf(session))
    expect(snapshot.values.title).toBe('Cached title')
  })

  it('folds titles already in the log when the service mounts late (lazy cell build)', async () => {
    const { ctx, session } = await harness(false)
    appendTitle(session, 'Pre-mount title')
    await ctx.plugin(SessionTitleService, CONFIG)
    expect(ctx.sessionProjections.getProjections(session).values.title).toBe('Pre-mount title')
  })

  it('has no title key without the title service, and drops it when the service unloads (HMR safety)', async () => {
    const { ctx, session } = await harness(false)
    expect('title' in ctx.sessionProjections.getProjections(session).values).toBe(false)
    const fiber = await ctx.plugin(SessionTitleService, CONFIG)
    appendTitle(session, 'Ephemeral')
    expect(ctx.sessionProjections.getProjections(session).values.title).toBe('Ephemeral')
    await fiber.dispose()
    expect('title' in ctx.sessionProjections.getProjections(session).values).toBe(false)
  })

  it('keeps thousands of title inputs as a bounded aggregate and checkpoints it', async () => {
    const { ctx, session } = await harness(false)
    session.append('turn/start', { turn: 1 })
    for (let index = 0; index < 5_000; index++) {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: `message ${String(index)}` }],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })
    }
    await ctx.plugin(SessionTitleService, CONFIG)

    const state = checkpointRowsOf(ctx, session).titleInput?.val
    expect(state).toMatchObject({ count: 5_000, first: { text: 'message 0' }, lastSeq: session.seq - 1 })
    expect(checkpointRowsOf(ctx, session).titleInput).toBeDefined()
  })

  it('rejects a version-matching checkpoint with inconsistent title input counters', async () => {
    const { ctx, session } = await harness(true)
    const checkpoint = checkpointRowsOf(ctx, session)
    const row = checkpoint.titleInput
    expect(row).toBeDefined()
    const invalidStates = [
      { first: null, count: 1, lastSeq: null },
      { first: { seq: 1, text: 'first' }, count: 1, lastSeq: null },
      { first: { seq: 1, text: 'first' }, count: 0, lastSeq: 1 },
      { first: { seq: 2, text: 'first' }, count: 1, lastSeq: 1 },
    ]
    // A rejected row is discarded: the key refolds from `init` as if the row were absent.
    const fromInit = restoreCheckpoint(ctx, {}, logOf(session))
    for (const state of invalidStates) {
      const malformed = {
        ...checkpoint,
        titleInput: { ...row!, val: state },
      }
      const restored = restoreCheckpoint(ctx, malformed, logOf(session))
      expect(restored.checkpoint.titleInput).toEqual(fromInit.checkpoint.titleInput)
      expect(restored.snapshot.error).toBeUndefined()
    }

    const consistent = { first: { seq: 1, text: 'first' }, count: 1, lastSeq: 1 }
    expect(restoreCheckpoint(ctx, {
      ...checkpoint,
      titleInput: { ...row!, val: consistent },
    }, logOf(session)).checkpoint.titleInput?.val).toEqual(consistent)
  })
})
