/** Answer Stagehand's native model requests in the disposable Chromium process only. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

const inference = z.object({
  model: z.string(), input: z.array(z.unknown()),
  text: z.object({ format: z.object({ name: z.enum(['Observation', 'Extraction', 'Metadata', 'Act']) }) }),
})

function scriptedResponse(postData: string) {
  const { model, input, text } = inference.parse(JSON.parse(postData))
  const tree = JSON.stringify(input.at(-1))
  const elementId = tree.match(/\[(\d+-\d+)\] button: Save/)?.[1]
  if (text.format.name === 'Observation' || text.format.name === 'Act') assert(elementId, 'No Save button in the real page')
  const action = { elementId, description: 'Press Save', method: 'click', arguments: [] }
  const answers = {
    Observation: { elements: [action] }, Extraction: { area: 'South' },
    Metadata: { progress: 'Area read', completed: true }, Act: { action, twoStep: false },
  }
  const answer = answers[text.format.name]
  return JSON.stringify({
    id: 'resp_survey', object: 'response', created_at: 1, status: 'completed', model,
    output: [{ id: 'msg_survey', type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: JSON.stringify(answer), annotations: [] }] }],
    usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 },
  })
}

const event = z.object({ method: z.string().optional(), id: z.number().optional(), sessionId: z.string().optional(),
  params: z.unknown().optional(), error: z.unknown().optional() })

/** Mock only inference. The released tools observe, extract and click inside a real local page. */
export class BrowserModel {
  private socket?: WebSocket
  private readonly errors: unknown[] = []
  private finished = false

  /**
   * Wait for the Stagehand extension's network fixture before issuing any model-assisted call.
   * @param root - this run's private TMPDIR, shared with the writer.
   * @param signal - command cancellation.
   */
  async connect(root: string, signal: AbortSignal) {
    const profiles = (await readdir(root)).filter(name => name.startsWith('dsh-stagehand-chrome-'))
    assert.equal(profiles.length, 1, 'Expected one Chromium owned by this scenario')
    const contents = await readFile(join(root, profiles[0]!, 'DevToolsActivePort'), 'utf8')
    const [port, path] = contents.trim().split('\n')
    assert(port && /^\d+$/.test(port) && path?.startsWith('/devtools/browser/'), 'Invalid Chromium endpoint')
    const socket = this.socket = new WebSocket(`ws://127.0.0.1:${port}${path}`)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    await once(socket, 'open', { signal: deadline })
    const ready = Promise.withResolvers<boolean>()
    const stop = () => { ready.reject(new Error('Stagehand model fixture did not start')) }
    deadline.addEventListener('abort', stop, { once: true })
    const disconnected = () => {
      if (this.finished) return
      const error = new Error('Stagehand disconnected before completing the browser scenario')
      this.errors.push(error)
      ready.reject(error)
      this.finished = true
    }
    socket.addEventListener('error', disconnected)
    socket.addEventListener('close', disconnected)
    let serial = 0
    let enabled: number | undefined
    const send = (method: string, params: object, sessionId?: string) => {
      const id = ++serial
      socket.send(JSON.stringify({ id, method, params, sessionId }))
      return id
    }
    socket.addEventListener('message', (incoming) => {
      try {
        assert(typeof incoming.data === 'string')
        const message = event.parse(JSON.parse(incoming.data))
        if (message.error) throw new Error('Failed to configure the Stagehand model fixture', { cause: message.error })
        if (enabled && message.id === enabled) ready.resolve(true)
        if (message.method === 'Target.attachedToTarget') {
          const { sessionId, targetInfo } = z.object({
            sessionId: z.string(), targetInfo: z.object({ url: z.string() }),
          }).parse(message.params)
          if (!/^chrome-extension:\/\/[a-z]+\/service-worker\.js$/.test(targetInfo.url)) return
          enabled = send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.openai.com/v1/responses' }] }, sessionId)
        }
        if (message.method === 'Fetch.requestPaused') {
          const { requestId, request } = z.object({
            requestId: z.string(), request: z.object({ postData: z.string() }),
          }).parse(message.params)
          send('Fetch.fulfillRequest', {
            requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
            body: Buffer.from(scriptedResponse(request.postData)).toString('base64'),
          }, message.sessionId)
        }
      } catch (error) {
        this.errors.push(error)
        ready.reject(error)
      }
    })
    send('Target.setAutoAttach', {
      autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'service_worker' }, { exclude: true }],
    })
    try {
      await ready.promise
    } finally {
      deadline.removeEventListener('abort', stop)
    }
  }

  /** The last page observation was verified. Chromium may now exit normally. */
  finish() {
    this.finished = true
  }

  /** Release the fixture after the historical application closes its browser. */
  async [Symbol.asyncDispose]() {
    this.finished = true
    if (this.socket && this.socket.readyState !== WebSocket.CLOSED) {
      const closed = once(this.socket, 'close')
      this.socket.close()
      await closed
    }
    if (this.errors.length) throw new AggregateError(this.errors, 'Stagehand inference fixture failed')
  }
}
