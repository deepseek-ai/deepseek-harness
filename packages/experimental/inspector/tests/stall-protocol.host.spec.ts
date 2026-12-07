/** Retained stall metadata through the shared service, source connection, query execution, and watch frames. */

import { describe, expect, it, vi } from 'vitest'
import { InspectorSourceConnection, type InspectorStatePublisher } from '../src/shared/bridge/publisher.ts'
import type { InspectorQuery, InspectorQueryRequester, InspectorQueryResultFor } from '../src/shared/bridge/messages/query/commands.ts'
import {
  isStallProfilesAckEnvelope,
  isStallProfilesSnapshotEnvelope,
  isStallProfilesWatchEnvelope,
  parseStallProfileSummaries,
  parseStallProfilesAckFrame,
  parseStallProfilesSnapshotFrame,
  parseStallProfilesWatchFrame,
  stallFrameByteLength,
} from '../src/shared/bridge/messages/query/stalls.ts'
import { INSPECTOR_PROTOCOL_VERSION } from '../src/shared/bridge/version.ts'
import { inspectorId } from '../src/shared/identity.ts'
import { createInspectorService } from '../src/shared/service.ts'
import type { StallProfileSummary } from '../src/shared/stalls.ts'
import { CORDIS_RUNTIME_TREE_SCHEMA_VERSION, type CordisRuntimeTree } from '../src/shared/cordis/model.ts'
import { executeInspectorQuery } from '../src/worker/inspection/cordis-query.ts'

const summary: StallProfileSummary = { id: inspectorId<'StallProfileId'>('3', 'id'), capturedAt: 10, durationMs: 230.5 }
const emptyTree: CordisRuntimeTree = { schemaVersion: CORDIS_RUNTIME_TREE_SCHEMA_VERSION, host: null, clients: [] }
const identity = { v: INSPECTOR_PROTOCOL_VERSION, sourceId: 'source-1', generation: 'generation-1' }

/** Source connection whose carrier halves are test doubles. */
class TestConnection extends InspectorSourceConnection {
  readonly published: unknown[] = []
  readonly requested: InspectorQuery[] = []
  readonly stallListeners: Array<(profiles: readonly StallProfileSummary[]) => void> = []
  protected readonly publisher: InspectorStatePublisher = {
    publish: (topic, payload) => { this.published.push([topic, payload]) },
    setState: (topic, payload) => { this.published.push([topic, payload]) },
  }

  protected readonly queries: InspectorQueryRequester & { subscribeStalls: InspectorSourceConnection['subscribeStalls'] } = {
    request: <Query extends InspectorQuery>(query: Query): Promise<InspectorQueryResultFor<Query>> => {
      this.requested.push(query)
      const result = query.op === 'stall-profiles/list'
        ? { op: query.op, profiles: [summary] }
        : { op: query.op, tree: emptyTree }
      return Promise.resolve(result as InspectorQueryResultFor<Query>)
    },
    subscribeStalls: (listener) => {
      this.stallListeners.push(listener)
      listener([summary])
      return () => undefined
    },
  }
}

describe('Inspector stall metadata service', () => {
  it('lists retained metadata through one query and observes snapshots through the source connection', async () => {
    const connection = new TestConnection()
    const service = createInspectorService(connection)
    expect(await service.stalls.list()).toEqual([summary])
    expect(connection.requested).toEqual([{ op: 'stall-profiles/list' }])
    const received = vi.fn()
    service.stalls.subscribe(received)
    expect(received).toHaveBeenCalledWith([summary])
    expect(connection.stallListeners).toHaveLength(1)
  })
})

