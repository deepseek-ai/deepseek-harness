/** The `computer-use` skill a native CUA provider registers: rules for acting on the user's apps, accounts and files. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'

/** The `computer-use` skill name registered by native CUA providers. */
export const COMPUTER_USE_SKILL_NAME = 'computer-use'
/** Provider identifier for CUA runtime skill registrations. */
export const COMPUTER_USE_SKILL_PROVIDER = 'dsh-cua'
/** Rules-only skill description used when full API guidance is inlined in the system prompt. */
export const COMPUTER_USE_SKILL_DESCRIPTION = 'MUST read and follow this entire skill before any cua tool call, including capability queries, accessibility reads, screenshots, app/window operations, and input actions. Defines rules for minimizing disruption, handling failures, obtaining user approval, and protecting privacy. If this skill cannot be read, stop before using cua.'
/** API-only skill description used when progressive disclosure is active with `offerSkill: false`. */
export const COMPUTER_USE_API_ONLY_DESCRIPTION = 'MUST read and follow this entire skill before any cua tool call, including capability queries, accessibility reads, screenshots, app/window operations, and input actions. Provides the CUA API reference, initialization, and platform rules. If this skill cannot be read, stop before using cua.'
/** Combined skill description used when both behavioral rules and API guidance are disclosed via `computer-use`. */
export const COMPUTER_USE_DISCLOSURE_DESCRIPTION = 'MUST read and follow this entire skill before any cua tool call, including capability queries, accessibility reads, screenshots, app/window operations, and input actions. Provides the CUA API reference, initialization, platform rules, and operating guidelines for minimizing disruption, handling failures, obtaining user approval, and protecting privacy. If this skill cannot be read, stop before using cua.'

/**
 * Read the packaged `computer-use` operating rules markdown.
 * @returns Trimmed markdown content of `assets/computer-use.md`.
 */
export function readComputerUseRules(): string {
  return readFileSync(fileURLToPath(new URL('../assets/computer-use.md', import.meta.url)), 'utf8').trimEnd()
}

/**
 * Register the packaged rules as the `computer-use` runtime skill in the mounting scope. Among same-name skills in one
 * registry layer, a project skill replaces it, and it replaces skills from custom and user directories.
 * Read the rules by filesystem path so the packaged SDK resolves them in its virtual filesystem.
 * @param ctx - Context carrying the skill registry.
 * @throws When the packaged rules cannot be read.
 */
export function registerComputerUseSkill(ctx: Context): void {
  ctx.skills.register({
    name: COMPUTER_USE_SKILL_NAME,
    description: COMPUTER_USE_SKILL_DESCRIPTION,
    source: 'runtime',
    provider: COMPUTER_USE_SKILL_PROVIDER,
    content: readComputerUseRules(),
  })
}
