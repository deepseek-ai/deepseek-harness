/** Pull the owning connection's pending window notices before an accepted model step. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CuaBackend, CuaWindowRead } from '@deepseek-ai/dsh-cua'
import { NativeClient, type NativeChannelFactory } from '@deepseek-ai/dsh-cua/native-client'
import { z } from 'zod'
import { createSharedNativeChannel } from './shared-native.ts'
import type { Config } from './index.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Activity detected since the Agent last used a window. */
    'cua-activity': { kind: 'cua-activity'; form: 'notice'; summary: string }
  }
}

const Rows = z.array(z.object({
  appHandle: z.string().min(1).transform(handle => handle as CuaWindowRead['appHandle']),
  windowId: z.string().regex(/^[1-9][0-9]{0,9}$/),
  source: z.enum(['agent', 'external-input']),
}).strict())
type Agent = CuaWindowRead['agent']
type Verify = (handle: CuaWindowRead['appHandle'], signal: AbortSignal) => Promise<void>
interface Owner {
  take: (signal: AbortSignal) => Promise<unknown>
  verify: Verify
  read?: CuaWindowRead
  signal: AbortSignal
}

/**
 * Bind private activity queries to the native connection used by each Agent.
 * @param ctx - Provider lifetime and model-step events.
 * @param config - Validated macOS provider settings.
 * @returns Native connection factory and authorized window-read hook for the shared executor.
 */
export function watchWindowActivity(ctx: Context, config: Config): Pick<CuaBackend, 'createChannel' | 'windowRead'> {
  const calls = new AsyncLocalStorage<{ agent: Agent; verify: Verify }>()
  const owners = new WeakMap<Agent, Owner>()
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  ctx.on('tools/execute', (exec, next) => {
    const { agent, definition } = exec
    if (exec.name !== 'cua' || !agent || !definition) return next()
    const verify: Verify = async (appHandle, signal) => {
      // Before the first window read, the ordinary application query revalidates this handle's original grant.
      await definition.execute({ method: 'listWindows', params: { appHandle } },
        { ...exec, signal, deferContext() {}, concludeTurn() {} })
    }
    return calls.run({ agent, verify }, next)
  })
  const createChannel: NativeChannelFactory = (owner, native) => {
    const call = calls.getStore()
    if (!call) return createSharedNativeChannel(owner, native, config)
    const readKey = randomUUID()
    const closed = new AbortController()
    const channel = createSharedNativeChannel(owner, native, { ...config, activityReadKey: readKey })
    let reader: NativeClient | undefined
    const entry: Owner = {
      signal: closed.signal, verify: call.verify,
      take: (signal) => {
        reader ??= new NativeClient(owner, native, (host, bounds) => createSharedNativeChannel(host, bounds,
          { ...config, recentActivityWindowMs: 'off' }))
        return reader.request('takeWindowActivity', { readKey }, signal)
      },
    }
    owners.set(call.agent, entry)
    const close = () => {
      closed.abort()
      if (owners.get(call.agent) === entry) owners.delete(call.agent)
    }
    const done = channel.done.finally(async () => { close(); await reader?.dispose() })
    return { stdin: channel.stdin, stdout: channel.stdout, done,
      close() { close(); channel.close() },
      async waitForClose() { try { await channel.waitForClose() } finally { await reader?.dispose() } } }
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    const owner = owners.get(agent)
    if (decision.kind === 'reject' || !owner) return decision
    const active = AbortSignal.any([signal, owner.signal, lifetime.signal])
    const messages = [...decision.messages]
    try {
      const rows = Rows.parse(owner.read
        ? await owner.read.client.request('takeWindowActivity', {}, active)
        : await owner.take(active))
      for (const [handle, group] of Map.groupBy(rows, row => row.appHandle)) {
        try {
          if (owner.read) {
            await owner.read.access.readCached(owner.read.client, handle, active, async () => undefined)
          } else await owner.verify(handle, active)
          active.throwIfAborted()
          for (const row of group) {
            const actor = row.source === 'agent' ? 'Another agent' : 'A user or an automated program'
            messages.push(createUserMessage({
              source: { kind: 'cua-activity', form: 'notice', summary: 'Computer use activity update' },
              content: [{ type: 'text', text: `<system-reminder>\n${actor} interacted with window ${row.windowId}. Check its current state before acting on an earlier observation.\n</system-reminder>` }],
            }))
          }
        } catch (error) {
          if (active.aborted) return decision
          ctx.logger.warn('Could not verify window activity: %s', error)
        }
      }
    } catch (error) {
      if (!active.aborted) ctx.logger.warn('Could not collect window activity: %s', error)
    }
    return active.aborted ? decision : { ...decision, messages }
  }, { prepend: true })
  return { createChannel, windowRead(read) {
    const owner = owners.get(read.agent)
    if (owner) owner.read = read
    return () => {}
  } }
}
