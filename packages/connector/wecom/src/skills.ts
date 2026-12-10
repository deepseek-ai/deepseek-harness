/** The packaged `wecom` entry skill and the upstream guides it indexes. */

import { fileURLToPath } from 'node:url'
import type { UpstreamSkillSet } from '@deepseek-ai/dsh-upstream-skills'

/** The packaged entry, whose index names each guide by its repository path `skills/<guide>/SKILL.md`. */
export const ENTRY = fileURLToPath(new URL('../skills/wecom/SKILL.md', import.meta.url))

/** Every skill of the official WeCom CLI repository, at the commit the entry's index and guidance were verified with. */
export const WECOM_SKILLS: UpstreamSkillSet = {
  repository: 'WecomTeam/wecom-cli',
  commit: '078e7e10c2c815734892d60b915f155d39e6687b',
  directory: 'skills',
  exclude: [],
  license: 'LICENSE',
  bytes: 2_021_517,
  sha256: '213495df5c3a7285cd8f6e956bea9f9be8b325315acb189774438c371e017e67',
}
