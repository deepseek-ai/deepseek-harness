/** The `computer-use` skill a native CUA provider registers: rules for acting on the user's apps, accounts and files. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'

const DESCRIPTION = 'Rules for acting on or reading the user’s apps (mail, calendar, chat, browser, file manager, system settings) and accounts, by cua, shell, scripts or app APIs, and for deleting or replacing files the user already had: not disturbing the user, when to ask, what only the user may do, what needs confirmation, privacy, checking and reporting. Load before the first such step, even a read-only one; not needed for work on a code project. Load again after your context has been summarized.'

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
