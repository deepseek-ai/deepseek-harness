/** Shared renderer for the offline viewer and the script-free GitHub preview. */
import type { Report } from '../src/types.ts'

/**
 * Render a static snapshot or mount the interactive viewer.
 * @param data - Embedded PR metadata and comparisons.
 * @param embedded - Emit script-free HTML when true, otherwise mount into the current document.
 * @returns The markup in embedded mode.
 */
export function workbench(data: { initial: number; repository: string; reports: Report[] }, embedded: true): string
