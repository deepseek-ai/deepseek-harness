/** Runtime evidence collected from the real Web process for default-product isolation. */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context, Component } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { WebBootGraph } from '@deepseek-ai/dsh-client-modules/client'
import type {} from '@deepseek-ai/dsh-client-modules'
import type {} from '@deepseek-ai/dsh-typert-registry'

/** Observed Loader entries, registered plugins, loaded modules, Remote endpoints, and delivered Client entries. */
export interface RuntimeRoster {
  entries: Array<{ id: string; name: string; state: number | undefined }>
  plugins: Array<{ name: string; owner: string | undefined; state: number; modules: string[] }>
  modules: string[]
  hostRemoteEndpoints: string[]
  client: WebBootGraph
}

/**
 * Find a loaded file's npm package without importing additional application code.
 * @param url - file module URL from the running process.
 * @returns owning npm package name, if the module belongs to a package.
 */
export function modulePackage(url: string): string | undefined {
  if (!url.startsWith('file:')) return undefined
  let directory = dirname(fileURLToPath(url))
  for (;;) {
    const manifest = join(directory, 'package.json')
    if (existsSync(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }
      return parsed.name
    }
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

/**
 * Collect the settled Web process's Loader entries, registries, loaded modules, and Client graph.
 * @param ctx - observer context inside the shipped Web profile.
 * @returns independently inspectable runtime records; unavailable module introspection fails the smoke.
 */
export function runtimeRoster(ctx: Context): RuntimeRoster {
  const internal = ctx.loader.internal
  if (!internal) throw new Error('Web isolation smoke requires Node module-cache introspection')
  const modules = new Set<string>([...internal.loadCache.keys()])
  const callbacks = new Map<object, string[]>()
  for (const [url, records] of internal.loadCache) {
    for (const job of Object.values(records)) {
      if (!job?.module) continue
      const namespace: unknown = job.module.getNamespace()
      if (typeof namespace !== 'object' || namespace === null) continue
      for (const value of Object.values(namespace)) {
        if (typeof value !== 'function' && (typeof value !== 'object' || value === null)) continue
        const callback = ctx[Symbol.for('cordis.components') as typeof Context.components].resolve(value as Component)
        if (callback === undefined) continue
        const urls = callbacks.get(callback) ?? []
        if (!urls.includes(url)) urls.push(url)
        callbacks.set(callback, urls)
      }
    }
  }
  for (const path of Object.keys(createRequire(import.meta.url).cache)) modules.add(pathToFileURL(path).href)
  return {
    entries: [...ctx.loader.entries()].map(entry => ({ id: entry.id, name: entry.options.name, state: entry.fiber?.state })),
    plugins: [...ctx[Symbol.for('cordis.components') as typeof Context.components].values()].flatMap(runtime => [...runtime.fibers].map(fiber => ({
      name: runtime.name ?? runtime.callback.name,
      owner: fiber.entry?.options.name,
      state: fiber.state,
      modules: callbacks.get(runtime.callback) ?? [],
    }))),
    modules: [...modules].sort(),
    hostRemoteEndpoints: ctx.typert.local.list().map(({ namespace, method }) => `${namespace}/${method}`).sort(),
    client: ctx.clientModules.graph(),
  }
}
