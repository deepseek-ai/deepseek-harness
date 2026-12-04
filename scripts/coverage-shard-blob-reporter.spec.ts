import { afterEach, describe, expect, it, vi } from 'vitest'
import { COVERAGE_FULL_MAP_ENV } from './coverage-partitions.ts'
import CoverageShardBlobReporter, { filterUncoveredCoverageFiles } from './coverage-shard-blob-reporter.ts'

/** A minimal mutable coverage map with one hits entry per behavior under test. */
function coverageMap() {
  const statements = { data: { s: { 0: 1 }, f: {}, b: {} } }
  const functions = { s: {}, f: { 0: 2 }, b: {} }
  const branches = { data: { s: {}, f: {}, b: { 0: [0, 4] } } }
  const zero = { data: { s: { 0: 0 }, f: { 0: 0 }, b: { 0: [0, 0] } } }
  const empty = { data: { s: {}, f: {}, b: {} } }
  return {
    entries: { statements, functions, branches, zero, empty },
    map: { data: { statements, functions, branches, zero, empty } },
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('coverage shard blob filter', () => {
  it('keeps entries with statement, function, or branch hits and drops all-zero maps', () => {
    const { entries, map } = coverageMap()
    expect(filterUncoveredCoverageFiles(map)).toBe(2)
    expect(Object.keys(map.data).sort()).toEqual(['branches', 'functions', 'statements'])
    expect(map.data.statements).toBe(entries.statements)
    expect(map.data.branches).toBe(entries.branches)
  })

  it('validates without deleting when the full map is retained', () => {
    const { map } = coverageMap()
    expect(filterUncoveredCoverageFiles(map, true)).toBe(0)
    expect(Object.keys(map.data).sort()).toEqual(['branches', 'empty', 'functions', 'statements', 'zero'])
  })

  it.each([
    [undefined, /not an istanbul CoverageMap/],
    [{}, /not an istanbul CoverageMap/],
    [{ data: [] }, /not an istanbul CoverageMap/],
  ])('rejects malformed payload %j', (payload, message) => {
    expect(() => { filterUncoveredCoverageFiles(payload) }).toThrow(message)
  })

  it('rejects malformed file entries and counters', () => {
    expect(() => { filterUncoveredCoverageFiles({ data: { file: null } }) })
      .toThrow(/coverage entry "file" is not an object/)
    expect(() => { filterUncoveredCoverageFiles({ data: { file: { data: { f: {}, b: {} } } } }) })
      .toThrow(/coverage entry "file" has no s counters/)
    expect(() => { filterUncoveredCoverageFiles({ data: { file: { s: { 0: 'one' }, f: {}, b: {} } } }) })
      .toThrow(/coverage entry "file" has a malformed s counter/)
    expect(() => { filterUncoveredCoverageFiles({ data: { file: { s: { 0: 1 }, f: { 0: 'one' }, b: {} } } }) })
      .toThrow(/coverage entry "file" has a malformed f counter/)
    expect(() => { filterUncoveredCoverageFiles({ data: { file: { s: {}, f: {}, b: { 0: [0, 'one'] } } } }) })
      .toThrow(/coverage entry "file" has a malformed b counter/)
    expect(() => { filterUncoveredCoverageFiles({ data: { file: { s: {}, f: {}, b: {} } } }, true) })
      .not.toThrow()
  })

  it('filters the reporter coverage map unless the full-map marker is set', () => {
    const filtered = coverageMap()
    const reporter = new CoverageShardBlobReporter({})
    vi.stubEnv(COVERAGE_FULL_MAP_ENV, '')
    reporter.onCoverage(filtered.map)
    expect(Object.keys(filtered.map.data).sort()).toEqual(['branches', 'functions', 'statements'])
    expect(reporter.coverage).toBe(filtered.map)

    const retained = coverageMap()
    vi.stubEnv(COVERAGE_FULL_MAP_ENV, '1')
    new CoverageShardBlobReporter({}).onCoverage(retained.map)
    expect(Object.keys(retained.map.data).sort()).toEqual(['branches', 'empty', 'functions', 'statements', 'zero'])
  })

  it('rejects an invalid marker even when the payload is valid', () => {
    vi.stubEnv(COVERAGE_FULL_MAP_ENV, 'yes')
    expect(() => { new CoverageShardBlobReporter({}).onCoverage(coverageMap().map) })
      .toThrow(/DSH_COVERAGE_FULL_MAP must be '1' or unset/)
  })

  it('validates retained maps before the full-map reporter stores them', () => {
    vi.stubEnv(COVERAGE_FULL_MAP_ENV, '1')
    expect(() => { new CoverageShardBlobReporter({}).onCoverage({ data: { file: null } }) })
      .toThrow(/coverage entry "file" is not an object/)
  })
})
