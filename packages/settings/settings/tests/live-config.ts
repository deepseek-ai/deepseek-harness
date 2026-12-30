/** Test fixtures using the same Loader updates as profile reconciliation. */
import { Context, type Fiber, type FiberState, type Component } from '@deepseek-ai/cordis'
import { expect, vi } from 'vitest'
import Loader from '@deepseek-ai/cordis-plugin-loader'

function merge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const result = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    const before = result[key]
    result[key] = before && typeof before === 'object' && !Array.isArray(before)
      && value && typeof value === 'object' && !Array.isArray(value)
      ? merge(before as Record<string, unknown>, value as Record<string, unknown>) : value
  }
  return result
}

/** Mount a consumer behind Loader and edit its raw configuration. */
export async function liveConfig(ctx: Context, plugin: Component, initial: object = {}) {
  if (ctx.get('loader') === undefined) {
    await ctx.use(Loader)
  }
  const name = `live-${Object.keys(ctx.loader.builtins).length}`
  ctx.loader.builtins[name] = plugin
  const options = { id: plugin.name ?? name, name: `cordis:${name}`, config: initial }
  const id = await ctx.loader.create(options)
  const entry = ctx.loader.resolve(id)
  await entry.fiber!
  const replace = async (next: Record<string, unknown>) => {
    const fiber = entry.fiber!
    fiber.resolveConfig(next)
    await entry.update({ config: next })
    await entry.fiber!
    ctx.emit('app-boot/config-reload')
  }
  const transitions: FiberState[] = []
  // `entry.fiber` is a proxy; the event carries the Fiber itself.
  ctx.on('internal/status', (fiber) => { if (fiber === entry.fiber?.ctx.fiber) transitions.push(fiber.state) })
  return {
    entry,
    fiber: entry.fiber!,
    /** Lifecycle states entered after the mount. A remount keeps the same Fiber, so this list shows one and `entry.fiber` does not. */
    transitions,
    update: (patch: Record<string, unknown>) => replace(merge(entry.options.config as Record<string, unknown>, patch)),
    replace,
  }
}

/** Assert a plugin keeps its own fiber off the generated pages while Settings is mounted and withdraws on disposal.
 * @param mount Starts the plugin under test in the supplied context and returns its fiber, or a promise for it
 *   wrapped in `{ fiber }` after mounting dependencies first, because a promise would adopt a bare fiber.
 */
export async function omitsGeneratedPage(mount: (ctx: Context) => Fiber | Promise<{ fiber: Fiber }>): Promise<void> {
  const ctx = new Context()
  const release = vi.fn()
  const configure = vi.fn(() => release)
  ctx.provide('settings', { configure } as never)
  const mounted = mount(ctx)
  const fiber = mounted instanceof Promise ? (await mounted).fiber : mounted
  await fiber
  await ctx.fiber
  expect(configure).toHaveBeenCalledOnce()
  const [policy, owner] = configure.mock.calls[0] as unknown[]
  expect(policy).toEqual({ auto: false })
  // Identity only: printing a Fiber walks Context proxies.
  expect(Object.is(owner, fiber)).toBe(true)
  await fiber.dispose()
  expect(release).toHaveBeenCalledOnce()
}
