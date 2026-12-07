/** The command-line tool each provider this package mounts runs, for copy that asks the reader to install it. */

import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'

/** A provider's command-line tool as copy names it. */
export interface ForgeTool {
  /** The command the provider runs, such as `gh`. */
  readonly command: string
  /** Product name of the tool, such as `GitHub CLI`. */
  readonly name: string
}

/** The tool the GitHub provider runs. */
export const GITHUB_TOOL: ForgeTool = { command: 'gh', name: 'GitHub CLI' }

/** The tool the GitLab provider runs. */
export const GITLAB_TOOL: ForgeTool = { command: 'glab', name: 'GitLab CLI' }

/** The tool by forge family. */
const TOOLS: ReadonlyMap<string, ForgeTool> = new Map([['github', GITHUB_TOOL], ['gitlab', GITLAB_TOOL]])

/**
 * Say that a provider's command-line tool was not found and has to be installed.
 * @param t - forge panel copy.
 * @param forge - forge family of the provider.
 * @param fallback - the text for a family whose tool this package does not know, such as the provider's own message.
 * @returns the sentence that names the command and the tool to install, or `fallback`.
 */
export function toolMissingText(t: TranslateNS<typeof NS>, forge: string, fallback: string): string {
  const tool = TOOLS.get(forge)
  if (tool === undefined) return fallback
  return t('signin.toolMissing', { command: tool.command, tool: tool.name })
}
