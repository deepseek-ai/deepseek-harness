/** Companions the shared helper application starts for a Host, lending them its Accessibility and Screen Recording grants. */
import { z } from 'zod'
import type { CuaCompanionLauncher } from '@deepseek-ai/dsh-cua'
import { NativeClient, type NativeChannelFactory, type NativeClientConfig } from '@deepseek-ai/dsh-cua/native-client'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'

const Ready = z.object({ ready: z.literal(true) }).strict()

/** The launcher this provider installs, with the disposal that closes its remaining connections. */
export interface CompanionLauncher extends CuaCompanionLauncher {
  /** Close every connection still holding the helper for a companion. @returns Completion after the connections closed. */
  dispose(): Promise<void>
}

/**
 * Start each companion over a control connection of its own. The connection stays open until the companion's signal
 * aborts, which keeps the helper application running and responsible for the companion.
 * @param owner - Provider owning the startup command of the shared helper.
 * @param config - Native runtime identity, operation limits and connection deadlines.
 * @param createChannel - Connection factory of this provider.
 * @param logger - Receives a failed connection close.
 * @returns The launcher.
 */
export function createCompanionLauncher(owner: { subprocess: Pick<SubprocessRuntime, 'spawn'> }, config: NativeClientConfig,
  createChannel: NativeChannelFactory, logger: { warn(error: unknown): void }): CompanionLauncher {
  const connections = new Set<() => Promise<void>>()
  return {
    async startCompanion(kind, socket, signal) {
      signal.throwIfAborted()
      const client = new NativeClient(owner, config, createChannel)
      let closing: Promise<void> | undefined
      const release = (): Promise<void> => {
        closing ??= client.dispose().catch((error: unknown) => { logger.warn(error) }).finally(() => {
          connections.delete(release)
          signal.removeEventListener('abort', aborted)
        })
        return closing
      }
      const aborted = (): void => { void release() }
      connections.add(release)
      signal.addEventListener('abort', aborted, { once: true })
      try {
        Ready.parse(await client.request('startCompanion', { kind, socket }, signal))
      } catch (error) {
        await release()
        throw error
      }
    },
    async dispose() {
      await Promise.all(Array.from(connections, close => close()))
    },
  }
}
