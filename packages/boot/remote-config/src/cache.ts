/** Versioned singleton cache using the shared storage domain service. */
import { z } from 'zod'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { configurationSchema } from './protocol.ts'

const entrySchema = z.object({
  endpoint: z.string(),
  fetchedAt: z.number().int().nonnegative(),
  configuration: configurationSchema,
}).readonly()
/** Cache data is scoped to the exact configured endpoint. */
export type CacheEntry = z.infer<typeof entrySchema>
/** Local format version is independent of the server's schema_version. */
export const cacheSpec = defineDomain({
  name: 'remote_config', version: 1,
  layout: 'per-record', invalidRecords: 'backup-and-skip',
  tables: { snapshots: domainTable<'current', CacheEntry>(entrySchema) },
})

/** Minimal cache operations consumed by the retrieval controller. */
export interface ConfigCache {
  /**
   * Read the persisted snapshot once at startup.
   * @returns Absent before the first successful save.
   */
  load(): Promise<CacheEntry | undefined>
  /**
   * Persist a validated snapshot.
   * @param entry Configuration and retrieval metadata.
   */
  save(entry: CacheEntry): Promise<void>
  /** Release owned resources after pending requests settle. */
  close(): Promise<void>
}

/** Shared storage adapter; a failed write discards its handle before any retry. */
export class DomainCache implements ConfigCache {
  private domain: Domain<typeof cacheSpec> | undefined
  constructor(private readonly facility: Pick<DomainFacility, 'open'>) {}

  private async open(): Promise<Domain<typeof cacheSpec>> {
    return this.domain ??= await this.facility.open(cacheSpec)
  }

  async load(): Promise<CacheEntry | undefined> { return (await this.open()).table('snapshots').get('current') }

  async save(entry: CacheEntry): Promise<void> {
    const domain = await this.open()
    try { await domain.table('snapshots').put('current', entry) }
    catch (error) {
      await this.close()
      throw error
    }
  }

  async close(): Promise<void> {
    const domain = this.domain
    this.domain = undefined
    await domain?.close()
  }
}
