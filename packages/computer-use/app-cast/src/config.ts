/** Validated application capture resource limits. */
import Schema from '@deepseek-ai/schemastery'
import { DEFAULT_RECONNECT_DELAY_MS } from './defaults.ts'
import type { AppCastClientConfig } from './types.ts'

/** Deployment-specific capture limits, independent of model screenshot dimensions. */
export interface Config extends AppCastClientConfig {
  /** Maximum captured frames per second while visible. */
  frameRate: number
  /** Maximum frames per second for the separate native pointer stream. */
  cursorFrameRate: number
  /** Delay before applying changed capture dimensions; visibility changes apply immediately. */
  resizeSettleMs: number
  /** Maximum recent windows displayed in a Session. */
  maxWindowsPerSession: number
  /** Smallest width and height, in points, that a window needs to open a preview of its own. */
  minWindowSize: number
  /** Time a preview remains visible after its last operation finishes, in milliseconds. */
  idleTimeoutMs: number
  /** Time visible previews remain open after their Session's turn ends, in milliseconds. */
  turnEndTimeoutMs: number
  /** Deadline for helper readiness, commands and graceful shutdown. */
  helperTimeoutMs: number
  /** Maximum duration of one macOS accessibility message during document lookup. */
  axTimeoutMs: number
  /** Deadline for connecting a producer to its frame-forwarding receiver. */
  connectTimeoutMs: number
}
/** Settings accepted by the application casting plugin. */
export const Config = Schema.object({
  frameRate: Schema.natural().min(1).max(120).default(15),
  cursorFrameRate: Schema.natural().min(1).max(120).default(60),
  resizeSettleMs: Schema.natural().max(2000).default(120),
  maxWindowsPerSession: Schema.natural().min(1).default(3),
  minWindowSize: Schema.natural().min(1).max(2147483647).default(80),
  idleTimeoutMs: Schema.natural().min(1).max(2147483647).default(60000),
  turnEndTimeoutMs: Schema.natural().min(1).max(2147483647).default(10000),
  helperTimeoutMs: Schema.natural().min(1).max(2147483646).default(10000),
  reconnectDelayMs: Schema.natural().min(1).max(2147483647).default(DEFAULT_RECONNECT_DELAY_MS).volatile(),
  axTimeoutMs: Schema.natural().min(1).max(2147483646).default(350),
  connectTimeoutMs: Schema.natural().min(1).max(2147483646).default(10000),
})
