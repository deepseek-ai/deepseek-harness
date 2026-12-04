import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DomainCache, cacheSpec } from '../src/cache.ts'
import { configurationSchema } from '../src/protocol.ts'

it('releases a failed domain before reopening and persisting again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-cache-'))
  const ctx = new Context()
  const backend = new JsonStorageBackend(root)
  await ctx.plugin(Storage)
  const unregister = ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  const domain = await facility.open(cacheSpec)
  const open = vi.spyOn(facility, 'open').mockResolvedValueOnce(domain)
  const write = vi.spyOn(domain.table('snapshots'), 'put').mockRejectedValueOnce(new Error('write failure'))
  const cache = new DomainCache(facility)
  const entry = { endpoint: 'https://example.test/', fetchedAt: 1,
    configuration: configurationSchema.parse({ schema_version: 1, revision: 'test', features: {} }) }
  try {
    await expect(cache.save(entry)).rejects.toThrow('write failure')
    write.mockRestore()
    await cache.save(entry)
    expect(open).toHaveBeenCalledTimes(2)
    expect(await cache.load()).toEqual(entry)
  } finally {
    await cache.close()
    await facility.closeAll()
    unregister()
    await backend.close()
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
