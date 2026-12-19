/** Shared renderer for the offline viewer and the script-free GitHub preview. */
import type { lineRows } from '../src/lines.ts'
import type { Report, Selection } from '../src/types.ts'

/**
 * Render a static snapshot or mount the interactive viewer.
 * @param data - Embedded PR metadata and comparisons.
 * @param embedded - Emit script-free HTML when true, otherwise mount into the current document.
 * @param lines - Shared hunk coordinate mapping.
 * @returns The markup in embedded mode.
 */
export function workbench(data: Payload, embedded: true, lines: typeof lineRows): string
export function workbench(data: Payload, embedded: false, lines: typeof lineRows): void
type Payload = Pick<Selection, 'initial' | 'repository' | 'stack'> & { formatVersion: number; reports: Report[] }
