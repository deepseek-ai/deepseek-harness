/** Vendor HMR re-registration and rollback with live Core fiber sets. */
import { Context, type Component } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import { expect, it, onTestFinished } from 'vitest'

// Avoid merging vendor HMR's Context.hmr declaration with DSH HMR's.
const vendorHmr: string = '@deepseek-ai/cordis-plugin-hmr'

async function setup(replacements: object[]) {
  const ctx = new Context()
  ctx.baseUrl = new URL('./', import.meta.url).href
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.use(Loader)
  await ctx.use(Timer)
  const originals = replacements.map(() => () => {})
  const urls = originals.map((_, index) => new URL(`plugin-${index}.js`, ctx.baseUrl).href)
  // Isolate module resolution and cache eviction from Node's process-wide loader.
  const loadCache = new Map(urls.map((url, index) => [url, {
    url, linked: Promise.resolve([]), module: { getNamespace: () => originals[index] },
  }]))
  Object.assign(ctx.loader, { internal: {
    version: 'v1', loadCache,
    resolve: async (url: string) => ({ url }),
    import: async (url: string) => loadCache.get(url)?.module.getNamespace() ?? replacements[urls.indexOf(url)],
  } })
  const entries = []
  for (const [index, name] of [urls[0]!, ...urls].entries()) {
    const id = await ctx.loader.create({ name, config: { index } })
    entries.push(ctx.loader.resolve(id))
  }
  await ctx.loader.await()
  const { default: Hmr } = await import(vendorHmr) as { default: Component }
  await ctx.use(Hmr, { root: [], ignored: [], debounce: 0 })
  const hmr = ctx.get('hmr') as object
  const stashed = Reflect.get(hmr, 'stashed') as Set<string>
  const partialReload = Reflect.get(hmr, 'partialReload') as () => Promise<void>
  for (const url of urls) stashed.add(url)
  return { ctx, originals, entries, reload: () => partialReload.call(hmr) }
}

it('replaces every entry sharing a runtime with its own raw config', async () => {
  const replacement = () => {}
  const { ctx, originals, entries, reload } = await setup([replacement])
  await reload()
  expect(ctx[Context.components].has(originals[0]!)).toBe(false)
  expect(ctx[Context.components].get(replacement)?.fibers.size).toBe(2)
  for (const [index, entry] of entries.entries()) {
    expect(entry.fiber?.runtime?.callback).toBe(replacement)
    expect(entry.fiber?.rawConfig).toEqual({ index })
  }
})

it('restores only attempted plugins when the second replacement is invalid', async () => {
  const replacement = () => {}
  const { ctx, originals, entries, reload } = await setup([replacement, {}, () => {}])
  const untouched = entries[3]!.fiber
  await reload()
  expect(ctx[Context.components].has(replacement)).toBe(false)
  expect(originals.map(plugin => ctx[Context.components].get(plugin)?.fibers.size)).toEqual([2, 1, 1])
  expect(entries[3]!.fiber).toBe(untouched)
  for (const entry of entries) expect(entry.fiber?.isDisposed).toBe(false)
})
