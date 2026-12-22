/** The plugin between Computer Use events and a scripted animator process, hand-mounted and through the Loader. */
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { AppCastOverlaySource } from '@deepseek-ai/dsh-app-cast'
import type { Agent, AgentPauseId } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CuaOperationPrepareEvent, CuaOperationSubmitEvent } from '@deepseek-ai/dsh-cua'
import type { CuaApplicationId } from '@deepseek-ai/dsh-cua/types'
import { SessionSeq, type Session, type SessionId, type TurnEndReason } from '@deepseek-ai/dsh-session'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { afterEach, expect, test, vi } from 'vitest'
import * as Animations from '../src/index.ts'
import { animatorExecutable } from '../src/animator.ts'
import { resolveHintLocale } from '../src/locales.ts'
import { processes } from './process.ts'

// Whether this package holds a built animator depends on the machine; each test decides it.
const built = vi.hoisted(() => ({ animator: true }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, existsSync: (path: string) => /dsh-cua-animator(?:\.exe)?$/u.test(path) ? built.animator : fs.existsSync(path) }
})

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  built.animator = true
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks() }
})

const session = brandString<Agent['id']>('animated-session')
const child = brandString<Agent['id']>('animated-child-session')
const pointer = { x: 120, y: 80, gesture: { kind: 'drag' as const, toX: 300, toY: 90, durationMs: 400 } }
const input: CuaOperationPrepareEvent = { sessionId: session, method: 'drag', windowId: '42', input: { type: 'pointer', ...pointer } }
const app = { appId: brandString<CuaApplicationId>('a'.repeat(64)), appName: 'Notes' }
const notes = { ...app, windowId: '42' }

const configure = (id: number, reducedMotion = false) => ({
  id, method: 'configure', reducedMotion,
  defaultHint: 'DeepSeek Harness is operating', defaultShortHint: 'DSH operating',
})

async function fixture() {
  const ctx = new Context()
  const p = processes()
  cleanup.push(() => { p.close() }, () => ctx.fiber.dispose())
  ctx.provide('subprocess', { spawn: p.spawn } as Pick<SubprocessRuntime, 'spawn'> as SubprocessRuntime)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const plugin = await ctx.plugin(Animations, Animations.Config({ timeoutMs: 2500 }))
  /** The Session submits one operation, which finishes with `finished`. */
  const submit = (method: CuaOperationSubmitEvent['method'], target?: CuaOperationSubmitEvent['target'],
    finished: CuaOperationSubmitEvent['finished'] = Promise.resolve({})): void => {
    ctx.emit('cua/operation-submit', { sessionId: session, method, ...(target && { target }), finished })
  }
  /** The Session's Agent is disposed. */
  const disposed = (): void => { ctx.emit('agent/disposed', { agent: { id: session } as Agent }) }
  /** One turn of `owner` ends. */
  const turnEnded = (owner: SessionId = session, reason: TurnEndReason = { kind: 'completed' }): void => {
    ctx.emit('session/event', { id: owner } as Session,
      { type: 'turn/end', seq: SessionSeq(1), time: 0, data: { turn: 1, reason } })
  }
  return { ctx, p, warn, plugin, submit, disposed, turnEnded }
}

test('the prepared operation waits for the animator to answer its pointer instruction', async () => {
  const { ctx, p } = await fixture()
  let prepared = false
  const preparing = ctx.parallel('cua/operation-prepare', input).then(() => { prepared = true })
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toEqual({ id: 2, method: 'point', owner: session, window: '42', pointer, timeoutMs: 2500 })
  expect(prepared).toBe(false)
  animator.answer(1)
  animator.answer(2)
  await preparing
  expect(animator.received.map(message => message.method)).toEqual(['configure', 'point'])
  // The animator is the executable that this package's native build leaves for the Host's platform.
  const executable = animatorExecutable(fileURLToPath(new URL('..', import.meta.url)), process.platform, process.arch)
  expect(p.specs).toEqual([expect.objectContaining({ argv: [executable], graceMs: 2500 })])
})

