/** Workspace navigation configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Live Workspace navigation preferences; the browser receives every field through its synced Config. */
export interface WorkspaceNavigationConfig {
  /** Recently viewed Sessions needing no attention kept loaded besides the main-view Session. */
  recentViewLimit: Volatile<number>
  /** Pause in milliseconds between the latest search keystroke and a Host content-search request. */
  searchDebounceMs: Volatile<number>
  /** Initial pause in milliseconds before repeating an incomplete search; later pauses double up to `searchRetryMaxMs`. */
  searchRetryMs: Volatile<number>
  /** Longest pause in milliseconds between repeated searches while the Host reports an incomplete result. */
  searchRetryMaxMs: Volatile<number>
  /** Merged rows revealed initially and on each scroll or More step in sidebar search. */
  searchPageSize: Volatile<number>
  /** Maximum UTF-16 code units accepted by the sidebar search input. */
  searchQueryMaxChars: Volatile<number>
}
