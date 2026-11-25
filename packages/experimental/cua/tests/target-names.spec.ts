/** Names of the apps and windows that `cua` inspection calls observed, folded from direct and program calls. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createToolResultMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionSeq, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types'
import { expect, it } from 'vitest'
import * as CuaPlugin from '../src/index.ts'
import { applyCuaTargetEvent, cuaTargetNamesProjection, type CuaTargetNamesState } from '../src/target-names.ts'
// Type-only: merges the cuaTargets key into SessionProjectionMap for the snapshot read.
import type {} from '../src/target-names-types.ts'

let seq = 0
function event<K extends SessionEvent['type']>(type: K, data: SessionEvent<K>['data']): SessionEvent {
  return { type, seq: SessionSeq(++seq), time: seq, data } as SessionEvent
}

const id = (value: string) => brandString<ToolCallId>(value)

/** A direct model call and its arguments. */
function called(callId: string, name: string, args: unknown): SessionEvent {
  return event('tool/call', { turn: 1, step: 1, callId: id(callId), name, arguments: typeof args === 'string' ? args : JSON.stringify(args) })
}

/** A direct call's result, rendered as one JSON text block as `cua` renders it. */
function resulted(callId: string, value: unknown, isError = false): SessionEvent {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return event('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId: id(callId), content: [{ type: 'text', text }], isError }) })
}

/** One settled call dispatched by a `cua_run_code` program. */
function dispatched(args: unknown, value: unknown, { name = 'cua', isError = false } = {}): SessionEvent {
  return event('tool/ptc-dispatch', {
    rootCallId: id('program'), parentCallId: id('program'), subCallId: id(`program:ptc:${seq}`), name, arguments: args,
    isError, content: [{ type: 'text', text: JSON.stringify(value) }],
  })
}

const fold = (events: readonly SessionEvent[], from = cuaTargetNamesProjection.init()) => events.reduce(applyCuaTargetEvent, from)
const names = (events: readonly SessionEvent[]) => cuaTargetNamesProjection.wire.view(fold(events))

const getApp = { method: 'getApp', params: { selector: 'com.apple.Safari' } }
const safari = { appHandle: 'h:app:1', name: 'Safari', bundleId: 'com.apple.Safari', running: true }
const listWindows = { method: 'listWindows', params: { appHandle: 'h:app:1' } }
const windows = [
  { windowId: '7', appName: 'Safari', title: 'Start page', bounds: { x: 0, y: 0, width: 1, height: 1 }, isOnScreen: true, onCurrentSpace: true },
  { windowId: '8', appName: 'Safari', title: 'Downloads', bounds: { x: 0, y: 0, width: 1, height: 1 }, isOnScreen: false, onCurrentSpace: null },
]

it('names apps from getApp and windows from listWindows and getState, for direct calls', () => {
  expect(names([
    called('c1', 'cua', getApp), resulted('c1', safari),
    called('c2', 'cua', listWindows), resulted('c2', windows),
    called('c3', 'cua', { method: 'getState', params: { appHandle: 'h:app:2', windowId: '4' } }),
    resulted('c3', { appHandle: 'h:app:2', windowId: '4', snapshotId: 's', tree: '', truncated: false, windows: [{ windowId: '4', title: 'Notes' }] }),
  ])).toEqual({
    apps: { 'h:app:1': 'Safari' },
    windows: { 'h:app:1': { 7: 'Start page', 8: 'Downloads' }, 'h:app:2': { 4: 'Notes' } },
  })
})

it('names targets from calls a cua_run_code program dispatched', () => {
  expect(names([
    dispatched(getApp, safari),
    dispatched(listWindows, windows.slice(0, 1)),
    dispatched({ method: 'getState', params: { appHandle: 'h:app:1' } }, { windows: [{ windowId: '9', title: 'Private' }] }),
  ])).toEqual({ apps: { 'h:app:1': 'Safari' }, windows: { 'h:app:1': { 7: 'Start page', 9: 'Private' } } })
})

it('keeps the latest title of every window it has seen, including windows a later list omits', () => {
  expect(names([
    dispatched(listWindows, windows),
    dispatched(listWindows, [{ ...windows[0], title: 'Renamed' }]),
  ]).windows).toEqual({ 'h:app:1': { 7: 'Renamed', 8: 'Downloads' } })
})

it('pairs each direct listWindows result with its own call when results arrive out of order', () => {
  expect(names([
    called('first', 'cua', listWindows),
    called('second', 'cua', { method: 'listWindows', params: { appHandle: 'h:app:2' } }),
    resulted('second', [{ windowId: '1', title: 'Second' }]),
    resulted('first', [{ windowId: '1', title: 'First' }]),
  ]).windows).toEqual({ 'h:app:1': { 1: 'First' }, 'h:app:2': { 1: 'Second' } })
})

it('drops a direct call once its result arrives, whether it succeeded or failed', () => {
  const state = fold([called('c1', 'cua', listWindows), called('c2', 'cua', getApp), resulted('c1', 'Window list failed', true)])
  expect(state.pending).toEqual({ c2: { method: 'getApp', appHandle: null } })
  expect(state.names).toEqual({ apps: {}, windows: {} })
  expect(fold([resulted('c2', safari)], state).pending).toEqual({})
})

it('ignores failures, other tools and methods, and results it cannot read', () => {
  const unrelated = [
    called('a', 'bash', { method: 'getApp' }), resulted('a', safari),
    called('b', 'cua', { method: 'click', params: { appHandle: 'h:app:1' } }), resulted('b', { dispatched: true }),
    called('c', 'cua', '{"method":"getApp"'), resulted('c', safari),
    resulted('unknown', safari),
    dispatched(getApp, safari, { isError: true }),
    dispatched(getApp, safari, { name: 'bash' }),
    dispatched({ method: 'listWindows', params: {} }, windows),
    dispatched({ method: 'click', params: { appHandle: 'h:app:1' } }, { dispatched: true }),
    dispatched({ method: 'getState', params: { appHandle: 'h:app:1' } }, 'Tree saved to a file'),
    dispatched(getApp, { appHandle: 'h:app:1', name: '' }),
    dispatched(listWindows, { windows }),
    dispatched(listWindows, [{ windowId: '7' }, { windowId: 7, title: 'Numeric' }, null]),
  ]
  expect(names(unrelated)).toEqual({ apps: {}, windows: {} })
  const spilled = fold([called('d', 'cua', getApp), event('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: id('d'), content: [{ type: 'text', text: '{"appHandle":' }], isError: false }),
  })])
  expect(spilled.names).toEqual({ apps: {}, windows: {} })
  const imageOnly = fold([called('e', 'cua', getApp), event('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: id('e'), content: [], isError: false }),
  })])
  expect(imageOnly.names).toEqual({ apps: {}, windows: {} })
})