describe('stall metadata queries', () => {
  const reader = { getTree: () => Promise.resolve(emptyTree) }

  it('returns detached metadata without CPU samples', async () => {
    const retained = [{ ...summary, title: 'stall', profile: Buffer.from('{}') }]
    expect(await executeInspectorQuery(reader, { op: 'stall-profiles/list' }, () => retained))
      .toEqual({ op: 'stall-profiles/list', profiles: [summary] })
    expect(await executeInspectorQuery(reader, { op: 'stall-profiles/list' }, () => [])).toEqual({ op: 'stall-profiles/list', profiles: [] })
    expect(await executeInspectorQuery(reader, { op: 'cordis-tree/get' }, () => [])).toMatchObject({ op: 'cordis-tree/get' })
  })

  it('rejects an operation outside the closed query set', async () => {
    const unknownQuery = JSON.parse('{"op":"unknown"}') as InspectorQuery
    await expect(executeInspectorQuery(reader, unknownQuery, () => [])).rejects.toThrow('Unsupported Inspector query')
  })
})

describe('stall metadata watch frames', () => {
  it('decodes exact watch, snapshot, and receipt frames', () => {
    const watch = { ...identity, t: 'stall-profiles/watch', enabled: true }
    const snapshot = { ...identity, t: 'stall-profiles/snapshot', sequence: 2, profiles: [summary] }
    const ack = { ...identity, t: 'stall-profiles/ack', sequence: 2 }
    expect(isStallProfilesWatchEnvelope(watch)).toBe(true)
    expect(isStallProfilesSnapshotEnvelope(snapshot)).toBe(true)
    expect(isStallProfilesAckEnvelope(ack)).toBe(true)
    expect(isStallProfilesWatchEnvelope(null)).toBe(false)
    expect(parseStallProfilesWatchFrame(watch)).toEqual(watch)
    expect(parseStallProfilesSnapshotFrame(snapshot)).toEqual(snapshot)
    expect(parseStallProfilesAckFrame(ack)).toEqual(ack)
    expect(stallFrameByteLength(parseStallProfilesAckFrame(ack))).toBe(new TextEncoder().encode(JSON.stringify(ack)).byteLength)
  })

  it.each([
    ['a foreign version', { ...identity, v: 1, t: 'stall-profiles/watch', enabled: true }],
    ['a non-boolean watch switch', { ...identity, t: 'stall-profiles/watch', enabled: 'yes' }],
    ['an unknown field', { ...identity, t: 'stall-profiles/watch', enabled: true, extra: 1 }],
  ])('rejects a watch frame with %s', (_label, value) => {
    expect(() => parseStallProfilesWatchFrame(value)).toThrow('inspector protocol')
  })

  it.each([
    ['a wrong type', { ...identity, t: 'stall-profiles/ack', sequence: 1, profiles: [] }],
    ['a zero sequence', { ...identity, t: 'stall-profiles/snapshot', sequence: 0, profiles: [] }],
    ['a fractional sequence', { ...identity, t: 'stall-profiles/snapshot', sequence: 1.5, profiles: [] }],
    ['non-array profiles', { ...identity, t: 'stall-profiles/snapshot', sequence: 1, profiles: {} }],
  ])('rejects a snapshot with %s', (_label, value) => {
    expect(() => parseStallProfilesSnapshotFrame(value)).toThrow('inspector protocol')
  })

  it('rejects a receipt of another frame type', () => {
    expect(() => parseStallProfilesAckFrame({ ...identity, t: 'stall-profiles/watch', sequence: 1 })).toThrow('receipt envelope')
  })

  it.each([
    ['a non-canonical id', [{ ...summary, id: '03' }], 'canonical positive decimal'],
    ['a numeric id', [{ ...summary, id: 3 }], 'canonical positive decimal'],
    ['a negative duration', [{ ...summary, durationMs: -1 }], 'durationMs'],
    ['an infinite capture time', [{ ...summary, capturedAt: Number.POSITIVE_INFINITY }], 'capturedAt'],
    ['a CPU profile payload', [{ ...summary, profile: {} }], 'inspector protocol'],
  ])('rejects metadata with %s', (_label, value, message) => {
    expect(() => parseStallProfileSummaries(value)).toThrow(message)
  })
})
