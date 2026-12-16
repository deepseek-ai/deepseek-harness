/** Hold the direct child until the parent starts its request after the handoff. */
export const name = 'python-snapshot-subagent-order'

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Scenario-local host context.
 * @param {{ parentSessionId: string, prompt: string, callId: string }} config - Parent call and child prompt.
 */
export function apply(ctx, config) {
  const pending = new Set()
  let disposed = false
  let resultRecorded = false
  let requestStarted = false

  ctx.effect(() => async () => {
    disposed = true
    const waits = [...pending]
    for (const wait of waits) wait.reject(new Error('subagent snapshot barrier disposed'))
    await Promise.allSettled(waits.map(wait => wait.done))
  })
  ctx.on('session/event', (session, event) => {
    if (session.id === config.parentSessionId && event.type === 'tool/result' && event.data.message.source.callId === config.callId) {
      resultRecorded = true
    }
  })
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (!resultRecorded || requestStarted || agent.session.id !== config.parentSessionId || frame.type !== 'start') return
    requestStarted = true
    for (const wait of pending) wait.resolve()
  })
  ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal }, next) => {
    if (agent.session.header.parentSession !== config.parentSessionId || turn !== 1 || step !== 1
      || !messages.some(message => message.content.some(block => block.type === 'text' && block.text === config.prompt))) {
      return next()
    }
    signal.throwIfAborted()
    if (disposed) throw new Error('subagent snapshot barrier disposed')
    if (!requestStarted) {
      const wait = Promise.withResolvers()
      const abort = () => { wait.reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      wait.done = wait.promise.finally(() => {
        signal.removeEventListener('abort', abort)
        pending.delete(wait)
      })
      pending.add(wait)
      await wait.done
    }
    signal.throwIfAborted()
    if (disposed) throw new Error('subagent snapshot barrier disposed')
    return next()
  })
}
