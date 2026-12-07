/** Synthetic `session_projcache` records whose size distribution follows one measured DSH home. */

/** Quantile anchors, in percent, of the measured per-record distribution. */
const QUANTILES = [0, 10, 25, 50, 75, 90, 95, 99, 99.9, 100] as const

/**
 * Aggregate quantiles of the 5,355 projection-cache records in one developer's DSH home, measured on
 * 2026-12-01. Only counts and byte totals were extracted; no content, projection key, identity, or path.
 * The home held 229,793 rows (43 per record), 12.1 million JSON values, 194.1 MB of compact JSON, and
 * 424.3 MB as stored with two-space indentation.
 */
const MEASURED = {
  /** JSON values in one record, counting the record, its identity, every row, and every nested value. */
  values: [128, 530, 708, 1_272, 2_268, 5_034, 8_764, 17_772, 41_912, 176_635],
  /** Compact JSON bytes of one record. */
  compactBytes: [1_723, 7_965, 11_957, 21_851, 35_689, 68_442, 120_814, 232_252, 849_160, 2_086_331],
} as const

/** Records in the measured home. */
export const MEASURED_RECORDS = 5_355

/** One stored projection row, as the projection cache writes it. */
interface SyntheticRow {
  readonly ver: number
  readonly seq: number
  readonly val: unknown
}

/** One synthetic projection-cache record and the JSON values it contains. */
export interface SyntheticRecord {
  readonly record: {
    readonly identity: {
      readonly formatVersion: number
      readonly createdAt: number
      readonly cwd: string
      readonly isSeeded: false
      readonly inheritedEventCount: 0
    }
    readonly rows: Readonly<Record<string, SyntheticRow>>
  }
  /** JSON values in {@link SyntheticRecord.record}, counted like {@link MEASURED}. */
  readonly values: number
}

/** Small fixed-size rows per record; with the bulk and text rows they make the measured 43. */
const SMALL_ROWS = 37
/** Share of the remaining value budget in each bulk row; values per entry follow each entry builder. */
const BULK_SHARES = { timeline: 0.55, samples: 0.2, headers: 0.17, outline: 0.08 } as const
const BASE_TIME = 1_760_000_000_000
const KINDS = ['model', 'tool', 'user', 'compaction'] as const
const ROLES = ['system', 'tool', 'skill'] as const
const TEXT = 'Synthetic projection text for the startup benchmark. '

/**
 * Interpolate one measured dimension at a quantile, linearly in log space between anchors.
 * @param table - Measured values, one per {@link QUANTILES} anchor.
 * @param percent - Quantile in percent, from 0 to 100.
 * @returns the interpolated value.
 */
function interpolate(table: readonly number[], percent: number): number {
  const upper = QUANTILES.findIndex(anchor => anchor >= percent)
  if (upper <= 0) return table[0] as number
  const [low, high] = [QUANTILES[upper - 1] as number, QUANTILES[upper] as number]
  const [from, to] = [Math.log(table[upper - 1] as number), Math.log(table[upper] as number)]
  return Math.round(Math.exp(from + ((percent - low) / (high - low)) * (to - from)))
}

/** Deterministic integer in `[0, bound)` from a record rank and an index. */
function number(rank: number, index: number, bound: number): number {
  return ((rank + 1) * 2_654_435_761 + index * 40_503) % bound
}

/** Fixed small row values in rotation: counters, nested totals, flags, a string, and an empty list. */
function smallValue(rank: number, index: number): { value: unknown; values: number } {
  switch (index % 5) {
    case 0:
      return {
        value: {
          input: number(rank, index, 90_000), output: number(rank, index + 1, 9_000),
          cacheRead: number(rank, index + 2, 80_000), cacheWrite: number(rank, index + 3, 4_000), reasoning: number(rank, index + 4, 2_000),
        },
        values: 6,
      }
    case 1:
      return {
        value: {
          total: { requests: number(rank, index, 400), tokens: number(rank, index + 1, 900_000) },
          last: { at: BASE_TIME + number(rank, index, 86_400_000), model: 'synthetic-model' },
        },
        values: 7,
      }
    case 2:
      return { value: { mode: 'default', enabled: index % 2 === 0, updatedAt: BASE_TIME + number(rank, index, 86_400_000) }, values: 4 }
    case 3:
      return { value: `synthetic-value-${String(index)}`, values: 1 }
    default:
      return { value: [], values: 1 }
  }
}

