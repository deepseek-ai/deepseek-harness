import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import RemoteConfig from '../src/index.ts'
import { load } from 'js-yaml'

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  vi.unstubAllGlobals()
})

async function boot(root: string) {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, storage: Storage, json: StorageJson, domain: StorageDomain, config: RemoteConfig })
  const shipped = load(await readFile(new URL('../../../../apps/desktop-host/cordis.patch.yml', import.meta.url), 'utf8')) as {
    insert: { id: string; disabled: boolean }[]
  }[]
  const row = shipped.flatMap(patch => patch.insert).find(entry => entry.id === 'remote-config')
  if (!row) throw new Error('Missing Desktop remote-config row')
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    '- name: cordis:storage', '- name: cordis:json', '  config:', `    root: ${JSON.stringify(join(root, 'storages'))}`,
    '- name: cordis:domain', '  config:', '    backend: json', '- name: cordis:config', `  disabled: ${row.disabled}`,
    '  config:', '    endpoint: https://example.test/config', '',
  ].join('\n'))
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

it('loads through YAML, persists to the storage root and restores while offline after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-remote-config-'))
  roots.push(root)
  vi.stubGlobal('fetch', async () => new Response('schema_version: 1\nrevision: loader\nfeatures:\n  recommended_update_channel: develop\n'))
  const first = await boot(root)
  await vi.waitFor(() =>{  expect(first.get('remoteConfig')?.get().source).toBe('remote') })
  await vi.waitFor(async () =>{  expect(await readFile(join(root, 'storages/remote_config.json'), 'utf8')).toContain('loader') })
  const observed = vi.fn()
  const unsubscribe = first.remoteConfig.subscribe(observed)
  expect(observed).toHaveBeenCalledWith(first.remoteConfig.get())
  unsubscribe()
  await first.fiber.dispose()
  vi.stubGlobal('fetch', async () => { throw new Error('offline') })
  const second = await boot(root)
  await vi.waitFor(() =>{  expect(second.get('remoteConfig')?.get()).toMatchObject({
    source: 'cache', configuration: { revision: 'loader' }, features: { recommended_update_channel: 'develop' },
  }) })
})
