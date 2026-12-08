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
const noop = () => {}
const AppOperation = z.object({ params: z.object({ appHandle: z.string() }) })
type Agent = CuaWindowRead['agent']
type Verify = (handle: CuaWindowRead['appHandle'], signal: AbortSignal) => Promise<void>
interface Owner {
  take: (signal: AbortSignal) => Promise<unknown>
  verify: Verify
  read?: CuaWindowRead
  signal: AbortSignal
  staged: z.output<typeof Rows>
  used: boolean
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
    const existing = owners.get(agent)
    if (existing && !existing.used && AppOperation.safeParse(exec.arguments).success) existing.used = true
    const { callId, rootCallId, token, name } = exec
    const verify: Verify = async (appHandle, signal) => {
      // Before the first window read, the ordinary application query revalidates this handle's original grant.
      const args = { method: 'listWindows', params: { appHandle } }
      await definition.execute(args, {
        arguments: args, agent, name, callId, rootCallId, token, signal, deferContext: noop, concludeTurn: noop,
      })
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
      signal: closed.signal, verify: call.verify, staged: [], used: false,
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
    if (decision.kind === 'reject' || !owner?.used || signal.aborted) return decision
    const connection = AbortSignal.any([owner.signal, lifetime.signal])
    const active = AbortSignal.any([signal, connection])
    try {
      // A cancelled step may still receive a destructive take's reply. Keep that batch for the next accepted step.
      const result = owner.read
        ? await owner.read.client.request('takeWindowActivity', {}, connection)
        : await owner.take(connection)
      owner.staged.push(...Rows.parse(result))
    } catch (error) {
      if (!connection.aborted) ctx.logger.warn('Could not collect window activity: %s', error)
    }
    if (active.aborted || !owner.staged.length) return decision
    const allowed = new Set<CuaWindowRead['appHandle']>()
    for (const handle of new Set(owner.staged.map(row => row.appHandle))) {
      try {
        if (owner.read) await owner.read.access.readCached(owner.read.client, handle, active, async () => undefined)
        else await owner.verify(handle, active)
        allowed.add(handle)
      } catch (error) {
        if (active.aborted) break
        ctx.logger.warn('Could not verify window activity: %s', error)
      }
    }
    if (active.aborted) return decision
    const messages = [...decision.messages]
    for (const { appHandle, source, windowId } of owner.staged.splice(0)) {
      if (!allowed.has(appHandle)) continue
      const actor = source === 'agent' ? 'another agent' : 'a user or an automated program'
      const notice = `Activity from ${actor} was detected on window ${windowId} after your last interaction with it.`
      messages.push(createUserMessage({
        source: { kind: 'cua-activity', form: 'notice', summary: 'Computer use activity update' },
        content: [{ type: 'text', text: `<system-reminder>\n${notice} Check its current state before acting on an earlier observation.\n</system-reminder>` }],
      }))
    }
    return { ...decision, messages }
  }, { prepend: true })
  return { createChannel, windowRead(read) {
    const owner = owners.get(read.agent)
    if (owner) { owner.read = read; owner.used = true }
    return noop
  } }
}
