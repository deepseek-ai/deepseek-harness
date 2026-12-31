/** Chromium acceptance of the shipped Web profile's actual Client plugin and module registries. */

import { FiberState } from '@deepseek-ai/cordis'
import type { Context, Component, ComponentRegistry } from '@deepseek-ai/cordis'
import type { ClientModuleLoader, ClientModuleLoaderTarget } from '@deepseek-ai/dsh-client-modules/client'
import { chromium } from 'playwright'
import { hasExperimentalPackageReference } from '../../../scripts/experimental-package-policy.ts'
import { expect, it } from 'vitest'
import { withDefaultWeb } from '../../cli/tests/profiles/web/tests/default-web-process.ts'
import { newEnglishPage } from './support.ts'

interface ClientObservation {
  ctx?: Context
  modules?: ClientModuleLoader
}

async function readClientRoster() {
  const observation = Reflect.get(globalThis, '__dshIsolationObservation') as ClientObservation
  const { ctx, modules } = observation
  if (ctx === undefined || modules === undefined) throw new Error('Real Client registry was not observed')
  await ctx.loader.await()
  const components = ctx[Symbol.for('cordis.components') as typeof Context.components]
  const callbacks = new Map<object, string[]>()
  for (const [id, record] of modules.loadCache) {
    if (typeof record.exports !== 'object' || record.exports === null) continue
    for (const value of Object.values(record.exports)) {
      if (typeof value !== 'function' && (typeof value !== 'object' || value === null)) continue
      const callback = components.resolve(value as Component)
      if (callback !== undefined) callbacks.set(callback, [...callbacks.get(callback) ?? [], id])
    }
  }
  return {
    entries: [...ctx.loader.entries()].map(entry => ({ name: entry.options.name, state: entry.fiber?.state })),
    plugins: [...components.values()].flatMap(runtime => [...runtime.fibers].map(fiber => ({
      name: runtime.name ?? runtime.callback.name,
      owner: fiber.entry?.options.name,
      state: fiber.state,
      modules: callbacks.get(runtime.callback) ?? [],
    }))),
    modules: [...modules.loadCache].flatMap(([id, record]) => [id, ...record.edges]),
  }
}

function experimentalClientReferences(roster: Awaited<ReturnType<typeof readClientRoster>>): string[] {
  return [
    ...roster.entries.map(entry => entry.name),
    ...roster.plugins.flatMap(plugin => [plugin.owner ?? '', ...plugin.modules]),
    ...roster.modules,
  ].filter(hasExperimentalPackageReference)
}

it('activates the actual default Client registry without experimental packages', async (test) => {
  await withDefaultWeb(test, async ({ url, request }) => {
    const browser = await chromium.launch({ timeout: test.task.timeout })
    test.onTestFinished(async () => { await browser.close() })
    try {
      const page = await newEnglishPage(browser)
      page.setDefaultTimeout(test.task.timeout)
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(() => {
        const observation: ClientObservation = {}
        Reflect.set(globalThis, '__dshIsolationObservation', observation)
        Object.defineProperty(globalThis, '__ModuleLoader__', {
          configurable: true,
          set(target: ClientModuleLoaderTarget) {
            Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, writable: true, value: target })
            const create = target.create.bind(target)
            target.create = function (options) {
              const cordis = options.staticModules.find(module => module.id === '@deepseek-ai/cordis')
              if (cordis === undefined) throw new Error('Cordis platform module is missing from the static seed')
              const forbidRequire = (specifier: string): never => {
                throw new Error(`Cordis platform adapter unexpectedly requested ${specifier}`)
              }
              const require: Parameters<typeof cordis.factory>[0] = Object.assign(forbidRequire, {
                async: async (specifier: string): Promise<never> => forbidRequire(specifier),
                asset: forbidRequire,
              })
              const Registry = cordis.factory(require).ComponentRegistry
              if (typeof Registry !== 'function') throw new Error('Cordis platform adapter did not export ComponentRegistry')
              const prototype = (Registry as typeof ComponentRegistry).prototype
              // eslint-disable-next-line @typescript-eslint/unbound-method -- apply() preserves the runtime registry receiver.
              const use = prototype.use
              // Capture the first real root and immediately restore the registry method.
              prototype.use = function (...args: Parameters<ComponentRegistry['use']>) {
                prototype.use = use
                // This init script runs in the page, where the test's `Context` import is unavailable.
                observation.ctx = this.ctx[Symbol.for('cordis.root') as typeof Context.root]
                return use.apply(this, args)
              }
              try {
                const modules = create(options)
                observation.modules = modules
                return modules
              } catch (error) {
                prototype.use = use
                throw error
              }
            }
          },
        })
      })
      const navigation = await page.goto(url)
      expect(navigation?.status()).toBe(200)
      await page.getByRole('tree', { name: 'Sessions' }).waitFor({ state: 'visible' })
      const roster = await page.evaluate(readClientRoster)
      const host = await request('roster')
      expect(roster.entries.map(entry => entry.name).sort()).toEqual(host.client.entries.map(entry => entry.id).sort())
      expect(roster.entries.every(entry => entry.state === FiberState.ACTIVE)).toBe(true)
      expect(roster.plugins.length).toBeGreaterThan(roster.entries.length)
      expect(roster.plugins.some(plugin => plugin.modules.includes('@deepseek-ai/dsh-client-ui-layout'))).toBe(true)
      expect(experimentalClientReferences(roster)).toEqual([])
      const contaminatedHost = await request('mount-experimental-entry')
      const experimentalName = '@deepseek-ai/dsh-experimental-client-ui-voice-input'
      expect(contaminatedHost.client.entries.map(entry => entry.id)).toContain(experimentalName)
      await page.reload()
      await expect.poll(async () => {
        const current = await page.evaluate(readClientRoster)
        return current.entries.some(entry => entry.name === experimentalName && entry.state === FiberState.ACTIVE)
      }, { timeout: test.task.timeout }).toBe(true)
      const contaminated = await page.evaluate(readClientRoster)
      expect(contaminated.plugins.some(plugin => plugin.modules.includes(experimentalName)
        && plugin.state === FiberState.ACTIVE)).toBe(true)
      expect(experimentalClientReferences(contaminated)).toContain(experimentalName)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
