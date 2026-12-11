/** Model-visible names of the local and registered execution hosts. @module */
import type { ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolArgsError, type ToolHostId } from '@deepseek-ai/dsh-tools'

/** One execution host as the model names it. */
export interface ExecHostAlias {
  /** Name the model passes; a registered execution host's handle, or the configured local alias. */
  readonly alias: string
  /** The execution host; undefined for the local machine. */
  readonly host: ToolHostId | undefined
  /** User-facing name. */
  readonly displayName: string
}

/** Display name of the local machine. */
const LOCAL_DISPLAY_NAME = 'Local machine'

/** A registered execution host handle equals the configured local alias. */
export class ExecHostAliasConflictError extends HarnessError {
  /** @param alias - the conflicting name. */
  constructor(alias: string) {
    super(`execution host "${alias}" has the name of the local host; change the exec-host-policy localAlias or the execution host's handle`, 'EXEC_HOST_ALIAS_CONFLICT')
    this.name = 'ExecHostAliasConflictError'
  }
}

/** Names of the local machine and of every currently registered execution host, read at each call. */
export class ExecHostAliases {
  /**
   * @param execHosts - registry of the non-local execution hosts.
   * @param localAlias - name of the local host.
   */
  constructor(private readonly execHosts: Pick<ExecHostRegistry, 'list'>, readonly localAlias: string) {}

  /**
   * List the selectable execution hosts. A registered execution host whose handle equals the local alias is
   * left out; {@link resolve} reports the conflict.
   * @returns the local host, then the registered execution hosts in registration order.
   */
  list(): readonly ExecHostAlias[] {
    const registered = this.execHosts.list().flatMap(({ handle, displayName }) => handle === this.localAlias
      ? []
      : [{ alias: handle, host: brandString<ToolHostId>(handle), displayName }])
    return [{ alias: this.localAlias, host: undefined, displayName: LOCAL_DISPLAY_NAME }, ...registered]
  }

  /**
   * Find the execution host the model named.
   * @param alias - name the model passed.
   * @returns the named execution host.
   * @throws ToolArgsError when no execution host has the name, listing the available names.
   * @throws ExecHostAliasConflictError when a registered handle equals the local alias.
   */
  resolve(alias: string): ExecHostAlias {
    const found = this.find(alias)
    if (found !== undefined) return found
    throw new ToolArgsError([`unknown host ${JSON.stringify(alias)}; available hosts: ${this.names()}`])
  }

  /**
   * Find the execution host one name selects.
   * @param alias - name the caller passed.
   * @returns the named execution host, or undefined when no execution host has the name.
   * @throws ExecHostAliasConflictError when a registered handle equals the local alias.
   */
  find(alias: string): ExecHostAlias | undefined {
    if (this.execHosts.list().some(({ handle }) => handle === this.localAlias)) throw new ExecHostAliasConflictError(this.localAlias)
    return this.list().find(entry => entry.alias === alias)
  }

  /**
   * List the selectable names for a diagnostic.
   * @returns the quoted names, in list order.
   */
  names(): string {
    return this.list().map(entry => JSON.stringify(entry.alias)).join(', ')
  }

  /**
   * Name a non-local execution host for the model.
   * @param host - a non-local execution host.
   * @returns its model-visible name and display name; a registered execution host that has been removed keeps its handle as both.
   */
  describe(host: ToolHostId): ExecHostAlias {
    const info = this.execHosts.list().find(entry => entry.handle as string === host)
    return { alias: host, host, displayName: info?.displayName ?? host }
  }
}
