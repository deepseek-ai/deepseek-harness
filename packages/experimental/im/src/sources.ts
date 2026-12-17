/**
 * Admits chats by the first matching source in registration order. Validate before publication and
 * reconsider pending messages after the turn so a same-turn replacement has taken effect.
 * @see [Sources and admission](../README.md#sources-and-admission)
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

/** The provided admission rules. */
export class ImSourceRegistry implements ImSources {
  private readonly provided = new Map<string, ImSourceConfig>()
  private waitUntil = Number.POSITIVE_INFINITY

  /**
   * @param config - the resolved host configuration; its `sourceWaitMs` bounds the start-up wait.
   * @param host - validation and change callbacks.
   */
  constructor(private readonly config: Pick<ImConfig, 'sourceWaitMs'>, private readonly host: ImSourceRegistryHost) {}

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

  /**
   * Add one admission rule until the returned function withdraws it.
   * @param input - the rule; omitted fields take the schema defaults of `SourceConfig`.
   * @returns the function that withdraws the rule; calling it again does nothing.
   * @throws ImError `configuration` for an empty id or bot, a duplicate id, or a dispatcher with a relative `cwd`.
   */
  provide(input: ImSourceInput): () => void {
    const source: ImSourceConfig = SourceConfig(input)
    checkIdentity(source, this.provided.has(source.id))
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

  /**
   * Validate one rule as {@link ImSourceRegistry.provide} would, without adding it; duplicate ids are not checked.
   * @param input - the rule.
   * @throws ImError `configuration` for an empty id or bot, or a dispatcher with a relative `cwd`.
   */
  check(input: ImSourceInput): void {
    const source: ImSourceConfig = SourceConfig(input)
    checkIdentity(source, false)
    this.host.validate(source)
  }

  get(id: string): ImSourceConfig | undefined {
    return this.provided.get(id)
  }

  list(): ImSourceConfig[] {
    return [...this.provided.values()]
  }
}

/** Refuse a rule with an empty id or bot, or an id another rule already carries. */
function checkIdentity(source: ImSourceConfig, duplicate: boolean): void {
  if (!source.id.trim() || !source.bot.trim() || duplicate) {
    throw new ImError('configuration', `IM sources require unique nonempty ids and a nonempty bot id (source ${JSON.stringify(source.id)}).`)
  }
}
