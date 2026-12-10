import type { Context } from '@deepseek-ai/cordis'
import type { CredentialKey, CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'

/** Mutable credential-record double for Connection authentication tests. */
export class RecordCredentials {
  private readonly records = new Map<CredentialKey, CredentialRecord>()
  private writes = Promise.resolve()

  readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return Promise.resolve(this.records.get(key))
  }

  modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const write = this.writes.then(async () => {
      const current = this.records.get(key)
      const next = await mutate(current)
      if (next === undefined) return current
      this.records.set(key, next)
      return next
    })
    this.writes = write.then(() => {}, () => {})
    return write
  }

  async deleteRecord(key: CredentialKey): Promise<void> {
    await this.writes
    this.records.delete(key)
  }
}

/** Provide the record operations Connection needs during authentication setup. */
export function provideBrowserCredentials(ctx: Context): void {
  ctx.provide('credentials', new RecordCredentials() as unknown as CredentialProvider)
}