test('an operation without pointer input in a named window starts no animator and does not wait', async () => {
  const { ctx, p } = await fixture()
  await ctx.parallel('cua/operation-prepare', { sessionId: session, method: 'listApps' })
  await ctx.parallel('cua/operation-prepare', { sessionId: session, method: 'typeText', windowId: '42', input: { type: 'text', text: 'typed' } })
  await ctx.parallel('cua/operation-prepare', { sessionId: session, method: 'pressKey', input: { type: 'key', key: 'a', modifiers: ['shift'] } })
  await ctx.parallel('cua/operation-prepare', { sessionId: session, method: 'click', input: { type: 'pointer', ...pointer } })
  expect(p.specs).toEqual([])
})

test('a finished operation on a window settles it, and one that names no window sends nothing', async () => {
  const { p, submit } = await fixture()
  const finished: PromiseWithResolvers<{ windowId?: string }> = Promise.withResolvers()
  submit('listApps')
  submit('listWindows', app)
  submit('screenshot', notes, finished.promise)
  await Promise.resolve()
  expect(p.spawn).not.toHaveBeenCalled()
  finished.resolve({})
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toEqual({ id: 2, method: 'settle', owner: session, window: '42' })
  expect(animator.received).toHaveLength(2)
})

test('activate and show on an application settle the window that the finished request reports', async () => {
  const { p, submit } = await fixture()
  submit('activate', app, Promise.resolve({ windowId: '7' }))
  submit('show', app, Promise.resolve({ windowId: '8' }))
  // An activation that failed, or whose application has no window in front, reports none.
  submit('activate', app)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toEqual({ id: 2, method: 'settle', owner: session, window: '7' })
  expect(await animator.at(2)).toEqual({ id: 3, method: 'settle', owner: session, window: '8' })
  expect(animator.received).toHaveLength(3)
})

test('completed and aborted turns clear only their Session on a running animator', async () => {
  const { ctx, p, submit, turnEnded } = await fixture()
  turnEnded()
  expect(p.spawn).not.toHaveBeenCalled()
  submit('screenshot', notes)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toEqual({ id: 2, method: 'settle', owner: session, window: '42' })
  ctx.emit('session/event', { id: session } as Session, { type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } })
  turnEnded(child)
  turnEnded(session, { kind: 'aborted', reason: { kind: 'user' } })
  expect(await animator.at(2)).toEqual({ id: 3, method: 'clear', owner: child })
  expect(await animator.at(3)).toEqual({ id: 4, method: 'clear', owner: session })
})

test('a window operation that completes after a clear still settles its window', async () => {
  const { p, submit, turnEnded } = await fixture()
  submit('screenshot', notes)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toEqual({ id: 2, method: 'settle', owner: session, window: '42' })
  const finished = Promise.withResolvers<{ windowId?: string }>()
  submit('show', app, finished.promise)
  turnEnded()
  expect(await animator.at(2)).toEqual({ id: 3, method: 'clear', owner: session })
  finished.resolve({ windowId: '7' })
  expect(await animator.at(3)).toEqual({ id: 4, method: 'settle', owner: session, window: '7' })
})

test('a disposed Agent clears its drawings only when an animator is running', async () => {
  const { ctx, p, disposed } = await fixture()
  disposed()
  await Promise.resolve()
  expect(p.spawn).not.toHaveBeenCalled()
  const preparing = ctx.parallel('cua/operation-prepare', input)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toMatchObject({ id: 2, method: 'point' })
  animator.answer(1)
  animator.answer(2)
  await preparing
  disposed()
  expect(await animator.at(2)).toEqual({ id: 3, method: 'clear', owner: session })
})

test('a tracking warning reaches the Host before the animator answers without failing pointer input', async () => {
  const { ctx, p, warn } = await fixture()
  const preparing = ctx.parallel('cua/operation-prepare', input)
  const animator = await p.animator(0)
  const message = 'NATIVE_TRACKING_HOOK: SetWinEventHook failed for events 0x8001-0x800B'
  animator.stderr.write(message + '\r\n')
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'CUA_ANIMATOR_DIAGNOSTIC', message }))
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toMatchObject({ id: 2, method: 'point' })
  animator.answer(1)
  animator.answer(2)
  await preparing
  expect(animator.terminate).not.toHaveBeenCalled()
})

