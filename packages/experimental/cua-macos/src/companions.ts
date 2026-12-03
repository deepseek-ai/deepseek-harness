/** Companions the shared helper application starts for a Host, lending them its Accessibility and Screen Recording grants. */
import { z } from 'zod'
import type { CuaCompanionLauncher } from '@deepseek-ai/dsh-cua'
import { NativeClient, type NativeChannelFactory, type NativeClientConfig } from '@deepseek-ai/dsh-cua/native-client'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'

const Started = z.object({ pid: z.number().int().positive() }).strict()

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
  const clients = new Set<NativeClient>()
  const release = (client: NativeClient): Promise<void> => {
    clients.delete(client)
    return client.dispose().catch((error: unknown) => { logger.warn(error) })
  }
  return {
    async launch(request, signal) {
      signal.throwIfAborted()
      const client = new NativeClient(owner, config, createChannel)
      clients.add(client)
      const held = (): void => { void release(client) }
      signal.addEventListener('abort', held, { once: true })
      try {
        const started = Started.parse(await client.request('spawnCompanion',
          { executable: request.executable, arguments: [...request.arguments], socket: request.socket }, signal))
        return { pid: started.pid }
      } catch (error) {
        signal.removeEventListener('abort', held)
        await release(client)
        throw error
      }
    },
    async dispose() {
      await Promise.all([...clients].map(release))
    },
  }
}
