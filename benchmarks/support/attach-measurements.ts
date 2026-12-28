/** Vitest setup file that attaches each benchmark case's recorded endpoints to the case, where reporters read them. */
import { afterEach } from 'vitest'
import { takeRecordedMeasurements, type MemoryRecord, type TimingRecord } from './scaling-report.ts'

declare module 'vitest' {
  interface TaskMeta {
    /** Endpoints and budgets that a benchmark case recorded, including a case that then failed its budget. */
    measurements?: readonly (TimingRecord | MemoryRecord)[]
  }
}

afterEach(({ task }) => {
  const measurements = takeRecordedMeasurements()
  if (measurements.length > 0) task.meta.measurements = measurements
})
