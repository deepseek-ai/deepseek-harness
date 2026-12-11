/** The reporter an SSH setup phase uses when it runs outside an opening connection. */

import type { ExecHostOpenProgressReporter } from '@deepseek-ai/dsh-exec-host'

/** Discards stages and diagnostic lines; the default of every phase, which a file copy's connection setup keeps. */
export const SILENT_PROGRESS: ExecHostOpenProgressReporter = {
  stage() {},
  log() {},
}
