import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply as applyHost } from '../src/index.ts'
import { apply, CommandUi, type CommandContribution, type CommandDecoration } from '../src/client/index.ts'

class TestProvider extends CommandUi {
  dismiss = vi.fn()
  popupFor = () => ({ dismiss: vi.fn() })
}

function context() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

const entry = {
  name: 'example', available: () => true, ui: { kind: 'action', run: () => {} },
} satisfies CommandContribution & CommandDecoration

it('does not publish a service until a provider is loaded', async () => {
  const ctx = context()
  applyHost()
  await ctx.plugin({ apply }).await()
  expect(ctx.get('commandUi')).toBeUndefined()
  const provider = ctx.plugin(TestProvider)
  await provider.await()
  expect(ctx.commandUi).toBeInstanceOf(TestProvider)
  await provider.dispose()
  expect(ctx.get('commandUi')).toBeUndefined()
})

it('releases both names with the consumer, without affecting another provider', async () => {
  const ctx = context()
  const other = context()
  await ctx.plugin(TestProvider).await()
  await other.plugin(TestProvider).await()
  const consumer = ctx.plugin({
    inject: ['commandUi'],
    apply(scope: Context) {
      scope.commandUi.register(entry)
      scope.commandUi.decorate(entry)
    },
  })
  await consumer.await()
  const service = ctx.commandUi
  expect(() => service.register(entry)).toThrow('duplicate contribution')
  expect(() => service.decorate(entry)).toThrow('duplicate decoration')
  const release = other.commandUi.register(entry)
  await consumer.dispose()
  expect(ctx.get('commandUi')).toBeDefined()
  service.register(entry)()
  service.decorate(entry)()
  expect(() => other.commandUi.register(entry)).toThrow('duplicate contribution')
  release()
  other.commandUi.register(entry)()
})
