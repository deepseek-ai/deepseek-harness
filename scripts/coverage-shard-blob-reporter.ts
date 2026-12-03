/**
 * Serialize a partition's Vitest blob without the all-zero istanbul maps that
 * Vitest adds for every untested file in `coverage.include`. The filtered map
 * is the same object the built-in blob reporter receives, so test results and
 * environment module graphs keep their built-in serialization. Exactly one
 * globally designated partition retains every map, preserving the complete
 * file inventory for merged per-file thresholds.
 *
 * Filtering deletes whole file entries and never mutates retained coverage, so
 * it is independent of whether the location canonicalizer runs before or after
 * this reporter's `onCoverage` hook.
 * @module
 */

import { ReportersMap } from 'vitest/node'
import { COVERAGE_FULL_MAP_ENV } from './coverage-partitions.ts'

/** Mutable structural view of an istanbul coverage record. */
type CoverageRecord = Record<string, unknown>

/** Whether a value is a non-null object usable as a mutable record. */
function isRecord(value: unknown): value is CoverageRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Resolve one FileCoverage's raw istanbul record or throw on malformed input. */
function coverageRecord(file: unknown, path: string): CoverageRecord {
  if (!isRecord(file)) throw new Error(`coverage-shard-blob: coverage entry ${JSON.stringify(path)} is not an object`)
  // FileCoverage keeps the serialized fields on `data` and mirrors some as getters.
  const coverage = isRecord(file['data']) ? file['data'] : file
  for (const field of ['s', 'f', 'b'] as const) {
    if (!isRecord(coverage[field])) {
      throw new Error(`coverage-shard-blob: coverage entry ${JSON.stringify(path)} has no ${field} counters`)
    }
  }
  return coverage
}

/** Whether one counter map has a positive statement, function, or branch hit. */
function countersHaveHits(counters: unknown, path: string, field: string): boolean {
  if (!isRecord(counters)) {
    throw new Error(`coverage-shard-blob: coverage entry ${JSON.stringify(path)} has no ${field} counters`)
  }
  for (const value of Object.values(counters)) {
    if (typeof value === 'number') {
      if (value > 0) return true
      continue
    }
    if (Array.isArray(value) && value.every(count => typeof count === 'number')) {
      if (value.some(count => count > 0)) return true
      continue
    }
    throw new Error(`coverage-shard-blob: coverage entry ${JSON.stringify(path)} has a malformed ${field} counter`)
  }
  return false
}

/** Whether a file's counters have any positive hit, validating every field. */
function recordHasHits(coverage: CoverageRecord, path: string): boolean {
  const statements = countersHaveHits(coverage['s'], path, 's')
  const functions = countersHaveHits(coverage['f'], path, 'f')
  const branches = countersHaveHits(coverage['b'], path, 'b')
  return statements || functions || branches
}

/**
 * Delete every FileCoverage entry whose statement, function, and branch
 * counters are all zero, validating every entry even when retention is kept.
 * @param coverageMap - the istanbul `CoverageMap` handed to `Reporter.onCoverage`.
 * @param keepAll - validate entries without deleting when the partition owns the full map.
 * @returns the number of deleted file entries (zero when retaining all).
 * @throws Error when the payload is not an istanbul CoverageMap or a file entry lacks valid counters.
 */
export function filterUncoveredCoverageFiles(coverageMap: unknown, keepAll = false): number {
  const map = isRecord(coverageMap) ? coverageMap : undefined
  const files = map?.['data']
  if (map === undefined || !isRecord(files)) {
    throw new Error('coverage-shard-blob: onCoverage payload is not an istanbul CoverageMap')
  }
  const retained: CoverageRecord = {}
  let removed = 0
  for (const [path, file] of Object.entries(files)) {
    if (recordHasHits(coverageRecord(file, path), path)) {
      if (!keepAll) retained[path] = file
      continue
    }
    if (keepAll) continue
    removed += 1
  }
  if (!keepAll) map['data'] = retained
  return removed
}

/** Whether this partition must keep its complete coverage map. */
function keepsFullMap(): boolean {
  const raw = process.env[COVERAGE_FULL_MAP_ENV]
  if (raw === undefined || raw === '') return false
  if (raw === '1') return true
  throw new Error(`coverage-shard-blob: ${COVERAGE_FULL_MAP_ENV} must be '1' or unset, got ${JSON.stringify(raw)}`)
}

/**
 * Built-in blob reporter that omits all-zero FileCoverage maps unless the
 * coordinator marks this partition as the single full-map owner.
 */
export default class CoverageShardBlobReporter extends ReportersMap.blob {
  /**
   * Filter the coverage map before the inherited blob serialization.
   * @param coverageMap - the istanbul coverage map supplied by Vitest.
   */
  public override onCoverage(coverageMap: unknown): void {
    filterUncoveredCoverageFiles(coverageMap, keepsFullMap())
    super.onCoverage(coverageMap)
  }
}
