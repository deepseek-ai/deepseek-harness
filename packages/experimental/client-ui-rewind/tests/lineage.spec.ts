/**
 * The rewind lineages read from the Session list: a chain maps every member to its root and latest child, a
 * source rewound twice continues its row through the most recent child while the other heads its own lineage,
 * a child without a listed source roots itself, and a parent cycle has no entry.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { describe, expect, it } from 'vitest'
import { type LineageList, type LineageRow, rewindLineages } from '../src/lineage.ts'

const sid = (id: string): SessionId => brandString<SessionId>(id)
const row = (id: string, updatedAt: number, parent?: string): LineageRow =>
  ({ id: sid(id), updatedAt, ...(parent === undefined ? {} : { origin: 'rewind', parentId: sid(parent) }) })
const list = (...rows: LineageRow[]): LineageList => ({ ids: rows.map(r => r.id), byId: Object.fromEntries(rows.map(r => [r.id, r])) })

describe('rewindLineages', () => {
  it('maps every member of a chain to its root and latest child, and leaves untouched Sessions out', () => {
    const lineages = rewindLineages(list(row('a', 1), row('b', 2, 'a'), row('c', 3, 'b'), row('other', 4)))
    const expected = { root: sid('a'), latest: sid('c'), chain: [sid('a'), sid('b'), sid('c')] }
    expect(lineages.get(sid('a'))).toEqual(expected)
    expect(lineages.get(sid('b'))).toBe(lineages.get(sid('a')))
    expect(lineages.get(sid('c'))).toBe(lineages.get(sid('a')))
    expect(lineages.has(sid('other'))).toBe(false)
  })

  it('continues a twice-rewound source through its most recent child and heads the other child\'s own lineage under the same root', () => {
    const lineages = rewindLineages(list(row('a', 1), row('old', 5, 'a'), row('new', 6, 'a'), row('newer', 7, 'new')))
    expect(lineages.get(sid('a'))).toEqual({ root: sid('a'), latest: sid('newer'), chain: [sid('a'), sid('new'), sid('newer')] })
    expect(lineages.get(sid('new'))).toBe(lineages.get(sid('a')))
    expect(lineages.get(sid('old'))).toEqual({ root: sid('a'), latest: sid('old'), chain: [sid('a'), sid('old')] })
    // Equal update times fall back to the id, so the result does not depend on list order.
    const tied = rewindLineages(list(row('a', 1), row('y', 5, 'a'), row('x', 5, 'a')))
    expect(tied.get(sid('a'))?.latest).toBe(sid('x'))
  })

  it('reads one snapshot once, sharing the result among its readers, and reads a new snapshot afresh', () => {
    const snapshot = list(row('a', 1), row('b', 2, 'a'))
    const first = rewindLineages(snapshot)
    expect(rewindLineages(snapshot)).toBe(first)
    const next = list(row('a', 1), row('b', 2, 'a'), row('c', 3, 'b'))
    const second = rewindLineages(next)
    expect(second).not.toBe(first)
    expect(second.get(sid('a'))?.latest).toBe(sid('c'))
    expect(first.get(sid('a'))?.latest).toBe(sid('b'))
  })

  it('roots a child whose source is not listed, and gives a parent cycle no entry', () => {
    const orphan = rewindLineages(list(row('child', 2, 'gone'), row('grandchild', 3, 'child')))
    expect(orphan.get(sid('child'))).toEqual({ root: sid('child'), latest: sid('grandchild'), chain: [sid('child'), sid('grandchild')] })
    const cycle = rewindLineages(list(row('p', 1, 'q'), row('q', 2, 'p')))
    expect(cycle.size).toBe(0)
  })
})
