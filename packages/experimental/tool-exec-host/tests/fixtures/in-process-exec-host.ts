/** Test execution host whose daemon serves the protocol in this process; its `env.cwd` is this process's directory. */
import { PassThrough } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import { serveConnection } from '@deepseek-ai/dsh-exec-host/src/daemon.ts'

/**
 * Register an execution host served in this process.
 * @param ctx - context with `execHosts`.
 * @param handle - execution host handle.
 * @param displayName - user-facing name.
 * @returns the registration disposer.
 */
export function registerInProcessExecHost(ctx: Context, handle: string, displayName = handle): () => void {
  return ctx.execHosts.register({ handle: ctx.execHosts.handle(handle), displayName }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 1000 })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
    },
  })
}
