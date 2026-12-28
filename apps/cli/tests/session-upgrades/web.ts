/** Early Web API for writers that predate both the SDK and the SDK preset profile. */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

async function request(base: string, method: string, payload: object, signal: AbortSignal) {
  const response = await fetch(`${base}/api/${method}`, {
    method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload }),
  })
  if (!response.ok) throw new Error(`${method} failed with HTTP ${response.status}`)
  const { result } = z.object({ result: z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), value: z.unknown() }),
    z.object({ ok: z.literal(false), error: z.object({ message: z.string() }) }),
  ]) }).parse(await response.json())
  if (!result.ok) throw new Error(`${method} failed: ${result.error.message}`)
  return result.value
}

/**
 * Drive a real preset through the original local Web RPC. The Host allocates
 * the port. Its history acknowledges the end of the turn before teardown.
 * @param args - installed dsh entry, Web profile and launch patches.
 * @param project - disposable workspace.
 * @param env - isolated environment with a local model endpoint.
 * @param prompt - original user task.
 * @param stop - run cancellation signal.
 * @param selectPreset - an explicit change after creation, before the first turn.
 */
export async function recordWeb(
  args: string[], project: string, env: NodeJS.ProcessEnv, prompt: string, stop: AbortSignal, selectPreset?: string,
) {
  const failure = new AbortController()
  const signal = AbortSignal.any([stop, failure.signal, AbortSignal.timeout(120_000)])
  signal.throwIfAborted()
  const child = spawn(process.execPath, [...args, '--host', '127.0.0.1', '--port', '0'], {
    cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const ready = Promise.withResolvers<string>()
  let stopping = false
  let output = ''
  let failed: { cause: unknown } | undefined
  const onData = (chunk: string) => {
    output = (output + chunk).slice(-8_192).replace(/^\p{Surrogate}/u, '')
    const address = output.match(/dsh web: (http:\/\/(?:127\.0\.0\.1|localhost):\d+)\s/)?.[1]
    if (address) ready.resolve(address)
  }
  child.stdout.setEncoding('utf8').on('data', onData)
  child.stderr.setEncoding('utf8').on('data', onData)
  child.once('error', (error) => { failure.abort(error) })
  const closed = new Promise<void>((resolve) => {
    child.once('close', (code, exitSignal) => {
      if (!stopping) failure.abort(new Error(`Web writer exited (${code ?? exitSignal}): ${output}`))
      resolve()
    })
  })
  const abort = () => {
    ready.reject(signal.reason)
    child.kill('SIGKILL')
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const base = await ready.promise
    const created = await request(base, 'session.create', { cwd: project }, signal)
    const { sessionId } = z.object({ sessionId: z.string() }).parse(created)
    if (selectPreset) await request(base, 'agentPreset.select', { sessionId, agentPreset: selectPreset }, signal)
    await request(base, 'session.prompt', { sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] }, signal)
    for (;;) {
      const history = await request(base, 'session.history', { sessionId, maxMessages: 100 }, signal)
      const { events } = z.object({ events: z.array(z.object({ event: z.object({ type: z.string() }) })) }).parse(history)
      if (events.some(row => row.event.type === 'turn/end')) break
      await delay(50, undefined, { signal })
    }
  } catch (cause) {
    failed = { cause }
  } finally {
    stopping = true
    child.kill('SIGTERM')
    const timer = setTimeout(abort, 8_000)
    try {
      await closed
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
  // A fetch can fail before Node delivers the child's final status and flushes stderr.
  signal.throwIfAborted()
  if (failed) throw new Error(`Web writer exited (${child.exitCode ?? child.signalCode}): ${output}`, failed)
}
