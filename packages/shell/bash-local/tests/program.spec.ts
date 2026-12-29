import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import type { ShellProgram } from '@deepseek-ai/dsh-shell'
import { LocalShellExecutor } from '@deepseek-ai/dsh-shell-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'

it('declares every service required by the shared executor', () => {
  expect(LocalBashExecutor.inject).toEqual(expect.arrayContaining(LocalShellExecutor.inject))
})

describe('LocalBashExecutor.program', () => {
  it('identifies the PATH-resolved bash dialect', async () => {
    const ctx = new Context()
    await ctx.use(LocalSubprocessRuntime)
    await ctx.use(LocalBashExecutor)
    try {
      expect(ctx.shell.program).toEqual({ dialect: 'bash', executable: 'bash' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.skipIf(process.platform === 'win32')('drives the spawned executable from the declared program', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-program-shell-'))
    const executable = join(dir, 'custom-shell')
    writeFileSync(executable, '#!/bin/sh\nprintf program-driven\n', { mode: 0o755 })
    class ProgrammedExecutor extends LocalBashExecutor {
      override get program(): ShellProgram { return { dialect: 'bash', executable } }
    }
    const ctx = new Context()
    try {
      await ctx.use(LocalSubprocessRuntime)
      await ctx.use(ProgrammedExecutor)
      const result = await (await ctx.shell.execute(ctx.shell.resolve({ command: 'ignored' }))).result()
      expect(result.stdout.text).toBe('program-driven')
      expect(result.exitCode).toBe(0)
    } finally {
      await ctx.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
