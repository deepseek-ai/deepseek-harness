/** Pull the owning connection's pending window notices before an accepted model step. */
// Both platform providers implement the same window-watch delivery and message format.
/* jscpd:ignore-start */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CuaBackend, CuaWindowRead } from '@deepseek-ai/dsh-cua'
import { NativeClient, type NativeChannelFactory } from '@deepseek-ai/dsh-cua/native-client'
import { z } from 'zod'
import type { WindowsNativeRuntime } from './native-runtime.ts'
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

const windowList = new Intl.ListFormat('en', { type: 'conjunction' })

function activityText(rows: z.output<typeof Rows>): string {
  const windows = { 'external-input': new Set<string>(), agent: new Set<string>() }
  for (const { source, windowId } of rows) windows[source].add(windowId)

  const lines: string[] = []
  for (const source of ['external-input', 'agent'] as const) {
    const ids = [...windows[source]].sort((a, b) => Number(a) - Number(b))
    if (!ids.length) continue
    const actor = source === 'agent' ? 'Another agent' : 'A user or an automated program'
    const noun = ids.length === 1 ? 'window' : 'windows'
    lines.push(`${actor} interacted with ${noun} ${windowList.format(ids)}.`)
  }

  const body = windows['external-input'].size + windows.agent.size === 1
    ? `${lines[0]} Check its current state before acting on an earlier observation.`
    : [...lines, 'Recheck any listed window before relying on an earlier observation.'].join('\n')
  return `<system-reminder>\n${body}\n</system-reminder>`
}

/**
 * Bind private activity queries to the native connection used by each Agent.
 * @param ctx - Provider lifetime and model-step events.
 * @param config - Validated Windows provider settings.
 * @param runtime - Shared Windows helper for action and private reader connections.
 * @returns Native connection factory and authorized window-read hook for the shared executor.
 */
export function watchWindowActivity(ctx: Context, config: Config, runtime: WindowsNativeRuntime): Pick<CuaBackend, 'createChannel' | 'windowRead'> {
  const calls = new AsyncLocalStorage<{ agent: Agent; verify: Verify }>()
  const owners = new WeakMap<Agent, Owner>()
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() })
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
    const { recentActivityWindowMs, inputGap, maxDiffNotifications } = config
    const bounds = { ...native, inputGap, recentActivityWindowMs, maxDiffNotifications }
    if (!call) return runtime.connect(bounds)
    const readKey = randomUUID()
    const closed = new AbortController()
    const channel = runtime.connect({ ...bounds, activityReadKey: readKey })
    let reader: NativeClient | undefined
    const entry: Owner = {
      signal: closed.signal, verify: call.verify, staged: [], used: false,
      take: (signal) => {
        reader ??= new NativeClient(owner, native, (_host, bounds) => runtime.connect({ ...bounds, recentActivityWindowMs: 'off', inputGap }))
        return reader.request('takeWindowActivity', { readKey }, signal)
      },
    }
    owners.set(call.agent, entry)
    const close = () => {
      closed.abort()
      if (owners.get(call.agent) === entry) owners.delete(call.agent)
    }
    const done = (async () => {
      try { await channel.done } finally { close(); await reader?.dispose() }
    })()
    return { stdin: channel.stdin, stdout: channel.stdout, done,
      get heldInputsReleased() { return channel.heldInputsReleased === true },
      close() { close(); channel.close() },
      async waitForClose() { try { await channel.waitForClose() } finally { await reader?.dispose() } } }
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    const owner = owners.get(agent)
    if (decision.kind === 'reject' || !owner?.used || signal.aborted) return decision
    const connection = AbortSignal.any([owner.signal, lifetime.signal])
    const active = AbortSignal.any([signal, connection])
    const cancelled = () => active.aborted
    try {
      // A cancelled step may still receive a destructive take's reply. Keep that batch for the next accepted step.
      const result = owner.read
        ? await owner.read.client.request('takeWindowActivity', {}, connection)
        : await owner.take(connection)
      owner.staged.push(...Rows.parse(result))
    } catch (error) {
      if (!connection.aborted) ctx.logger.warn('Could not collect window activity: %s', error)
    }
    if (cancelled() || !owner.staged.length) return decision
    const allowed = new Set<CuaWindowRead['appHandle']>()
    for (const handle of new Set(owner.staged.map(row => row.appHandle))) {
      try {
        if (owner.read) await owner.read.access.readCached(owner.read.client, handle, active, () => Promise.resolve())
        else await owner.verify(handle, active)
        allowed.add(handle)
      } catch (error) {
        if (cancelled()) break
        ctx.logger.warn('Could not verify window activity: %s', error)
      }
    }
    if (cancelled()) return decision
    const rows = owner.staged.splice(0).filter(row => allowed.has(row.appHandle))
    if (!rows.length) return decision
    const notice = createUserMessage({
      source: { kind: 'cua-activity', form: 'notice', summary: 'Computer use activity update' },
      content: [{ type: 'text', text: activityText(rows) }],
    })
    return { ...decision, messages: [...decision.messages, notice] }
  }, { prepend: true })
  return { createChannel, windowRead(read) {
    const owner = owners.get(read.agent)
    if (owner) { owner.read = read; owner.used = true }
    return noop
  } }
}
/* jscpd:ignore-end */
