/** The `computer-use` skill a native CUA provider registers: rules for acting on the user's apps, accounts and files. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'

const DESCRIPTION = 'Load before reading or operating any desktop app or window, regardless of the access method. Covers user privacy, minimizing disruption, and when to request confirmation. Reload after context summarization.'

/**
 * Register the packaged rules as the `computer-use` runtime skill for every Agent. Among same-name skills in one
 * registry layer, a project skill replaces it, and it replaces skills from custom and user directories.
 * Read the rules by filesystem path so the packaged SDK resolves them in its virtual filesystem.
 * @param ctx - Context carrying the skill registry.
 * @throws When the packaged rules cannot be read.
 */
export function registerComputerUseSkill(ctx: Context): void {
  ctx.skills.register({
    name: 'computer-use',
    description: DESCRIPTION,
    source: 'runtime',
    provider: 'dsh-cua',
    content: readFileSync(fileURLToPath(new URL('../assets/computer-use.md', import.meta.url)), 'utf8').trimEnd(),
  })
}
