/** Registers the packaged `inspector-trace` skill while the profile provides a skill registry. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { parse as parseYaml } from 'yaml'
import type {} from '@deepseek-ai/dsh-skill'
import { InspectorError } from '../shared/error.ts'

/** Skill name in the catalog. */
export const TRACE_SKILL_NAME = 'inspector-trace'

/**
 * Register the on-demand trace instructions and their installed resource directory for the Inspector's lifetime.
 * @param ctx - Context carrying the skill registry; disposal removes the catalog entry.
 */
export function registerTraceSkill(ctx: Context): void {
  const directory = fileURLToPath(new URL('./skills/inspector-trace/',
    import.meta.resolve('@deepseek-ai/dsh-experimental-inspector/package.json')))
  const path = join(directory, 'SKILL.md')
  const { description, content } = parseTraceSkill(readFileSync(path, 'utf8'), path)
  ctx.skills.register({
    name: TRACE_SKILL_NAME,
    description,
    source: 'bundled',
    path,
    resourceBase: { kind: 'directory', path: directory },
    content,
  })
}

/**
 * Split the packaged skill into its frontmatter description and instruction body.
 * @param raw - SKILL.md text.
 * @param path - Source path quoted in errors.
 * @returns The catalog description and the body after the frontmatter.
 * @throws When the frontmatter or its description is missing.
 */
export function parseTraceSkill(raw: string, path: string): { description: string; content: string } {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (frontmatter?.[1] === undefined) throw new InspectorError(`experimental-inspector: ${path} has no YAML frontmatter`, 'INSPECTOR_INVALID_SKILL')
  const metadata: unknown = parseYaml(frontmatter[1])
  const description = typeof metadata === 'object' && metadata !== null && 'description' in metadata
    ? metadata.description
    : undefined
  if (typeof description !== 'string' || description.length === 0) {
    throw new InspectorError(`experimental-inspector: ${path} has no description`, 'INSPECTOR_INVALID_SKILL')
  }
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}
