/**
 * Validates and formats time values and computes recurrences from explicit instants. Callers own timers,
 * task state and diagnostics for rejected inputs.
 * @see [Entry point](../README.md#entry-point)
 * @module @deepseek-ai/dsh-util-time
 */

import { canonicalizeTimeZone } from './instant.ts'

export { Duration } from './duration.ts'
export {
  MAX_FOUR_DIGIT_YEAR_MS,
  MIN_FOUR_DIGIT_YEAR_MS,
  canonicalizeTimeZone,
  formatFourDigitYearInstant,
  fourDigitYearEpoch,
  isFourDigitYearInstant,
  parseLocalCalendar,
  parseOffsetInstant,
  resolveLocalInstant,
} from './instant.ts'
export type { InstantRejection, LocalCalendarRejection, LocalCalendarTime, TimeZoneRejection } from './instant.ts'

/**
 * Validate and canonicalize one caller-supplied IANA zone at a wire boundary.
 *
 * The canonical name is what a later reader needs: a zone identity is stored on
 * durable records and resolved again by another process, so an alias accepted
 * here would not compare equal to the zone a reader derives.
 * @param value - the caller's reported zone name.
 * @returns the canonical zone, or `undefined` when the name is unusable.
 */
export function canonicalClientTimeZone(value: string): string | undefined {
  const resolved = canonicalizeTimeZone(value)
  return resolved.kind === 'accepted' ? resolved.timeZone : undefined
}

export { Cron, CRON_SEARCH_HORIZON_YEARS } from './cron.ts'
export type { CronFields } from './cron.ts'
export { RRule } from './rrule.ts'
export type { RecurrenceOccurrence, RecurrenceRejection, RecurrenceResult } from './recurrence.ts'
