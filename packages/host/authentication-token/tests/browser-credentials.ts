/** Mutable credential records used by the token implementation tests. */
import { CredentialProvider, credentialKey, type CredentialKey, type CredentialRecord, type CredentialRecordEntry } from '@deepseek-ai/dsh-credentials'
import { Context } from '@deepseek-ai/cordis'
import { onTestFinished } from 'vitest'

const signingKey = credentialKey('client-connection', 'browser-session')

export class RecordCredentials extends CredentialProvider {
  private readonly records = new Map<CredentialKey, CredentialRecord>()
  private writes = Promise.resolve()
  constructor() {
    const ctx = new Context()
    super(ctx)
    onTestFinished(() => ctx.fiber.dispose())
  }

  override resolve(): never { throw new Error('Reference resolution is outside this fixture') }
  override describe(): never { throw new Error('Reference description is outside this fixture') }
  override set(): never { throw new Error('Reference writes are outside this fixture') }
  override unset(): never { throw new Error('Reference removal is outside this fixture') }
  override describeRecord(): never { throw new Error('Record description is outside this fixture') }
  override listRecords(): Promise<CredentialRecordEntry[]> {
    return Promise.resolve(Array.from(this.records, ([key, record]) => ({ key, kind: record.kind })))
  }

  get record(): CredentialRecord | undefined { return this.records.get(signingKey) }
  set record(value: CredentialRecord | undefined) {
    if (value) this.records.set(signingKey, value)
    else this.records.delete(signingKey)
  }

  discardWrites = false
  nextWriteError?: Error
  reads = 0
  modifies = 0

  override readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    this.reads += 1
    return Promise.resolve(this.records.get(key))
  }

  override modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    this.modifies += 1
    const saved = this.writes.then(async () => {
      const current = this.records.get(key)
      const next = await mutate(current)
      if (next === undefined) return current
      if (this.discardWrites) return undefined
      if (this.nextWriteError) {
        const error = this.nextWriteError
        delete this.nextWriteError
        throw error
      }
      this.records.set(key, next)
      this.notifyRecordUpdated(key)
      return next
    })
    this.writes = saved.then(() => {}, () => {})
    return saved
  }

  override async deleteRecord(key = signingKey): Promise<void> {
    await this.writes
    if (this.records.delete(key)) this.notifyRecordUpdated(key)
  }
}
