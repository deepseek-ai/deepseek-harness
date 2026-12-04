/**
 * Project skill roots of a lookup that names a non-local tool environment are read in that environment through a
 * real in-process daemon; host-installed roots stay on the host.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import { serveConnection } from '@deepseek-ai/dsh-environment/src/daemon.ts'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillFileSystem from '../src/index.ts'

/** Every temp dir created by this file, removed after each test. */
const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-skill-environment-')))
  tempDirs.push(dir)
  return dir
}

async function writeSkill(root: string, name: string, description: string, body: string): Promise<void> {
  await mkdir(join(root, name, 'references'), { recursive: true })
  await writeFile(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`)
}

/** Two checkouts with an identically named project skill, and one skill installed on the host. */
async function checkouts(): Promise<{ home: string; local: string; remote: string }> {
  const dir = await tempDir()
  const home = join(dir, 'home')
  const local = join(dir, 'local')
  const remote = join(dir, 'remote')
  for (const [checkout, label] of [[local, 'Local'], [remote, 'Remote']] as const) {
    await mkdir(join(checkout, '.git'), { recursive: true })
    await mkdir(join(checkout, 'sub'))
    await writeSkill(join(checkout, '.agents/skills'), 'project-skill', `${label} project skill`, `${label} body.`)
  }
  await writeSkill(join(home, '.agents/skills'), 'installed-skill', 'Installed on the host', 'Installed body.')
  return { home, local, remote }
}

async function setup(home: string, environments: boolean): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SkillRegistry)
  if (environments) {
    await ctx.plugin(EnvironmentRegistry, {
      maxFrameBytes: 64 * 1024, maxMessageBytes: 1024 * 1024, maxPending: 8,
      cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
    })
    const registry = ctx.get('environments')!
    ctx.effect(() => registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
      },
    }))
  }
  await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: true })
  return ctx
}

describe('skill roots in a non-local tool environment', () => {
  it('reads project skills, bodies, and resource bases in the environment and installed skills on the host', async () => {
    const { home, local, remote } = await checkouts()
    const ctx = await setup(home, true)
    try {
      const lookup = { cwd: join(remote, 'sub'), environment: 'build' }
      const skills = await ctx.skills.list(lookup)
      expect(skills.map(skill => [skill.name, skill.description, skill.source])).toEqual([
        ['installed-skill', 'Installed on the host', 'user-agents'],
        ['project-skill', 'Remote project skill', 'project-agents'],
      ])
      expect(skills.find(skill => skill.name === 'project-skill')?.path).toBe(join(remote, '.agents/skills/project-skill/SKILL.md'))
      expect(await ctx.skills.get('project-skill', lookup)).toMatchObject({
        content: 'Remote body.',
        resourceBase: { kind: 'directory', path: join(remote, '.agents/skills/project-skill') },
      })
      expect((await ctx.skills.get('installed-skill', lookup))?.content).toBe('Installed body.')

      // Nothing watches the environment, so the next lookup discovers a change made there.
      await writeSkill(join(remote, '.dsh/skills'), 'added-skill', 'Added in the environment', 'Added body.')
      expect((await ctx.skills.list(lookup)).map(skill => skill.name)).toEqual(['added-skill', 'installed-skill', 'project-skill'])

      expect((await ctx.skills.list({ cwd: local })).map(skill => skill.description)).toEqual(['Installed on the host', 'Local project skill'])
      expect((await ctx.skills.get('project-skill', { cwd: local }))?.content).toBe('Local body.')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('reports the project roots of an environment without a registry as skipped and keeps installed skills', async () => {
    const { home, remote } = await checkouts()
    const ctx = await setup(home, false)
    const warn = vi.spyOn(ctx.logger, 'warn')
    try {
      const snapshot = await ctx.skills.snapshot({ cwd: remote, environment: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(snapshot.skills.map(skill => skill.name)).toEqual(['installed-skill'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`skill root "${join(remote, '.agents/skills')}" in environment "build" skipped: environment "build" is unavailable`))
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
