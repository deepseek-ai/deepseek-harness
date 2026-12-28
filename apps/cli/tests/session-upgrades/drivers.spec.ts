/** Exercise recording failures without installing historical packages or using live credentials. */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { recordAcp } from './acp.ts'
import { BrowserModel } from './browser.ts'
import { startIfScripted } from './model.ts'
import { detail, execute } from './process.ts'
import { recordWeb } from './web.ts'
import { workspace } from './workspace.ts'

describe('historical process ownership', () => {
  it('distinguishes an interrupted writer from an install deadline', async () => {
    const controller = new AbortController()
    const run = (timeout: number) => execute(process.execPath, ['-e', 'setInterval(()=>{},1000)'],
      { cwd: process.cwd(), env: {}, timeout }, controller.signal)
    await expect(run(100)).rejects.toThrow('after 100 ms')
    const active = run(20_000)
    const reason = new Error('SIGINT')
    controller.abort(reason)
    await expect(active).rejects.toMatchObject({ cause: reason })
  })

  it('reports an ACP spawn failure, a nonzero exit with stderr and an abort', async () => {
    await using paths = await workspace()
    const controller = new AbortController()
    const run = (script: string, cwd = paths.root) => recordAcp(['-e', script], cwd, {}, 'sample', controller.signal)
    const failure = await run('', join(paths.root, 'absent')).catch((error: unknown) => error)
    expect(detail(failure)).toContain('ENOENT')
    await expect(run('process.stderr.write("调查 🌊");process.exitCode=27')).rejects.toThrow(/27.*调查 🌊/)
    const pending = run('setInterval(()=>{},1000)')
    controller.abort(new Error('cancelled by caller'))
    await expect(pending).rejects.toThrow('cancelled by caller')
  })

  it('retains the exit status and output after Web startup', async () => {
    await using paths = await workspace()
    const script = [
      'const server=require("node:http").createServer(()=>{process.stderr.write("survey stopped");process.exit(25)})',
      'server.listen(0,"127.0.0.1",()=>console.log("dsh web: http://127.0.0.1:"+server.address().port))',
    ].join('\n')
    const recording = recordWeb(['-e', script, '--'], paths.root, {}, 'test', AbortSignal.timeout(10_000))
    await expect(recording).rejects.toThrow(/Web writer exited \(25\).*survey stopped/s)
  })

  it('reports a pending model handler failure even after its HTTP connection is closed', async () => {
    const entered = Promise.withResolvers<boolean>()
    const answer = Promise.withResolvers<string>()
    const server = await startIfScripted(true, () => {
      entered.resolve(true)
      return answer.promise
    })
    assert(server)
    const request = fetch(server.url + '/messages', {
      method: 'POST', body: JSON.stringify({ model: 'test', messages: [] }), signal: AbortSignal.timeout(5_000),
    }).catch((error: unknown) => error)
    try {
      await Promise.race([entered.promise, request])
    } finally {
      const closing = server[Symbol.asyncDispose]()
      await request
      answer.reject(new Error('failed after close'))
      await expect(closing).rejects.toThrow('scripted provider rejected a request')
    }
  })

  it.each([true, false])('keeps an unexpected browser disconnect visible after setup (finished = %s)', async (finished) => {
    await using paths = await workspace()
    const folder = join(paths.root, 'dsh-stagehand-chrome-example')
    await mkdir(folder)
    await writeFile(join(folder, 'DevToolsActivePort'), '12345\n/devtools/browser/example')
    const socket = new EventTarget()
    class TestConnection extends EventTarget {
      static CLOSED = 3
      readyState = 1
      constructor() {
        super()
        socket.addEventListener('stop', () => {
          this.readyState = 3
          this.dispatchEvent(new Event('close'))
        })
        queueMicrotask(() => this.dispatchEvent(new Event('open')))
      }
      send(data: string) {
        const { method, id } = JSON.parse(data) as { method: string; id: number }
        const message = method === 'Target.setAutoAttach' ? {
          method: 'Target.attachedToTarget',
          params: { sessionId: 'local', targetInfo: { url: 'chrome-extension://test/service-worker.js' } },
        } : { id }
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })))
      }
    }
    vi.stubGlobal('WebSocket', TestConnection)
    try {
      const browser = new BrowserModel()
      await browser.connect(paths.root, new AbortController().signal)
      if (finished) browser.finish()
      socket.dispatchEvent(new Event('stop'))
      const closed = browser[Symbol.asyncDispose]()
      if (finished) await closed
      else await expect(closed).rejects.toThrow('Stagehand inference fixture failed')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