test('an animator failure outside a prepared operation is logged', async () => {
  const { p, warn, submit, disposed } = await fixture()
  submit('click', notes)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  animator.answer(1)
  expect(await animator.at(1)).toEqual({ id: 2, method: 'settle', owner: session, window: '42' })
  animator.answer(2, 'The window identifier is invalid.')
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'CUA_ANIMATOR_FAILED' })) })
  disposed()
  expect(await animator.at(2)).toEqual({ id: 3, method: 'clear', owner: session })
  animator.answer(3, 'The owner is unknown.')
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(2) })
  // An animator that exits unsuccessfully on its own is logged as well.
  animator.exit.resolve({ exitCode: 3, signal: null })
  await vi.waitFor(() => { expect(warn).toHaveBeenLastCalledWith(expect.objectContaining({ code: 'CUA_ANIMATOR_EXITED' })) })
})

test('a package without a built animator leaves Computer Use events without listeners', async () => {
  built.animator = false
  const { ctx, p, submit } = await fixture()
  let registered = 0
  ctx.provide('cuaAnimationPreference', {
    blocked: { get: () => true },
    onChange: () => () => {},
    register: () => {
      registered++
      return () => { registered-- }
    },
    available: () => registered > 0,
  })
  await Promise.resolve()
  expect(registered).toBe(0)
  await ctx.parallel('cua/operation-prepare', input)
  submit('click', notes)
  await Promise.resolve()
  expect(p.spawn).not.toHaveBeenCalled()
})

test('disposing the plugin removes its listeners and stops the animator', async () => {
  const { ctx, p, plugin, disposed } = await fixture()
  const preparing = ctx.parallel('cua/operation-prepare', input)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  animator.answer(1)
  animator.answer((await animator.at(1)).id)
  await preparing
  await plugin.dispose()
  expect(animator.terminate).toHaveBeenCalledOnce()
  expect(animator.waitForExit).toHaveBeenCalledOnce()
  await ctx.parallel('cua/operation-prepare', input)
  disposed()
  expect(p.spawn).toHaveBeenCalledOnce()
})

test('the Loader composition mounts the plugin with its configured limit once a process owner is provided', async () => {
  const ctx = new Context()
  const p = processes()
  cleanup.push(() => { p.close() }, () => ctx.fiber.dispose())
  ctx.baseUrl = new URL('./fixtures/', import.meta.url).href
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, 'cua-animations': Animations })
  await ctx.loader.create({ name: 'cordis:include', config: { path: new URL('./fixtures/cordis.yml', import.meta.url).href } })
  await ctx.loader.await()
  // No process owner yet: the plugin waits for it and the event has no listener.
  await ctx.parallel('cua/operation-prepare', input)
  expect(p.spawn).not.toHaveBeenCalled()
  ctx.provide('subprocess', { spawn: p.spawn } as Pick<SubprocessRuntime, 'spawn'> as SubprocessRuntime)
  await ctx.loader.await()
  const preparing = ctx.parallel('cua/operation-prepare', input)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toMatchObject({ method: 'point', owner: session, window: '42', timeoutMs: 4000 })
  animator.answer(1)
  animator.answer(2)
  await preparing
  expect('default' in Animations).toBe(false)
})

