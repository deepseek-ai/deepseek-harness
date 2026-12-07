/**
 * Capability-independent tool history for request projection: the tool
 * declarations in force for a Session and the developer-message updates that
 * record historical additions. `Session.toolHistory()` reads the `toolHistory`
 * state the Store registers on `sessionData` ({@link toolHistoryStateDefinition})
 * and asks {@link snapshotToolHistory} for the snapshot.
 *
 * States are plain data that survives `JSON.stringify` and `JSON.parse`
 * unchanged. Each distinct tool definition is kept once in `pool`; every other
 * field refers to a definition by its index in that array. `advanceToolHistory`
 * forks a plain copy of a state and `transitions.apply` updates that copy in
 * place; freezing the snapshot belongs to the reader.
 *
 * @module @deepseek-ai/dsh-session-store/tool-history
 */

import type { MessageId, ToolHistory, ToolSchema } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionStateDefinition } from '@deepseek-ai/dsh-session-data'

/** Newest-first immutable chain of committed headers, each recording its tool list as pool indexes; one node per `request/header` event. */
interface HeaderLink {
  readonly seq: SessionSeq
  readonly tools: readonly number[]
  readonly prev: HeaderLink | undefined
}

/** One developer-message update recorded by pool indexes: its durable message id and the definitions it adds. */
interface StoredUpdate {
  readonly messageId: MessageId
  readonly additions: readonly number[]
}

/** Baseline tool indexes of the current declaration series and the updates recorded since it started, in log order. */
interface SeriesHistory {
  readonly tools: readonly number[]
  readonly updates: readonly StoredUpdate[]
}

/**
 * One state of the tool-history fold: plain data with no methods and no
 * Map/Set, so `JSON.parse(JSON.stringify(state))` is the same state a fold
 * would produce. A state returned to a reader is never modified again;
 * transitions write only to a fresh copy.
 */
export interface ToolHistoryState {
  /** Every distinct tool definition seen so far, stored once, as received; the same JSON text always maps to the same index. */
  pool: readonly ToolSchema[]
  /** Committed headers, newest first; additions may reference any earlier header by sequence number. */
  headers: HeaderLink | undefined
  /** Definitions retained in the current declaration series, including removed tools,
   * recorded as tool name to the pool index of its latest declaration. */
  declared: Record<string, number>
  /** Pool indexes of the active definitions from the latest request header. */
  active: readonly number[]
  /** Active names reconstructed from the baseline and recorded updates. */
  available: string[]
  /** Header that starts the current declaration series; absent before the first header. */
  baselineSeq: SessionSeq | undefined
  /** Baseline and resolved updates of the current series, recorded by pool indexes. */
  history: SeriesHistory
}

/**
 * Read a committed header by sequence number.
 * @param head - newest node of the header chain.
 * @param seq - sequence number the developer message referenced.
 * @returns the header's node, or undefined when no committed header has that sequence number.
 */
function headerAt(head: HeaderLink | undefined, seq: SessionSeq): HeaderLink | undefined {
  // Links are ordered newest first, so the walk ends at the first header older than the reference.
  for (let node = head; node !== undefined && node.seq >= seq; node = node.prev) {
    if (node.seq === seq) return node
  }
  return undefined
}

/** Content index of one pool array: the JSON text of every definition and the reverse lookup used while interning. */
interface PoolIndex {
  readonly texts: readonly string[]
  readonly ids: ReadonlyMap<string, number>
}

/** Content indexes of pool arrays, built on first use. A cache only: losing it costs time, never behavior. */
const poolIndexes = new WeakMap<readonly ToolSchema[], PoolIndex>()

/**
 * Get the content index of a pool, deriving it from the definitions when absent.
 * @param pool - a state's pool.
 * @returns the JSON text of each pooled definition and the text-to-index lookup.
 */
function indexOfPool(pool: readonly ToolSchema[]): PoolIndex {
  let index = poolIndexes.get(pool)
  if (index === undefined) {
    const texts = pool.map(tool => JSON.stringify(tool))
    index = { texts, ids: new Map(texts.map((text, id) => [text, id])) }
    poolIndexes.set(pool, index)
  }
  return index
}

/** Result of pooling one header's declared tools. */
interface InternedTools {
  readonly pool: readonly ToolSchema[]
  readonly ids: readonly number[]
  readonly texts: readonly string[]
}

/**
 * Store definitions that are not in the pool yet and return the pool indexes of the whole list.
 * @param pool - the pool before this header.
 * @param tools - definitions declared by the header, in declaration order.
 * @returns the pool, extended if a definition is new; one index and one JSON text per declared tool.
 */
function internTools(pool: readonly ToolSchema[], tools: readonly ToolSchema[]): InternedTools {
  let index = indexOfPool(pool)
  let extended: ToolSchema[] | undefined
  const texts: string[] = []
  const ids = tools.map((tool) => {
    const text = JSON.stringify(tool)
    texts.push(text)
    let id = index.ids.get(text)
    if (id === undefined) {
      id = (extended ?? pool).length
      extended ??= [...pool]
      extended.push(tool)
      index = { texts: [...index.texts, text], ids: new Map(index.ids).set(text, id) }
      poolIndexes.set(extended, index)
    }
    return id
  })
  return { pool: extended ?? pool, ids, texts }
}

/**
 * Create an empty name-to-index record without a prototype, so any tool name is a plain key.
 * @returns the record.
 */
function emptyDeclarations(): Record<string, number> {
  return Object.create(null) as Record<string, number>
}

/**
 * Copy a declarations record before a transition adds to it.
 * @param declared - the record published by the previous state.
 * @returns a new record with the same entries.
 */
function copyDeclarations(declared: Record<string, number>): Record<string, number> {
  return Object.assign(emptyDeclarations(), declared)
}