/**
 * Build one row, counting its wrapper object, `ver`, `seq`, and the row value.
 * @returns the row and its JSON value count.
 */
function row(rank: number, val: unknown, values: number): { row: SyntheticRow; values: number } {
  return { row: { ver: 1, seq: 10 + number(rank, values, 5_000), val }, values: values + 3 }
}

/** Entries of `count` items built by `entry`, each holding `perEntry` JSON values. */
function entries(count: number, entry: (index: number) => unknown, perEntry: number): { value: unknown[]; values: number } {
  return { value: Array.from({ length: count }, (_, index) => entry(index)), values: 1 + count * perEntry }
}

/**
 * Build the record of one rank of an ascending synthetic home. Its JSON value count and compact size
 * interpolate the measured quantile at `rank / (count - 1)`; small records keep a fixed 43-row floor.
 * @param rank - Zero-based rank, smallest record first.
 * @param count - Records in the synthetic home.
 * @param identity - Header identity the record is bound to.
 * @returns the record and its JSON value count.
 */
export function syntheticRecord(rank: number, count: number, identity: SyntheticRecord['record']['identity']): SyntheticRecord {
  const percent = count === 1 ? 100 : (100 * rank) / (count - 1)
  const targetValues = interpolate(MEASURED.values, percent)
  const targetBytes = interpolate(MEASURED.compactBytes, percent)
  const rows: Record<string, SyntheticRow> = {}
  // Record, identity object, its five fields, and the rows object.
  let values = 8
  const add = (key: string, built: { row: SyntheticRow; values: number }): void => {
    rows[key] = built.row
    values += built.values
  }
  for (let index = 0; index < SMALL_ROWS; index++) {
    const small = smallValue(rank, index)
    add(`unit${String(index).padStart(2, '0')}`, row(rank, small.value, small.values))
  }
  // Two text rows and four bulk row wrappers are added below.
  const budget = Math.max(0, targetValues - values - 2 * 4 - 4 * 3)
  const entryCount = (share: number, perEntry: number): number => Math.max(0, Math.floor((budget * share - 1) / perEntry))
  const timeline = entries(entryCount(BULK_SHARES.timeline, 9), index => ({
    seq: index, at: BASE_TIME + index * 977, kind: KINDS[index % KINDS.length],
    tokens: { input: number(rank, index, 60_000), output: number(rank, index + 1, 4_000), cached: number(rank, index + 2, 50_000) },
    label: `step-${String(index % 97)}`,
  }), 9)
  const samples = entries(entryCount(BULK_SHARES.samples, 4), index => [BASE_TIME + index * 1_000, number(rank, index, 200), number(rank, index + 1, 9_000)], 4)
  const headers = entries(entryCount(BULK_SHARES.headers, 5), index => ({
    role: ROLES[index % ROLES.length], name: `synthetic_tool_${String(index % 23)}`,
    tokens: number(rank, index, 30_000), digest: number(rank, index, 0xffff_ffff).toString(16).padStart(8, '0'),
  }), 5)
  const outline = entries(entryCount(BULK_SHARES.outline, 4), index => ({
    turn: index, prompt: `Synthetic prompt ${String(index)} for the outline row`, tools: number(rank, index, 40),
  }), 4)
  add('timeline', row(rank, timeline.value, timeline.values))
  add('samples', row(rank, samples.value, samples.values))
  add('headers', row(rank, headers.value, headers.values))
  add('outline', row(rank, outline.value, outline.values))
  // Long strings make up the remaining compact bytes, as notification and prompt-section rows do.
  const deficit = Math.max(0, targetBytes - JSON.stringify({ identity, rows }).length - 64)
  add('notice', row(rank, TEXT.repeat(Math.ceil((deficit * 2) / 3 / TEXT.length)), 1))
  add('sections', row(rank, TEXT.repeat(Math.ceil(deficit / 3 / TEXT.length)), 1))
  return { record: { identity, rows }, values }
}
