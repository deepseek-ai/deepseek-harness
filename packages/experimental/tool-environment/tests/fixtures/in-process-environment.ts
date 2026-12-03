/** Test environment whose daemon serves the protocol in this process; its `env.cwd` is this process's directory. */
import { PassThrough } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import { serveConnection } from '@deepseek-ai/dsh-environment/src/daemon.ts'

/**
 * Register an environment served in this process.
 * @param ctx - context with `environments`.
 * @param handle - environment handle.
 * @param displayName - user-facing name.
 * @returns the registration disposer.
 */
export function registerInProcessEnvironment(ctx: Context, handle: string, displayName = handle): () => void {
  return ctx.environments.register({ handle: ctx.environments.handle(handle), displayName }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 1000 })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
    },
  })
}
