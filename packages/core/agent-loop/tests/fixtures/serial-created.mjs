/** Awaited creation context shared by TypeScript and Python SDK snapshots. */
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { buildSessionHeader } from '@deepseek-ai/dsh-session'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'

export const name = 'serial-created-fixture'
export const inject = ['agents', 'sessions']

/** Install ordered creation listeners whose context must precede the first turn. */
export function apply(ctx, config = {}) {
  const checkedCancellation = new WeakSet()
  // Fixture-owned service without a persistence backend: product SessionData stays in memory and never joins the SDK store.
  const dataContext = new Context()
  const dataReady = Promise.resolve(dataContext.plugin(PersistedSessionDataService))
  ctx.effect(() => () => dataContext.fiber.dispose())
  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    if (checkedCancellation.has(agent)
      || (!config.checkRootCancellation && agent.session.header.origin !== 'subagent')) return next()
    checkedCancellation.add(agent)
    const pending = {
      id: randomUUID(), role: 'user',
      content: [{ type: 'text', text: 'Cancellation checkpoint probe.' }],
      source: { kind: `plugin:${name}` },
    }
    agent.inject(pending)
    const failure = new Error('fixture queue-clear refusal')
    const stopRejecting = ctx.on('internal/dispatch', (_mode, eventName, args) => {
      if (eventName !== 'session/event') return
      const [session, event] = args
      if (session === agent.session && event.type === 'agent/inbox/spliced'
        && event.data.outcome === 'canceled' && (event.data.removedCount ?? 0) > 0) throw failure
    })
    let rejected = false
    try {
      try {
        agent.cancel({ kind: 'user' })
      } catch (error) {
        // `emit()` aggregates listener errors, so the veto arrives as an
        // AggregateError carrying this fixture's failure; any other error is
        // still a real mismatch.
        const isolated = error === failure
          || (error instanceof AggregateError && error.errors.includes(failure))
        if (!isolated) throw error
        rejected = true
      }
    } finally {
      stopRejecting()
    }
    if (!rejected || !signal.aborted) throw new Error('expected queue-clear rejection and activity cancellation')
    agent.inbox.remove(pending.id)
    for (const message of messages) {
      const waking = message.source.kind === 'user' || message.source.kind === 'agent-message'
      agent.send(message, waking ? 'next-turn' : 'next-step', waking)
    }
    return next()
  })
  const ready = new WeakSet()
  ctx.on('agent/created', async ({ agent }) => {
    await setImmediate()
    let forkSummary = ''
    if (agent.session.header.origin !== 'subagent') {
      await dataReady
      const source = agent.session
      const parent = await dataContext.sessionData.create(
        buildSessionHeader(`${agent.id}:fork-source`, source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
        { seed: source.snapshotEvents() },
      )
      const fork = await parent.fork(`${agent.id}:ordinary-fork`, { at: parent.snapshotEvents().at(-1).seq })
      const nested = await fork.fork(`${fork.header.id}:nested-fork`, { at: fork.snapshotEvents().at(-1).seq })
      for (const independent of [fork, nested]) {
        if (independent.header.parentSession !== undefined || independent.header.origin !== undefined
          || !independent.header.isSeeded) throw new Error('ordinary fork retained a creator relationship')
      }
      await dataContext.sessionData.create(
        buildSessionHeader(`${agent.id}:historical-clone`, { parentSession: parent.header.id, isSeeded: true }),
        {
          seed: parent.snapshotEvents(), inheritedEventCount: parent.seq,
          parentSource: { sessionId: parent.header.id, endSeq: parent.seq },
        },
      )
      forkSummary = ' Ordinary and nested forks are independent; historical fork metadata remains readable.'
    }
    agent.inject({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: 'Serial agent creation completed.' + forkSummary }],
      source: { kind: `plugin:${name}` },
    })
    ready.add(agent)
  })
  ctx.on('agent/created', ({ agent }) => {
    if (!ready.has(agent)) throw new Error('creation listeners ran out of order')
  })
}