test('the animation preference declares availability and switches the animator to static reduced-motion mode', async () => {
  const ctx = new Context()
  const p = processes()
  cleanup.push(() => { p.close() }, () => ctx.fiber.dispose())
  ctx.provide('subprocess', { spawn: p.spawn } as Pick<SubprocessRuntime, 'spawn'> as SubprocessRuntime)
  let blocked = true
  let registered = 0
  const listeners = new Set<() => void>()
  const notify = (): void => { for (const listener of listeners) listener() }
  const preference = {
    blocked: { get: () => blocked },
    onChange: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    register: () => {
      registered++
      return () => { registered-- }
    },
    available: () => registered > 0,
  }
  const withdrawPreference = ctx.provide('cuaAnimationPreference', preference)
  const plugin = await ctx.plugin(Animations, Animations.Config({ timeoutMs: 2500 }))
  expect(preference.available()).toBe(true)
  expect(ctx.events.dispatch('parallel', ['cua/operation-prepare'])).toHaveLength(1)
  // Toggling while no animator is running does not spawn one.
  blocked = false
  notify()
  blocked = true
  notify()
  expect(p.spawn).not.toHaveBeenCalled()
  // The first operation under reduced motion configures the fresh animator before sending the pointer instruction.
  const first = ctx.parallel('cua/operation-prepare', input)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual({
    id: 1, method: 'configure', reducedMotion: true,
    defaultHint: 'DeepSeek Harness is operating', defaultShortHint: 'DSH operating',
  })
  expect(await animator.at(1)).toEqual({ id: 2, method: 'point', owner: session, window: '42', pointer, timeoutMs: 2500 })
  animator.answer(1)
  animator.answer(2)
  await first
  // Toggling live updates the running animator without restarting it; unchanged updates send nothing.
  blocked = false
  notify()
  expect(await animator.at(2)).toEqual({
    id: 3, method: 'configure', reducedMotion: false,
    defaultHint: 'DeepSeek Harness is operating', defaultShortHint: 'DSH operating',
  })
  animator.answer(3)
  notify()
  blocked = true
  notify()
  expect(await animator.at(3)).toEqual({
    id: 4, method: 'configure', reducedMotion: true,
    defaultHint: 'DeepSeek Harness is operating', defaultShortHint: 'DSH operating',
  })
  animator.answer(4)
  expect(p.spawn).toHaveBeenCalledOnce()
  // After an exit, the next operation re-applies reduced motion to the replacement animator.
  animator.exit.resolve({ exitCode: 0, signal: null })
  await vi.waitFor(() => { expect(animator.stdin.writable).toBe(true) })
  await Promise.resolve()
  const second = ctx.parallel('cua/operation-prepare', input)
  const restarted = await p.animator(1)
  expect(await restarted.at(0)).toEqual({
    id: 5, method: 'configure', reducedMotion: true,
    defaultHint: 'DeepSeek Harness is operating', defaultShortHint: 'DSH operating',
  })
  expect(await restarted.at(1)).toEqual({ id: 6, method: 'point', owner: session, window: '42', pointer, timeoutMs: 2500 })
  restarted.answer(5)
  restarted.answer(6)
  await second
  // Withdrawing the preference while blocked restores animated mode on the running animator.
  withdrawPreference()
  await vi.waitFor(() => { expect(preference.available()).toBe(false) })
  expect(await restarted.at(2)).toEqual({
    id: 7, method: 'configure', reducedMotion: false,
    defaultHint: 'DeepSeek Harness is operating', defaultShortHint: 'DSH operating',
  })
  restarted.answer(7)
  await plugin.dispose()
  expect(ctx.events.dispatch('parallel', ['cua/operation-prepare'])).toHaveLength(0)
})

