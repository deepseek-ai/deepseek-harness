/** A new dialect inherits the subprocess dependency even without its own inject declaration. */
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { expect, it, onTestFinished } from 'vitest'
import { LocalShellConfigFields, LocalShellExecutor } from '../src/index.ts'
import type { LocalShellConfig } from '../src/index.ts'
import type { ShellExecSpec } from '@deepseek-ai/dsh-shell'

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
