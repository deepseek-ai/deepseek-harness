/**
 * Capability-independent tool history for request projection: the tool
 * declarations in force for a Session and the developer-message updates that
 * record historical additions. `Session.toolHistory()` evaluates
 * {@link toolHistoryStateDefinition} over the Session's data and asks
 * {@link snapshotToolHistory} for the snapshot.
 *
 * States are plain data. `transitions` holds the original projection's two
 * method bodies and runs them against a fresh copy of a state; freezing the
 * snapshot belongs to the reader.
 *
 * @module @deepseek-ai/dsh-session-store/tool-history
 */

import type { ToolHistory, ToolSchema } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionStateDefinition } from '@deepseek-ai/dsh-session-data'

/** Newest-first immutable chain of the tool lists declared by committed headers; one node per `request/header` event. */
interface HeaderLink {
  readonly seq: SessionSeq
  readonly tools: readonly ToolSchema[]
  readonly prev: HeaderLink | undefined
}

/**
 * One state of the tool-history fold: plain data with no methods. A state
 * returned to a reader is never modified again; transitions write only to a
 * fresh copy.
 */
export interface ToolHistoryState {
  /** Historical declarations indexed by the header sequence referenced by additions. */
  headers: HeaderLink | undefined
  /** Definitions retained in the current declaration series, including removed tools. */
  declared: Map<string, ToolSchema>
  /** Active definitions from the latest request header. */
  active: readonly ToolSchema[]
  /** Active names reconstructed from the baseline and recorded updates. */
  available: Set<string>
  /** Header that starts the current declaration series; absent before the first header. */
  baselineSeq: SessionSeq | undefined
  /** Request snapshot of the current baseline and resolved updates, not yet frozen. */
  history: ToolHistory
  /** Fallback view already handed to readers for the current active declarations; a new header clears it. */
  fallbackView: ToolHistory | undefined
}

/** Signatures of the two operations below; `ThisType` gives their bodies the state as `this`. */
type Transition = {
  apply(event: SessionEvent<'request/header' | 'developer/message'>): void
  snapshot(): ToolHistory
} & ThisType<ToolHistoryState>

/** Folds committed headers and developer messages independently of model capability. */
const transitions = {
  /**
   * Consume the next committed event in log order.
   * @param event - a session event, including inherited events during restoration.
   */
  apply(event: SessionEvent<'request/header' | 'developer/message'>): void {
    if (event.type === 'request/header') {
      const tools = event.data.header.tools ?? []
      this.headers = { seq: event.seq, tools, prev: this.headers }
      // A retained name cannot acquire a different definition without losing
      // prefix reuse; an unchanged restored name is re-offered by its recorded addition.
      const redeclared = tools.some((tool) => {
        const before = this.declared.get(tool.name)
        return before !== undefined && JSON.stringify(before) !== JSON.stringify(tool)
      })
      if (this.baselineSeq === undefined || event.data.reason === 'series' || event.data.startsSeries || redeclared) {
        this.baselineSeq = event.seq
        this.declared = new Map(tools.map(tool => [tool.name, tool]))
        this.history = { tools, updates: [] }
        this.available = new Set(tools.map(tool => tool.name))
      }
      this.active = tools
      this.fallbackView = undefined
    } else {
      const { message, headerSeq } = event.data
      const definitions = headerSeq === undefined ? [] : headerAt(this.headers, headerSeq)
      const additions = message.content.flatMap((block) => {
        if (block.type !== 'tool-addition') return []
        const tool = definitions?.find(tool => tool.name === block.toolName)
        if (tool === undefined) throw new Error(`tool history: missing definition for ${block.toolName}`)
        return [tool]
      })
      this.declared = new Map(this.declared)
      for (const tool of additions) this.declared.set(tool.name, tool)
      this.available = new Set(this.available)
      for (const block of message.content) {
        if (block.type === 'tool-addition') this.available.add(block.toolName)
        else if (block.type === 'tool-removal') this.available.delete(block.toolName)
      }
      this.history = {
        tools: this.history.tools,
        updates: [...this.history.updates, { messageId: message.id, additions }],
      }
    }
  },

  /**
   * Read an immutable snapshot; subsequent events do not mutate it.
   * @returns initial declarations and historically resolved additions for the current series.
   */
  snapshot(): ToolHistory {
    // Sessions written before tool-update emission have headers without matching updates.
    if (this.active.length !== this.available.size || this.active.some(tool => !this.available.has(tool.name))) {
      return this.fallbackView ??= { tools: this.active, updates: [] }
    }
    return this.history
  },
} satisfies Transition

/**
 * Read a committed header's tool list by sequence number.
 * @param head - newest node of the header chain.
 * @param seq - sequence number the developer message referenced.
 * @returns that header's declared tools, or undefined when no committed header has that sequence number.
 */
function headerAt(head: HeaderLink | undefined, seq: SessionSeq): readonly ToolSchema[] | undefined {
  // Links are ordered newest first, so the walk ends at the first header older than the reference.
  for (let node = head; node !== undefined && node.seq >= seq; node = node.prev) {
    if (node.seq === seq) return node.tools
  }
  return undefined
}

/**
 * Create the state before any event.
 * @returns an empty fold with no header and an empty history.
 */
function createToolHistoryState(): ToolHistoryState {
  return {
    headers: undefined,
    declared: new Map(),
    active: [],
    available: new Set(),
    baselineSeq: undefined,
    history: { tools: [], updates: [] },
    fallbackView: undefined,
  }
}

/**
 * Copy a state so that one transition can update the copy in place.
 * @param state - the published state being advanced.
 * @returns a plain state sharing every field the transition does not replace.
 */
function fork(state: ToolHistoryState): ToolHistoryState {
  const { active, available } = state
  const inFallback = active.length !== available.size || active.some(tool => !available.has(tool.name))
  return {
    headers: state.headers,
    declared: state.declared,
    active,
    available,
    baselineSeq: state.baselineSeq,
    history: state.history,
    fallbackView: inFallback ? state.fallbackView : undefined,
  }
}

/**
 * Advance the fold by one committed event.
 * @param state - state covering all prior events.
 * @param event - the next committed event.
 * @returns the next state, or `state` itself for an event type the fold does not read.
 * @throws Error when a developer message adds a tool that the committed header it references did not declare.
 */
export function advanceToolHistory(state: ToolHistoryState, event: SessionEvent): ToolHistoryState {
  if (event.type !== 'request/header' && event.type !== 'developer/message') return state
  const next = fork(state)
  transitions.apply.call(next, event)
  return next
}

/**
 * Read the tool history a state implies; freezing the result is the caller's job.
 * @param state - a state returned by {@link advanceToolHistory} or by the definition's `init`.
 * @returns the series history while its baseline and updates account for every active
 * declaration, otherwise the complete active declarations with no updates.
 */
export function snapshotToolHistory(state: ToolHistoryState): ToolHistory {
  return transitions.snapshot.call(state)
}

/**
 * State definition that `Session.toolHistory()` reads: the active tool
 * declarations of the current series with the additions recorded by developer
 * messages, or the complete active declarations alone while the latest header
 * lacks its update record. Before the first header the history is empty.
 */
export const toolHistoryStateDefinition = {
  key: 'toolHistory',
  init: createToolHistoryState,
  apply: advanceToolHistory,
} satisfies SessionStateDefinition<'toolHistory', ToolHistoryState>
