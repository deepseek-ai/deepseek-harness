/** Drive the published ACP profile with the public stdio client in a disposable home. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Readable, Writable } from 'node:stream'
import { client, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'

/**
 * Run a complete ACP turn and wait for the agent to release its Session write handle.
 * @param args - installed npm binary and selected profile.
 * @param cwd - private user project.
 * @param env - full child environment.
 * @param prompt - synthetic request.
 * @param stop - recording cancellation.
 */
export async function recordAcp(args: string[], cwd: string, env: NodeJS.ProcessEnv, prompt: string, stop: AbortSignal) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(90_000)])
  signal.throwIfAborted()
  const child = spawn(process.execPath, args, { cwd, env, stdio: 'pipe' })
  let diagnostic = ''
  child.stderr.on('data', (part: Buffer) => { diagnostic = (diagnostic + part.toString()).slice(-2000) })
  const closed = once(child, 'close')
  const cancel = () => { child.kill('SIGKILL') }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    )
    const connection = client({ name: 'session-upgrades' })
      .onNotification(methods.client.session.update, async () => {})
      .onRequest(methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' } }))
      .connect(stream)
    const agent = connection.agent
    const { session } = methods.agent
    await agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    const { sessionId } = await agent.request(session.new, { cwd, mcpServers: [] })
    const result = await agent.request(session.prompt, { sessionId, prompt: [{ type: 'text', text: prompt }] })
    assert.equal(result.stopReason, 'end_turn')
    await agent.request(session.close, { sessionId })
    child.stdin.end()
    await closed
    await connection.closed
    assert.equal(child.exitCode, 0, diagnostic)
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    await closed
  }
}
