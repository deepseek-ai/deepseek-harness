/** The packaged `tencent-meeting` entry skill and the upstream guide it indexes. */

import { fileURLToPath } from 'node:url'
import type { UpstreamSkillSet } from '@deepseek-ai/dsh-upstream-skills'

/** The packaged entry, which opens the guide by its repository path `skills/tmeet-skill/SKILL.md`. */
export const ENTRY = fileURLToPath(new URL('../skills/tencent-meeting/SKILL.md', import.meta.url))

/**
 * The official tmeet guide at the release the plugin installs, without `scripts/agent_init.py`, which the entry tells the
 * agent to skip because DSH runs `tmeet` by its absolute path.
 */
export const TMEET_SKILLS: UpstreamSkillSet = {
  repository: 'TencentCloud/tencentmeeting-cli',
  commit: 'fae35f62615d2b9edf2fa3683957bbaab872e00b',
  directory: 'skills/tmeet-skill',
  exclude: ['skills/tmeet-skill/scripts/agent_init.py'],
  license: 'LICENSE',
  bytes: 190_307,
  sha256: '67226c613c4e0ac4013b2dec9b5c1d11d445d0e067f8cee787de7bff95745caf',
}
