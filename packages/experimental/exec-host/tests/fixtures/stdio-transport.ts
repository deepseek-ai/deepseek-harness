/** Test transport: runs a command whose standard input and output carry the protocol, such as `daemon-entry.ts serve --stdio`. */

import { ExecHostHandle } from '../../src/handle.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { ExecHostOpenContext, ExecHostTransport } from '../../src/index.ts'

export const name = 'test-stdio-transport'
export const inject = ['execHosts', 'subprocess']

export interface Config {
  readonly execHost: string
  readonly command: [string, ...string[]]
  readonly cwd: string
  /** Records each open's confirmation callback for assertions. */
  readonly opens?: ExecHostOpenContext[]
}

export function apply(ctx: Context, config: Config): void {
  const transport: ExecHostTransport = {
    async open(context) {
      config.opens?.push(context)
      const [program, ...args] = config.command
      const executable = await ctx.subprocess.resolveExecutable(program, undefined, context.signal)
      const handle = ctx.subprocess.spawn({
        argv: [executable, ...args], cwd: config.cwd, graceMs: 2000,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 4096 } },
      })
      const stderr = (): string => {
        const text = handle.collected.stderr?.readFrom(0).text.trim() ?? ''
        return text === '' ? '' : `: ${text}`
      }
      const ended = handle.done.then(
        outcome => new Error(`daemon exited with ${outcome.signal ?? `code ${outcome.exitCode}`}${stderr()}`),
        (error: unknown) => new Error(`daemon failed: ${(error as Error).message}${stderr()}`),
      )
      return { input: handle.stdout!, output: handle.stdin!, security: { kind: 'authenticated-transport' }, ended, close: () => { handle.terminate() } }
    },
  }
  ctx.effect(() => ctx.execHosts.register({ handle: ExecHostHandle(config.execHost), displayName: config.execHost }, transport), 'test-stdio-transport')
}
