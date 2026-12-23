import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { CONFIG_ENDPOINT } from '../src/config.ts'
import RemoteConfig from '../src/index.ts'
import { load } from 'js-yaml'

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  vi.unstubAllGlobals()
})

async function boot(root: string, endpoint = 'https://example.test/config', withAccount = false) {
  const ctx = new Context()
  contexts.push(ctx)
  const changed = vi.fn<(change: StorageDomain.DomainChanged) => void>()
  ctx.on('domain/changed', changed)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  if (withAccount) ctx.provide('deepseekAccount', { getDeviceIdentity: async () => ({ userId: 'abc' }) })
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
    '  config:', `    endpoint: ${endpoint}`, '',
  ].join('\n'))
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return { ctx, changed }
}

async function bootAndWaitForSave(root: string, revision: string) {
  const { ctx, changed } = await boot(root)
  // Polling current.json can block its replacement on Windows. The domain emits the put after the backend writes it.
  await vi.waitFor(() => {
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({
      domain: 'remote_config', table: 'snapshots', key: 'current', operation: 'put',
    }))
  })
  expect(ctx.remoteConfig.get()).toMatchObject({ source: 'remote', configuration: { revision } })
  return ctx
}

it('loads through YAML, persists to the storage root and restores while offline after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-remote-config-'))
  roots.push(root)
  vi.stubGlobal('fetch', async () => new Response('schema_version: 1\nrevision: loader\nfeatures:\n  recommended_update_channel: develop\n'))
  const first = await bootAndWaitForSave(root, 'loader')
  expect(await readFile(join(root, 'storages/remote_config/snapshots/current.json'), 'utf8')).toContain('loader')
  const observed = vi.fn()
  const unsubscribe = first.remoteConfig.subscribe(observed)
  expect(observed).toHaveBeenCalledWith(first.remoteConfig.get())
  unsubscribe()
  await first.fiber.dispose()
  vi.stubGlobal('fetch', async () => { throw new Error('offline') })
  const { ctx: second } = await boot(root)
  await vi.waitFor(() =>{  expect(second.get('remoteConfig')?.get()).toMatchObject({
    source: 'cache', configuration: { revision: 'loader' }, features: { recommended_update_channel: 'develop' },
  }) })
})

it.each([
  ['truncated JSON', '{', false],
  ['unsupported version', '{"version":99,"record":{}}', false],
  ['invalid configuration', '{"version":1,"record":{}}', true],
] as const)('replaces %s on refresh and restores the replacement offline', async (_case, damaged, backedUp) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-remote-config-'))
  roots.push(root)
  const directory = join(root, 'storages/remote_config/snapshots')
  const file = join(directory, 'current.json')
  await mkdir(directory, { recursive: true })
  await writeFile(file, damaged)
  vi.stubGlobal('fetch', async () => new Response('schema_version: 1\nrevision: recovered\nfeatures: {}'))
  const online = await bootAndWaitForSave(root, 'recovered')
  expect(await readFile(file, 'utf8')).toContain('recovered')
  const backup = (await readdir(directory)).find(name => name.startsWith('current.json.bak.'))
  expect(Boolean(backup)).toBe(backedUp)
  if (backup) expect(await readFile(join(directory, backup), 'utf8')).toBe(damaged)
  await online.fiber.dispose()
  vi.stubGlobal('fetch', async () => { throw new Error('offline') })
  const { ctx: offline } = await boot(root)
  await vi.waitFor(() => { expect(offline.remoteConfig.get()).toMatchObject({ source: 'cache', configuration: { revision: 'recovered' } }) })
})

it.each([false, true])('delivers home identity at the fixed endpoint with account provider: %s', async (withAccount) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-remote-config-'))
  roots.push(root)
  vi.stubEnv('DSH_HOME', root)
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response('schema_version: 1\nrevision: identity\nfeatures: {}'))
  vi.stubGlobal('fetch', fetcher)
  try {
    await boot(root, CONFIG_ENDPOINT, withAccount)
    await vi.waitFor(() => { expect(fetcher).toHaveBeenCalled() })
    const headers = new Headers(fetcher.mock.calls[0]![1].headers)
    expect(headers.get('X-Harness-Anonymous-User-Id')).toBe((await readFile(join(root, '.anonymous-user-id'), 'utf8')).trim())
    expect(headers.has('X-Harness-User-Hash')).toBe(withAccount)
  } finally {
    vi.unstubAllEnvs()
  }
})