test('cursor watches do not launch the animator, follow replacements and end independently', async () => {
  const { ctx, p, warn } = await fixture()
  const unregister = vi.fn(() => {})
  const register = vi.fn<Context['appCastOverlays']['register']>(() => unregister)
  const withdraw = ctx.provide('appCastOverlays', { register })
  await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
  const service: AppCastOverlaySource = register.mock.calls[0]![0]
  const target = { sessionId: session, windowId: '42', documentId: '21' }
  const changed = vi.fn()
  const stop = service.watch(target, changed)
  expect(p.spawn).not.toHaveBeenCalled()
  const pending = ctx.parallel('cua/operation-prepare', input)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual({ id: 2, method: 'watch', watch: 1, owner: session, window: '42', document: '21' })
  expect(await animator.at(1)).toEqual(configure(3))
  expect(await animator.at(2)).toEqual({ id: 4, method: 'point', owner: session, window: '42', pointer, timeoutMs: 2500 })
  animator.answer(2)
  const rect = { x: 40, y: 10, width: 90, height: 100 }
  expect(service.key).toBe('cua-pointer')
  const motion = (sequence: number) => ({
    sequence, startedAt: 1000, reducedMotion: false, fromX: 0, fromY: 1, x: 40, y: 30, toX: 40, toY: 30,
    travelMs: 100, dragMs: 0, clicks: 1, holdMs: 0,
  })
  const announce = (watch: number, sequence: number | null) => {
    const cursor = sequence === null ? null : motion(sequence)
    animator.stdout.write(JSON.stringify({ event: 'cursor', watch, cursor, rect: watch === 1 ? rect : null }) + '\n')
  }
  announce(1, 301)
  expect(changed).toHaveBeenCalledWith({ data: motion(301), rect })
  animator.answer(3)
  animator.answer(4)
  await pending
  expect(animator.received.map(message => message.method)).toEqual(['watch', 'configure', 'point'])
  const failing = new Error('viewer failed')
  const other = service.watch({ ...target, sessionId: child, documentId: '42' }, () => { throw failing })
  expect(await animator.at(3)).toEqual({ id: 6, method: 'watch', watch: 5, owner: child, window: '42' })
  animator.answer(6)
  announce(5, 302)
  expect(warn).toHaveBeenCalledWith(failing)
  other()
  expect(await animator.at(4)).toEqual({ id: 7, method: 'unwatch', watch: 5 })
  animator.answer(7)
  announce(5, 303)
  expect(warn).toHaveBeenCalledTimes(1)
  announce(1, null)
  expect(changed).toHaveBeenLastCalledWith(undefined)
  announce(1, 304)
  animator.exit.resolve({ exitCode: 0, signal: null })
  await vi.waitFor(() => { expect(changed).toHaveBeenLastCalledWith(undefined) })
  const next = ctx.parallel('cua/operation-prepare', input)
  const restarted = await p.animator(1)
  expect(await restarted.at(0)).toMatchObject({ method: 'watch', watch: 1 })
  expect(await restarted.at(1)).toEqual(configure(9))
  expect(await restarted.at(2)).toMatchObject({ id: 10, method: 'point' })
  restarted.answer(8)
  restarted.answer(9)
  restarted.answer(10)
  await next
  stop()
  stop()
  expect(await restarted.at(3)).toEqual({ id: 11, method: 'unwatch', watch: 1 })
  restarted.answer(11)
  expect(restarted.received).toHaveLength(4)
  const leave = service.watch(target, changed)
  expect(await restarted.at(4)).toEqual({ id: 13, method: 'watch', watch: 12, owner: session, window: '42', document: '21' })
  restarted.answer(13)
  restarted.exit.resolve({ exitCode: 0, signal: null })
  await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(5) })
  leave()
  withdraw()
  await vi.waitFor(() => { expect(unregister).toHaveBeenCalledOnce() })
})