it('returns the same state for events that add or change no name', () => {
  const state = fold([dispatched(getApp, safari), dispatched(listWindows, windows)])
  for (const repeat of [
    dispatched(getApp, safari), dispatched(listWindows, windows), dispatched(listWindows, []),
    event('turn/start', { turn: 2 }), resulted('unknown', safari),
  ]) {
    expect(applyCuaTargetEvent(state, repeat)).toBe(state)
  }
  const pending = fold([called('c1', 'cua', getApp)], state)
  expect(fold([resulted('c1', safari)], pending).names).toBe(state.names)
})

it('ignores keys inherited from Object when matching names and calls', () => {
  expect(names([dispatched({ method: 'getApp', params: {} }, { appHandle: 'constructor', name: 'Odd' })]).apps).toEqual({ constructor: 'Odd' })
  expect(names([dispatched({ method: 'listWindows', params: { appHandle: 'toString' } }, [{ windowId: 'valueOf', title: 'Odd' }])]).windows)
    .toEqual({ toString: { valueOf: 'Odd' } })
  const state = cuaTargetNamesProjection.init()
  expect(applyCuaTargetEvent(state, resulted('constructor', safari))).toBe(state)
})

it('restores a checkpoint, including a call awaiting its result, to the same names as full replay', () => {
  seq = 0
  const events = [
    dispatched(getApp, safari), called('c1', 'cua', listWindows),
    resulted('c1', windows), dispatched(listWindows, [{ ...windows[1], title: 'Renamed' }]),
  ]
  const full = fold(events)
  for (let cut = 0; cut <= events.length; cut++) {
    const stored: unknown = JSON.parse(JSON.stringify(fold(events.slice(0, cut))))
    const checkpoint: CuaTargetNamesState = cuaTargetNamesProjection.stateSchema.parse(stored)
    expect(fold(events.slice(cut), checkpoint)).toEqual(full)
  }
  expect(() => cuaTargetNamesProjection.stateSchema.parse({ ...full, extra: true })).toThrow()
})

it('serves the names outside Session summaries while the plugin is loaded, installs no native service, and drops the key when it unloads', async () => {
  expect(cuaTargetNamesProjection.wire.summary).toBe(false)
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  const session = ctx.sessions.create(brandString<SessionId>('targets'))
  expect('cuaTargets' in ctx.sessionProjections.snapshot(session).values).toBe(false)
  const fiber = await ctx.plugin(CuaPlugin)
  expect(ctx.get('cuaAccess')).toBeUndefined()
  expect(ctx.get('computerUse')).toBeUndefined()
  session.append('tool/ptc-dispatch', {
    rootCallId: id('program'), parentCallId: id('program'), subCallId: id('program:ptc:0'), name: 'cua', arguments: getApp,
    isError: false, content: [{ type: 'text', text: JSON.stringify(safari) }],
  })
  expect(ctx.sessionProjections.snapshot(session).values.cuaTargets).toEqual({ apps: { 'h:app:1': 'Safari' }, windows: {} })
  expect(ctx.sessionProjections.summaryKeys()).not.toContain('cuaTargets')
  await fiber.dispose()
  expect('cuaTargets' in ctx.sessionProjections.snapshot(session).values).toBe(false)
  await ctx.fiber.dispose()
})