/**
 * Record which pool definition each declared tool name currently means.
 * @param tools - declared definitions in order; a repeated name keeps its last declaration.
 * @param ids - pool indexes of `tools`, one per entry.
 * @returns a name-to-index record without a prototype.
 */
function declarationsOf(tools: readonly ToolSchema[], ids: readonly number[]): Record<string, number> {
  const declared = emptyDeclarations()
  tools.forEach((tool, position) => { declared[tool.name] = ids[position] as number })
  return declared
}

/**
 * Read one pooled definition by index.
 * @param pool - a state's pool.
 * @param id - an index produced by interning.
 * @returns the definition stored at that index.
 */
function definitionAt(pool: readonly ToolSchema[], id: number): ToolSchema {
  const tool = pool[id]
  /* v8 ignore next -- indexes come from interning the same pool. */
  if (tool === undefined) throw new Error(`tool history state: no definition at pool index ${id}`)
  return tool
}

/**
 * Turn pool indexes into the definitions a reader receives.
 * @param pool - the state's pool.
 * @param ids - indexes into that pool.
 * @returns the definitions in the same order.
 */
function lookupTools(pool: readonly ToolSchema[], ids: readonly number[]): readonly ToolSchema[] {
  return ids.map(id => definitionAt(pool, id))
}

/** Materialized series histories, keyed by the state's `history` object; a cache only, never part of a state. */
const historyViews = new WeakMap<SeriesHistory, ToolHistory>()
/** Materialized fallback views, keyed by the active index list; a cache only, never part of a state. */
const fallbackViews = new WeakMap<readonly number[], ToolHistory>()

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
      const interned = internTools(this.pool, tools)
      this.pool = interned.pool
      this.headers = { seq: event.seq, tools: interned.ids, prev: this.headers }
      // A retained name cannot acquire a different definition without losing
      // prefix reuse; an unchanged restored name is re-offered by its recorded addition.
      const pooled = indexOfPool(this.pool).texts
      const redeclared = tools.some((tool, position) => {
        // A state read back from JSON has an ordinary prototype, so only own names record declarations.
        const before = Object.hasOwn(this.declared, tool.name) ? this.declared[tool.name] : undefined
        return before !== undefined && pooled[before] !== interned.texts[position]
      })
      if (this.baselineSeq === undefined || event.data.reason === 'series' || event.data.startsSeries || redeclared) {
        this.baselineSeq = event.seq
        this.declared = declarationsOf(tools, interned.ids)
        this.history = { tools: interned.ids, updates: [] }
        this.available = [...new Set(tools.map(tool => tool.name))]
      }
      this.active = interned.ids
    } else {
      const { message, headerSeq } = event.data
      const declaredBy = headerSeq === undefined ? undefined : headerAt(this.headers, headerSeq)
      const additions = message.content.flatMap((block) => {
        if (block.type !== 'tool-addition') return []
        const id = declaredBy?.tools.find(id => definitionAt(this.pool, id).name === block.toolName)
        if (id === undefined) throw new Error(`tool history: missing definition for ${block.toolName}`)
        return [id]
      })
      // The fields published by earlier states stay untouched: this message writes to copies.
      if (additions.length > 0) {
        this.declared = copyDeclarations(this.declared)
        for (const id of additions) this.declared[definitionAt(this.pool, id).name] = id
      }
      this.available = [...this.available]
      for (const block of message.content) {
        if (block.type === 'tool-addition' && !this.available.includes(block.toolName)) this.available.push(block.toolName)
        else if (block.type === 'tool-removal') this.available = this.available.filter(name => name !== block.toolName)
      }
      this.history = {
        tools: this.history.tools,
        updates: [...this.history.updates, { messageId: message.id, additions }],
      }
    }
  },

  /**
   * Read a snapshot; later transitions do not mutate the returned object.
   * @returns initial declarations and historically resolved additions for the current series.
   */
  snapshot(): ToolHistory {
    const activeNames = this.active.map(id => definitionAt(this.pool, id).name)
    // Sessions written before tool-update emission have headers without matching updates.
    if (activeNames.length !== this.available.length || activeNames.some(name => !this.available.includes(name))) {
      let view = fallbackViews.get(this.active)
      if (view === undefined) {
        view = { tools: lookupTools(this.pool, this.active), updates: [] }
        fallbackViews.set(this.active, view)
      }
      return view
    }
    let view = historyViews.get(this.history)
    if (view === undefined) {
      view = {
        tools: lookupTools(this.pool, this.history.tools),
        updates: this.history.updates.map(update => ({ messageId: update.messageId, additions: lookupTools(this.pool, update.additions) })),
      }
      historyViews.set(this.history, view)
    }
    return view
  },
} satisfies Transition

/**
 * Create the state before any event.
 * @returns an empty fold with no header, an empty pool and an empty history.
 */
function createToolHistoryState(): ToolHistoryState {
  return {
    pool: [],
    headers: undefined,
    declared: emptyDeclarations(),
    active: [],
    available: [],
    baselineSeq: undefined,
    history: { tools: [], updates: [] },
  }
}

/**
 * Copy a state so that one transition can update the copy in place.
 * @param state - the published state being advanced.
 * @returns a plain state sharing every field the transition does not replace.
 */
function fork(state: ToolHistoryState): ToolHistoryState {
  return {
    pool: state.pool,
    headers: state.headers,
    declared: state.declared,
    active: state.active,
    available: state.available,
    baselineSeq: state.baselineSeq,
    history: state.history,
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
 * @param state - a state returned by {@link advanceToolHistory} or by the definition's `init`, also after a JSON round trip.
 * @returns the series history while its baseline and updates account for every active declaration,
 * otherwise the complete active declarations with no updates. Definitions are the pool's objects.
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