test('agent pauses show the unified paused hint while running, collapse overlapping waits, and replay on restart', async () => {
  const { ctx, p, submit, turnEnded } = await fixture()
  const agent = { id: session } as Agent
  const otherAgent = { id: child } as Agent
  const pause = (id: string, target: Agent = agent): void => {
    ctx.emit('agent/paused', { agent: target, id: brandString<AgentPauseId>(id) })
  }
  const resume = (id: string, target: Agent = agent, cancelled?: boolean): void => {
    ctx.emit('agent/resumed', { agent: target, id: brandString<AgentPauseId>(id), ...(cancelled ? { cancelled } : {}) })
  }

  // Pausing without a running animator never spawns one.
  pause('p0')
  resume('p0')
  expect(p.spawn).not.toHaveBeenCalled()

  // Start the animator via a settled operation, then emit overlapping pauses.
  submit('screenshot', notes)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual(configure(1))
  expect(await animator.at(1)).toEqual({ id: 2, method: 'settle', owner: session, window: '42' })
  animator.answer(1)
  animator.answer(2)

  pause('p1')
  expect(await animator.at(2)).toEqual({
    id: 3, method: 'hint', owner: session, text: 'DeepSeek Harness is paused', shortText: 'DSH paused', paused: true,
  })
  animator.answer(3)

  // A second overlapping pause keeps the unified paused state without sending a duplicate hint.
  pause('p2')
  expect(animator.received).toHaveLength(3)

  // Resuming only the first pause leaves the agent paused with no extra hint.
  resume('p1')
  expect(animator.received).toHaveLength(3)

  // Resuming the last pause restores the default automation message.
  resume('p2')
  expect(await animator.at(3)).toEqual({
    id: 4, method: 'hint', owner: session, text: null, shortText: null, paused: false,
  })
  animator.answer(4)

  // Resuming an unknown pause id is a no-op.
  resume('unknown')
  expect(animator.received).toHaveLength(4)

  // Another agent pausing uses the same unified paused message.
  pause('p3', otherAgent)
  expect(await animator.at(4)).toEqual({
    id: 5, method: 'hint', owner: child, text: 'DeepSeek Harness is paused', shortText: 'DSH paused', paused: true,
  })
  animator.answer(5)

  // After an animator exits while paused, the replacement animator replays active hints before the next operation.
  animator.exit.resolve({ exitCode: 0, signal: null })
  await vi.waitFor(() => { expect(animator.stdin.writable).toBe(true) })
  await Promise.resolve()
  submit('screenshot', notes)
  const restarted = await p.animator(1)
  expect(await restarted.at(0)).toEqual(configure(6))
  expect(await restarted.at(1)).toEqual({
    id: 7, method: 'hint', owner: child, text: 'DeepSeek Harness is paused', shortText: 'DSH paused', paused: true,
  })
  expect(await restarted.at(2)).toEqual({ id: 8, method: 'settle', owner: session, window: '42' })
  restarted.answer(6)
  restarted.answer(7)
  restarted.answer(8)

  // Ending a turn clears tracked pauses so a fresh animator does not replay stale hints.
  turnEnded(child)
  expect(await restarted.at(3)).toEqual({ id: 9, method: 'clear', owner: child })
  restarted.answer(9)
  restarted.exit.resolve({ exitCode: 0, signal: null })
  await Promise.resolve()
  await Promise.resolve()
  submit('screenshot', notes)
  const third = await p.animator(2)
  expect(await third.at(0)).toEqual(configure(10))
  expect(await third.at(1)).toEqual({ id: 11, method: 'settle', owner: session, window: '42' })
  third.answer(10)
  third.answer(11)

  // Cancelled resume keeps the paused appearance until turn/end clears it (no cobalt flash during fade-out).
  pause('p4')
  expect(await third.at(2)).toEqual({
    id: 12, method: 'hint', owner: session, text: 'DeepSeek Harness is paused', shortText: 'DSH paused', paused: true,
  })
  third.answer(12)
  resume('p4', agent, true)
  expect(third.received).toHaveLength(3)
  turnEnded(session)
  expect(await third.at(3)).toEqual({ id: 13, method: 'clear', owner: session })
  third.answer(13)

  // If a cancelled pause is followed by another pause or a new operation without turn/end, state stays coherent.
  pause('p5')
  expect(await third.at(4)).toEqual({
    id: 14, method: 'hint', owner: session, text: 'DeepSeek Harness is paused', shortText: 'DSH paused', paused: true,
  })
  third.answer(14)
  resume('p5', agent, true)
  pause('p6')
  expect(third.received).toHaveLength(5)
  resume('p6', agent, true)
  submit('screenshot', notes)
  expect(await third.at(5)).toEqual({
    id: 15, method: 'hint', owner: session, text: null, shortText: null, paused: false,
  })
  expect(await third.at(6)).toEqual({ id: 16, method: 'settle', owner: session, window: '42' })
  third.answer(15)
  third.answer(16)

  // If the animator exits while pendingUnpause is set, the next operation starts cleanly without sending a stale unpause.
  pause('p7')
  expect(await third.at(7)).toEqual({
    id: 17, method: 'hint', owner: session, text: 'DeepSeek Harness is paused', shortText: 'DSH paused', paused: true,
  })
  third.answer(17)
  resume('p7', agent, true)
  third.exit.resolve({ exitCode: 0, signal: null })
  await Promise.resolve()
  await Promise.resolve()
  submit('screenshot', notes)
  const fourth = await p.animator(3)
  expect(await fourth.at(0)).toEqual(configure(18))
  expect(await fourth.at(1)).toEqual({ id: 19, method: 'settle', owner: session, window: '42' })
  fourth.answer(18)
  fourth.answer(19)
})

