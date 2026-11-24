/**
 * Best-effort names of the applications and windows that `cua` inspection calls observed.
 * Action rows read the view to name the app or window a call targeted; nothing model-visible depends on it.
 */
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types'
import type { CuaTargetNames } from './target-names-types.ts'

/** Projection key of {@link CuaTargetNames}. */
export const CUA_TARGET_NAMES_KEY = 'cuaTargets'

const OBSERVED_METHODS = ['getApp', 'listWindows', 'getState'] as const
type ObservedMethod = typeof OBSERVED_METHODS[number]

const label = z.string().min(1)
const namesSchema = z.object({
  apps: z.record(z.string(), label),
  windows: z.record(z.string(), z.record(z.string(), label)),
}).strict()

/** A direct `cua` call whose result arrives in a later `tool/result`; `appHandle` comes from its arguments. */
const pendingCall = z.object({ method: z.enum(OBSERVED_METHODS), appHandle: z.string().nullable() }).strict()

const stateSchema = z.object({
  names: namesSchema,
  /** Direct observing calls awaiting their result, by call id; normally empty or one entry. */
  pending: z.record(z.string(), pendingCall),
}).strict()

/** Host state: the published names and the direct observing calls still awaiting a result. */
export type CuaTargetNamesState = z.output<typeof stateSchema>

const observedCall = z.object({ method: z.enum(OBSERVED_METHODS), params: z.record(z.string(), z.unknown()) })
const appResult = z.object({ appHandle: label, name: label })
const windowRecord = z.object({ windowId: label, title: label })
const stateResult = z.object({ windows: z.array(z.unknown()) })

const EMPTY: CuaTargetNamesState = { names: { apps: {}, windows: {} }, pending: {} }

function observedCallOf(value: unknown): { method: ObservedMethod; appHandle: string | null } | undefined {
  const call = observedCall.safeParse(value).data
  if (call === undefined) return undefined
  const appHandle = call.params.appHandle
  return { method: call.method, appHandle: typeof appHandle === 'string' && appHandle !== '' ? appHandle : null }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (_unparsed) {
    // A spilled preview or a non-JSON message carries no names.
    return undefined
  }
}

/** The JSON value of a successful `cua` result, which renders it as one text block. */
function resultValue(content: readonly ContentBlock[]): unknown {
  const first = content[0]
  return first?.type === 'text' ? parseJson(first.text) : undefined
}

function withApp(names: CuaTargetNames, appHandle: string, name: string): CuaTargetNames {
  if (Object.hasOwn(names.apps, appHandle) && names.apps[appHandle] === name) return names
  return { ...names, apps: { ...names.apps, [appHandle]: name } }
}

function withWindows(names: CuaTargetNames, appHandle: string, records: readonly unknown[]): CuaTargetNames {
  const known: Readonly<Record<string, string>> = (Object.hasOwn(names.windows, appHandle) ? names.windows[appHandle] : undefined) ?? {}
  let titles = known
  for (const record of records) {
    const window = windowRecord.safeParse(record).data
    if (window === undefined || (Object.hasOwn(titles, window.windowId) && titles[window.windowId] === window.title)) continue
    titles = { ...titles, [window.windowId]: window.title }
  }
  return titles === known ? names : { ...names, windows: { ...names.windows, [appHandle]: titles } }
}

/**
 * Record the names one successful observing call returned.
 * @param names - Current names.
 * @param method - Observing method.
 * @param appHandle - Application handle from the call's arguments, or null when absent.
 * @param value - Parsed result value; malformed values change nothing.
 * @returns The same names when the result adds or changes none.
 */
function observe(names: CuaTargetNames, method: ObservedMethod, appHandle: string | null, value: unknown): CuaTargetNames {
  switch (method) {
    case 'getApp': {
      const app = appResult.safeParse(value).data
      return app === undefined ? names : withApp(names, app.appHandle, app.name)
    }
    case 'listWindows': {
      return appHandle !== null && Array.isArray(value) ? withWindows(names, appHandle, value) : names
    }
    case 'getState': {
      const state = stateResult.safeParse(value).data
      return appHandle !== null && state !== undefined ? withWindows(names, appHandle, state.windows) : names
    }
  }
}

function withNames(state: CuaTargetNamesState, names: CuaTargetNames): CuaTargetNamesState {
  return names === state.names ? state : { ...state, names }
}

/**
 * Apply one Session event. Direct `cua` calls pair their `tool/call` arguments with the later
 * `tool/result`; nested program calls carry both in one `tool/ptc-dispatch`. Failed calls change nothing.
 * @param state - Current state.
 * @param event - Next Session event in append order.
 * @returns The same state for unrelated events and for results that add or change no name.
 */
export function applyCuaTargetEvent(state: CuaTargetNamesState, event: SessionEvent): CuaTargetNamesState {
  switch (event.type) {
    case 'tool/call': {
      if (event.data.name !== 'cua') return state
      const call = observedCallOf(parseJson(event.data.arguments))
      return call === undefined ? state : { ...state, pending: { ...state.pending, [event.data.callId]: call } }
    }
    case 'tool/result': {
      const callId = event.data.message.toolCallId
      const call = Object.hasOwn(state.pending, callId) ? state.pending[callId] : undefined
      if (call === undefined) return state
      const { [callId]: _settled, ...pending } = state.pending
      const names = event.data.message.isError === true
        ? state.names
        : observe(state.names, call.method, call.appHandle, resultValue(event.data.message.content))
      return withNames({ ...state, pending }, names)
    }
    case 'tool/ptc-dispatch': {
      if (event.data.name !== 'cua' || event.data.isError) return state
      const call = observedCallOf(event.data.arguments)
      if (call === undefined) return state
      return withNames(state, observe(state.names, call.method, call.appHandle, resultValue(event.data.content)))
    }
    default:
      return state
  }
}

/** Session projection publishing {@link CuaTargetNames} to Clients, outside Session summaries. */
export const cuaTargetNamesProjection = {
  key: CUA_TARGET_NAMES_KEY,
  stateSchema,
  stateVersion: 1,
  // Inherited calls stay visible in a fork, so their names stay too.
  init: () => EMPTY,
  apply: applyCuaTargetEvent,
  wire: { viewSchema: namesSchema, view: (state: CuaTargetNamesState) => state.names, summary: false },
} satisfies ProjectionDefinition<typeof CUA_TARGET_NAMES_KEY, CuaTargetNamesState>

/**
 * Register the target-name projection in the calling fiber.
 * @param ctx - Provider context; the registration is released with its fiber.
 * @returns Completion once the projection is registered; rejection fails activation.
 */
export async function registerCuaTargetNames(ctx: Context): Promise<void> {
  await ctx.sessionProjections.register(cuaTargetNamesProjection)
}
