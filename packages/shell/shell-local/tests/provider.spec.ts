/** Shared provider activation, budget validation and cancellation before spawn. */
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { expect, it, onTestFinished } from 'vitest'
import { LocalShellConfigFields, LocalShellExecutor } from '../src/index.ts'
import type { LocalShellConfig } from '../src/index.ts'
import type { ShellExecSpec } from '@deepseek-ai/dsh-shell'
import { MAX_TIMER_DELAY_MS, TimeoutReason } from '@deepseek-ai/dsh-timeout'

class TestProvider extends LocalShellExecutor<LocalShellConfig> {
  static Config = z.object(LocalShellConfigFields)

  constructor(ctx: Context, config: LocalShellConfig) {
    super(ctx, config, 'test-provider', {})
  }

  protected override argv(spec: ShellExecSpec): string[] {
    return [spec.command]
  }
}

class Subprocess extends Service {
  constructor(ctx: Context) {
    super(ctx, 'subprocess')
  }
}

it('activates only while the inherited subprocess service is available', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(TestProvider)
  expect(ctx.get('shell')).toBeUndefined()
  const backend = await ctx.plugin(Subprocess)
  expect(ctx.shell).toBeInstanceOf(TestProvider)
  await backend.dispose()
  expect(ctx.get('shell')).toBeUndefined()
})

it.each([
  { config: { timeoutMs: 0 }, field: 'timeoutMs' },
  { config: { graceMs: MAX_TIMER_DELAY_MS + 1 }, field: 'graceMs' },
])('identifies an invalid provider budget for $field', async ({ config, field }) => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Subprocess)
  await ctx.plugin(TestProvider, config)
  expect(() => ctx.shell.resolve({ command: 'unused' })).toThrow(expect.objectContaining({
    name: 'LocalShellError', code: 'LOCAL_SHELL_INVALID_CONFIG',
  }))
  expect(() => ctx.shell.resolve({ command: 'unused' })).toThrow(`test-provider: ${field} must be`)
})

it('distinguishes invalid request budgets from provider settings', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Subprocess)
  await ctx.plugin(TestProvider)
  for (const request of [{ timeoutMs: 0 }, { stdoutMaxBytes: -1 }]) {
    expect(() => ctx.shell.resolve({ command: 'unused', ...request })).toThrow(expect.objectContaining({
      name: 'LocalShellError', code: 'LOCAL_SHELL_INVALID_REQUEST',
    }))
  }
  expect(() => ctx.shell.resolve({ command: 'unused', timeoutMs: 0 })).toThrow(expect.objectContaining({
    cause: new Error('test-provider: request.timeoutMs must be a positive finite number'),
  }))
})

it('keeps the upstream timeout reason during preparation when the codes match', async () => {
  const ctx = new Context()
  const controller = new AbortController()
  const reason = new TimeoutReason('BASH_TIMEOUT', 100)
  class PreparingProvider extends TestProvider {
    override execute(spec: ShellExecSpec) {
      return this.executeArgv(spec, async () => {
        controller.abort(reason)
        return this.argv(spec)
      })
    }
  }
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Subprocess)
  await ctx.plugin(PreparingProvider)
  const spec = ctx.shell.resolve({ command: 'unused', signal: controller.signal })
  await expect(ctx.shell.execute(spec)).rejects.toBe(reason)
})