test('hint copy follows the Harness locale setting and updates live for running and paused agents', async () => {
  expect(resolveHintLocale(undefined)).toBe('en')
  expect(resolveHintLocale('zh-CN')).toBe('zh')
  expect(resolveHintLocale('ko-KR')).toBe('en')

  const { ctx, p, submit } = await fixture()
  const agent = { id: session } as Agent
  let localeValue: Record<string, unknown> | null = { preference: 'zh-CN' }
  const settings = {
    describe: () => (localeValue === null ? [] : [{ ns: 'locale', value: localeValue }]),
  } as never as Context['settings']
  ctx.provide('settings', settings)
  await Promise.resolve()

  // Pause before starting the animator; startup sends both the localized defaultHint and paused hint.
  ctx.emit('agent/paused', { agent, id: brandString<AgentPauseId>('p1') })
  submit('screenshot', notes)
  const animator = await p.animator(0)
  expect(await animator.at(0)).toEqual({
    id: 1, method: 'configure', reducedMotion: false,
    defaultHint: 'DeepSeek Harness 正在操作', defaultShortHint: 'DSH 操作中',
  })
  expect(await animator.at(1)).toEqual({
    id: 2, method: 'hint', owner: session, text: 'DeepSeek Harness 已暂停', shortText: 'DSH 已暂停', paused: true,
  })
  expect(await animator.at(2)).toEqual({ id: 3, method: 'settle', owner: session, window: '42' })
  animator.answer(1)
  animator.answer(2)
  animator.answer(3)

  // Unrelated namespace updates are ignored.
  ctx.emit('settings/document-updated', 'ui-theme' as SettingsNamespace, 1)
  expect(animator.received).toHaveLength(3)

  // Switching locale live updates both defaultHint and active paused owners.
  localeValue = { preference: 'ja' }
  ctx.emit('settings/document-updated', 'locale' as SettingsNamespace, 2)
  expect(await animator.at(3)).toEqual({
    id: 4, method: 'configure', reducedMotion: false,
    defaultHint: 'DeepSeek Harness が操作中です', defaultShortHint: 'DSH 操作中',
  })
  expect(await animator.at(4)).toEqual({
    id: 5, method: 'hint', owner: session, text: 'DeepSeek Harness は一時停止中です', shortText: 'DSH 一時停止中', paused: true,
  })
  animator.answer(4)
  animator.answer(5)

  // Emitting with the same resolved locale is a no-op.
  ctx.emit('settings/document-updated', 'locale' as SettingsNamespace, 3)
  expect(animator.received).toHaveLength(5)

  // Missing preference falls back to the system locale.
  const resolvedSpy = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    locale: 'fr-FR', calendar: 'gregory', numberingSystem: 'latn', timeZone: 'UTC',
  })
  localeValue = null
  ctx.emit('settings/document-updated', 'locale' as SettingsNamespace, 4)
  expect(await animator.at(5)).toEqual({
    id: 6, method: 'configure', reducedMotion: false,
    defaultHint: 'DeepSeek Harness opère', defaultShortHint: 'DSH opère',
  })
  expect(await animator.at(6)).toEqual({
    id: 7, method: 'hint', owner: session, text: 'DeepSeek Harness est en pause', shortText: 'DSH en pause', paused: true,
  })
  animator.answer(6)
  animator.answer(7)
  resolvedSpy.mockRestore()
})
