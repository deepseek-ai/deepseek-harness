/** Packaged `inspector-trace` skill file and its catalog registration. */
import { access } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { describe, expect, it } from 'vitest'
import { parseTraceSkill, registerTraceSkill, TRACE_SKILL_NAME } from '../src/skill/index.ts'

describe('Inspector trace skill', () => {
  it('is listed while its registering fiber lives and resolves its packaged helper', async () => {
    const ctx = new Context()
    const registry = ctx.plugin(SkillRegistry)
    await registry.await()
    const fiber = ctx.plugin({ inject: ['skills'], apply: registerTraceSkill })
    try {
      await fiber.await()
      const definition = await ctx.skills.get(TRACE_SKILL_NAME)
      expect(definition?.invocation).toEqual({ modelInvocable: true, userInvocable: true })
      expect(definition?.description).toContain('CPU captures')
      expect(definition?.content).toContain('scripts/captures.mjs')
      if (definition?.resourceBase?.kind !== 'directory') throw new Error('Expected an installed resource directory')
      expect(isAbsolute(definition.resourceBase.path)).toBe(true)
      await access(join(definition.resourceBase.path, 'scripts', 'captures.mjs'))
      await fiber.dispose()
      expect(await ctx.skills.get(TRACE_SKILL_NAME)).toBeUndefined()
    } finally {
      await fiber.dispose()
      await registry.dispose()
    }
  })
})

describe('Inspector trace skill file', () => {
  it('splits the frontmatter description from the instruction body', () => {
    expect(parseTraceSkill("---\nname: x\ndescription: 'Find captures.'\n---\n\n# Body\n", 'SKILL.md'))
      .toEqual({ description: 'Find captures.', content: '# Body' })
  })

  it.each([
    ['no frontmatter', '# Body\n', 'has no YAML frontmatter'],
    ['no description', '---\nname: x\n---\n# Body\n', 'has no description'],
    ['a scalar frontmatter', '---\ntext\n---\n# Body\n', 'has no description'],
  ])('rejects a skill file with %s', (_label, raw, message) => {
    expect(() => parseTraceSkill(raw, 'SKILL.md')).toThrow(expect.objectContaining({
      name: 'InspectorError', code: 'INSPECTOR_INVALID_SKILL', message: expect.stringContaining(message) as string,
    }))
  })
})
