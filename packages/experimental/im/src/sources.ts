/**
 * Admission rules of the host (`ctx.im.sources`): the configured `sources`, then the rules plugins provide at run time.
 *
 * Contract:
 * - **Order.** {@link ImSourceRegistry.list} returns configured rules in configuration order, then provided rules in
 *   the order they were provided; the first matching rule admits a chat.
 * - **Identity.** Ids are unique across both kinds; a configured duplicate fails construction and a provided one throws.
 * - **Resolution.** A provided rule is resolved with the schema of a configured `sources` entry, so both carry the same
 *   defaults. Its dispatcher is validated by the `validate` callback before the rule becomes visible.
 * - **Start-up wait.** {@link ImSourceRegistry.waiting} is true from construction until `sourceWaitMs` after
 *   {@link ImSourceRegistry.start}; the intake keeps a message of an unknown source pending while it is true.
 * - **Change.** `changed` runs after every provide and withdrawal, so pending messages of the rule are dispatched.
 */
import type { ImConfig, ImSourceConfig, ImSourceInput, ImSources } from './api.ts'
import { SourceConfig } from './config.ts'
import { ImError } from './error.ts'

/** What the registry calls back into the host for. */
export interface ImSourceRegistryHost {
  /** Validate one rule before it becomes visible; throws to refuse it. */
  validate(source: ImSourceConfig): void
  /** A provided rule was added or withdrawn. */
  changed(source: ImSourceConfig, present: boolean): void
}

/** The configured and provided admission rules. */
export class ImSourceRegistry implements ImSources {
  private readonly configured: ImSourceConfig[]
  private readonly provided = new Map<string, ImSourceConfig>()
  private waitUntil = Number.POSITIVE_INFINITY

  /**
   * @param config - the resolved host configuration; its `sources` are the configured rules.
   * @param host - validation and change callbacks.
   * @throws ImError `configuration` when a configured rule has an empty id or bot, or a duplicate id.
   */
  constructor(private readonly config: ImConfig, private readonly host: ImSourceRegistryHost) {
    const seen = new Set<string>()
    for (const source of config.sources) {
      checkIdentity(source, seen.has(source.id))
      host.validate(source)
      seen.add(source.id)
    }
    this.configured = config.sources
  }

  /**
   * Begin the start-up wait for rules that are not provided yet.
   * @param now - the start time, ms since the epoch.
   */
  start(now: number): void {
    this.waitUntil = now + this.config.sourceWaitMs
  }

  /**
   * Whether a pending message of an unknown source still waits for its rule.
   * @param now - the current time, ms since the epoch.
   * @returns true before {@link start} and until `sourceWaitMs` after it.
   */
  waiting(now: number): boolean {
    return now < this.waitUntil
  }

  provide(source: ImSourceInput): () => void {
    const resolved: ImSourceConfig = SourceConfig(source)
    return this.add(resolved)
  }

  /** Register one resolved rule; the returned function withdraws it once. */
  private add(source: ImSourceConfig): () => void {
    checkIdentity(source, this.get(source.id) !== undefined)
    this.host.validate(source)
    this.provided.set(source.id, source)
    this.host.changed(source, true)
    let withdrawn = false
    return () => {
      if (withdrawn) return
      withdrawn = true
      this.provided.delete(source.id)
      this.host.changed(source, false)
    }
  }

  get(id: string): ImSourceConfig | undefined {
    return this.configured.find(source => source.id === id) ?? this.provided.get(id)
  }

  list(): ImSourceConfig[] {
    return [...this.configured, ...this.provided.values()]
  }
}

/** Refuse a rule with an empty id or bot, or an id another rule already carries. */
function checkIdentity(source: ImSourceConfig, duplicate: boolean): void {
  if (!source.id.trim() || !source.bot.trim() || duplicate) {
    throw new ImError('configuration', `IM sources require unique nonempty ids and a nonempty bot id (source ${JSON.stringify(source.id)}).`)
  }
}
