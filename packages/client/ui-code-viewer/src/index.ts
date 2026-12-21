/** Host Loader entry declaring the browser code viewer configuration; rendering belongs to the Client. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH, type CodeViewerConfig } from './types.ts'

/** Code viewer limits synced to the browser. */
export type Config = CodeViewerConfig

/** Diff inner syntax-highlighting limit synced to the browser; `0` disables inner tokenization. */
export const Config: z<{ maxDiffHighlightLength?: number }, Config> = z.object({
  maxDiffHighlightLength: z.natural().min(0).max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH)
    .volatile(),
})

/**
 * Register the browser plugin without Host behavior; the Loader validates the entry's Config, and the browser face
 * receives its volatile fields.
 * @param _ctx - Host context; unused.
 * @param _config - validated Config; unused on the Host.
 */
export function apply(_ctx: Context, _config: Config): void {}
