/** Dedicated, generation-bound watch frames for retained stall metadata. */

import type { StallProfileSummary } from '../../../stalls.ts'
import { isPlainObject } from '../../../json.ts'
import { exactObject, wireId } from '../../../validation.ts'
import type { InspectorSourceGeneration, InspectorSourceId } from '../../ids.ts'
import { INSPECTOR_PROTOCOL_VERSION } from '../../version.ts'

interface StallFrameIdentity {
  readonly v: typeof INSPECTOR_PROTOCOL_VERSION
  readonly sourceId: InspectorSourceId
  readonly generation: InspectorSourceGeneration
}

/** Source opt-in; peers that never watch receive no unsolicited frames. */
export interface StallProfilesWatchFrame extends StallFrameIdentity {
  readonly t: 'stall-profiles/watch'
  readonly enabled: boolean
}

/** Complete retained metadata snapshot, oldest first, with no CPU profile contents. */
export interface StallProfilesSnapshotFrame extends StallFrameIdentity {
  readonly t: 'stall-profiles/snapshot'
  readonly sequence: number
  readonly profiles: readonly StallProfileSummary[]
}

/** Receipt for one snapshot; only the matching sequence releases the next update. */
export interface StallProfilesAckFrame extends StallFrameIdentity {
  readonly t: 'stall-profiles/ack'
  readonly sequence: number
}

/**
 * Identify a snapshot receipt before decoding its untrusted fields.
 * @param value - Untrusted carrier value.
 * @returns Whether the value is tagged as a receipt.
 */
export function isStallProfilesAckEnvelope(value: unknown): boolean {
  return isPlainObject(value) && value.t === 'stall-profiles/ack'
}

/**
 * Decode an exact, generation-bound snapshot receipt.
 * @param value - Untrusted carrier value.
 * @returns The validated receipt.
 */
export function parseStallProfilesAckFrame(value: unknown): StallProfilesAckFrame {
  const record = exactObject(value, ['v', 't', 'sourceId', 'generation', 'sequence'], 'stall profiles receipt')
  if (record.v !== INSPECTOR_PROTOCOL_VERSION || record.t !== 'stall-profiles/ack') {
    throw /* plain-error: Peers of this package build these frames; a malformed one is a defect. */ new Error('inspector protocol: invalid stall profiles receipt envelope')
  }
  return {
    v: INSPECTOR_PROTOCOL_VERSION,
    t: 'stall-profiles/ack',
    sourceId: wireId<'InspectorSourceId'>(record.sourceId, 'sourceId'),
    generation: wireId<'InspectorSourceGeneration'>(record.generation, 'generation'),
    sequence: snapshotSequence(record.sequence),
  }
}

/**
 * Identify a dedicated watch frame before decoding its untrusted fields.
 * @param value - Untrusted carrier value.
 * @returns Whether the value is tagged as a watch request.
 */
export function isStallProfilesWatchEnvelope(value: unknown): boolean {
  return isPlainObject(value) && value.t === 'stall-profiles/watch'
}

/**
 * Identify a dedicated snapshot frame before decoding its untrusted fields.
 * @param value - Untrusted carrier value.
 * @returns Whether the value is tagged as a snapshot.
 */
export function isStallProfilesSnapshotEnvelope(value: unknown): boolean {
  return isPlainObject(value) && value.t === 'stall-profiles/snapshot'
}

/**
 * Decode an exact source watch request.
 * @param value - Untrusted carrier value.
 * @returns The validated watch request.
 */
export function parseStallProfilesWatchFrame(value: unknown): StallProfilesWatchFrame {
  const record = exactObject(value, ['v', 't', 'sourceId', 'generation', 'enabled'], 'stall profiles watch')
  if (record.v !== INSPECTOR_PROTOCOL_VERSION || record.t !== 'stall-profiles/watch' || typeof record.enabled !== 'boolean') {
    throw /* plain-error: Peers of this package build these frames; a malformed one is a defect. */ new Error('inspector protocol: invalid stall profiles watch envelope')
  }
  return {
    v: INSPECTOR_PROTOCOL_VERSION,
    t: 'stall-profiles/watch',
    sourceId: wireId<'InspectorSourceId'>(record.sourceId, 'sourceId'),
    generation: wireId<'InspectorSourceGeneration'>(record.generation, 'generation'),
    enabled: record.enabled,
  }
}

/**
 * Decode an exact Worker snapshot, rejecting profile contents and unknown fields.
 * @param value - Untrusted carrier value.
 * @returns The validated snapshot.
 */
export function parseStallProfilesSnapshotFrame(value: unknown): StallProfilesSnapshotFrame {
  const record = exactObject(value, ['v', 't', 'sourceId', 'generation', 'sequence', 'profiles'], 'stall profiles snapshot')
  if (record.v !== INSPECTOR_PROTOCOL_VERSION || record.t !== 'stall-profiles/snapshot') {
    throw /* plain-error: Peers of this package build these frames; a malformed one is a defect. */ new Error('inspector protocol: invalid stall profiles snapshot envelope')
  }
  return {
    v: INSPECTOR_PROTOCOL_VERSION,
    t: 'stall-profiles/snapshot',
    sourceId: wireId<'InspectorSourceId'>(record.sourceId, 'sourceId'),
    generation: wireId<'InspectorSourceGeneration'>(record.generation, 'generation'),
    sequence: snapshotSequence(record.sequence),
    profiles: parseStallProfileSummaries(record.profiles),
  }
}

/**
 * Decode detached stall metadata shared by list responses and live snapshots.
 * @param value - Untrusted metadata array.
 * @returns Detached summaries in input order.
 */
export function parseStallProfileSummaries(value: unknown): readonly StallProfileSummary[] {
  if (!Array.isArray(value)) throw /* plain-error: Peers of this package build these frames; a malformed one is a defect. */ new Error('inspector protocol: profiles must be an array')
  return value.map((item: unknown) => {
    const profile = exactObject(item, ['id', 'capturedAt', 'durationMs'], 'stall profile summary')
    if (typeof profile.id !== 'string' || !/^[1-9][0-9]*$/.test(profile.id)) {
      throw /* plain-error: Peers of this package build these frames; a malformed one is a defect. */ new Error('inspector protocol: stall profile id must be a canonical positive decimal')
    }
    return {
      id: wireId<'StallProfileId'>(profile.id, 'stall profile id'),
      capturedAt: nonNegativeNumber(profile.capturedAt, 'capturedAt'),
      durationMs: nonNegativeNumber(profile.durationMs, 'durationMs'),
    }
  })
}

function snapshotSequence(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw /* plain-error: Peers of this package build these frames; a malformed one is a defect. */ new Error('inspector protocol: snapshot sequence must be a positive safe integer')
  }
  return value
}

function nonNegativeNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw /* plain-error: Peers of this package build these frames; a malformed one is a defect. */ new Error(`inspector protocol: ${label} must be a non-negative finite number`)
  }
  return value
}

/**
 * Measure a validated metadata frame using its actual UTF-8 JSON encoding.
 * @param frame - Validated watch, snapshot, or receipt frame.
 * @returns The encoded byte length.
 */
export function stallFrameByteLength(frame: StallProfilesWatchFrame | StallProfilesSnapshotFrame | StallProfilesAckFrame): number {
  return new TextEncoder().encode(JSON.stringify(frame)).byteLength
}
