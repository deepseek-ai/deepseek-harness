/** Browser code viewer configuration shared by the Host and Client faces; types and defaults only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Default per-side character limit for synchronous inner syntax highlighting in one unified-diff hunk. */
export const DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH = 30_000

/** Browser code viewer limits synced from the Host configuration. */
export interface CodeViewerConfig {
  /**
   * Maximum character length of one unified-diff hunk side tokenized synchronously for inner syntax highlighting;
   * `0` disables inner diff syntax highlighting while preserving diff row fills.
   */
  maxDiffHighlightLength: Volatile<number>
}
