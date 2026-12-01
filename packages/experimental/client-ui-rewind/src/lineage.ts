/**
 * Rewind lineages read from the Session list: the chain of Sessions a rewind
 * child took the place of, from the first conversation to the latest child. A
 * pure function of one list snapshot, which holds an archived source as a row,
 * computed once per snapshot and shared by every reader of it; a new snapshot
 * is read afresh, so nothing outlives the list state. The module depends on
 * nothing at runtime, so a client plugin that lists what a rewound source
 * recorded inlines it instead of requesting this plugin's bundle.
 * @module @deepseek-ai/dsh-client-ui-rewind/lineage
 */
import type { SessionId, SessionOrigin } from '@deepseek-ai/dsh-session/types'

/** The Session list row fields a lineage reads; the Session Controller Client's summaries carry them. */
export interface LineageRow {
  readonly id: SessionId
  readonly origin?: SessionOrigin
  readonly parentId?: SessionId
  readonly updatedAt: number
}

/** The Session list snapshot fields a lineage reads: Host list order and the rows by id. */
export interface LineageList {
  readonly ids: readonly SessionId[]
  readonly byId: Readonly<Record<SessionId, LineageRow | undefined>>
}

/** One rewind lineage; every member of `chain` not claimed by a more recent lineage maps to this record. */
export interface RewindLineage {
  /** The first conversation: the source that has no listed source of its own. */
  readonly root: SessionId
  /** The chain's end: the child that currently takes the root's place. */
  readonly latest: SessionId
  /** The lineage from the root to `latest`, in rewind order; a member took the place of every member before it. */
  readonly chain: readonly SessionId[]
}

/** Among several rewind children of one source, the most recently updated continues its lineage; ids break ties. */
function byRecency(left: LineageRow, right: LineageRow): number {
  if (left.updatedAt !== right.updatedAt) return right.updatedAt - left.updatedAt
  return left.id.localeCompare(right.id)
}

/** The lineages of each list snapshot read so far, released with the snapshot. */
const lineagesBySnapshot = new WeakMap<LineageList, ReadonlyMap<SessionId, RewindLineage>>()

/**
 * The rewind lineages the list holds, computed once per snapshot. A `rewind`
 * child continues its `parentId`; a source rewound more than once continues
 * through the most recently updated child, and each other child heads a
 * lineage of its own under the same root. A child whose source is not listed
 * roots its own lineage; children whose parents close a cycle have no root
 * and no entry.
 * @param list - current Session list snapshot; readers of one snapshot share one result.
 * @returns each lineage keyed by every member, the root included; a Session no rewind touched has no entry.
 */
export function rewindLineages(list: LineageList): ReadonlyMap<SessionId, RewindLineage> {
  const known = lineagesBySnapshot.get(list)
  if (known !== undefined) return known
  const lineages = computeLineages(list)
  lineagesBySnapshot.set(list, lineages)
  return lineages
}

/** Build the lineages of one snapshot; see {@link rewindLineages}. */
function computeLineages(list: LineageList): ReadonlyMap<SessionId, RewindLineage> {
  const childrenOf = new Map<SessionId, LineageRow[]>()
  const roots = new Set<SessionId>()
  for (const id of list.ids) {
    const summary = list.byId[id]
    if (summary?.origin !== 'rewind' || summary.parentId === undefined) continue
    const parent = list.byId[summary.parentId]
    if (parent === undefined) {
      roots.add(summary.id)
      continue
    }
    const siblings = childrenOf.get(parent.id) ?? []
    siblings.push(summary)
    childrenOf.set(parent.id, siblings)
    if (parent.origin !== 'rewind' || parent.parentId === undefined) roots.add(parent.id)
  }
  const lineages = new Map<SessionId, RewindLineage>()
  const walk = (root: SessionId, node: SessionId, chain: SessionId[], seen: Set<SessionId>): void => {
    const next = (childrenOf.get(node) ?? []).filter(child => !seen.has(child.id)).sort(byRecency)
    if (next.length === 0) {
      const lineage: RewindLineage = { root, latest: node, chain }
      for (const member of chain) if (!lineages.has(member)) lineages.set(member, lineage)
      return
    }
    // The most recent child continues this chain; its siblings head chains of their own under the same root.
    for (const child of next) walk(root, child.id, [...chain, child.id], new Set([...seen, child.id]))
  }
  for (const root of roots) walk(root, root, [root], new Set([root]))
  return lineages
}
