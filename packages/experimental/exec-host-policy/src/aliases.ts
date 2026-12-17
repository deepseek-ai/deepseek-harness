/** Model-visible names of the local and registered execution hosts. @module */
import type { ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolArgsError, type ToolHostId } from '@deepseek-ai/dsh-tools'
import { holdsMachine, type AllowedHost } from './selection.ts'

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

/** Names of the local machine and of the currently registered execution hosts, read at each call. */
export class ExecHostAliases {
  /**
   * @param execHosts - registry of the non-local execution hosts.
   * @param localAlias - name of the local host.
   */
  constructor(private readonly execHosts: Pick<ExecHostRegistry, 'list'>, readonly localAlias: string) {}

  /**
   * List the registered execution hosts. One whose handle equals the local alias is left out; {@link resolve}
   * reports the conflict.
   * @returns the execution hosts in registration order.
   */
  registered(): readonly (ExecHostAlias & { readonly host: ToolHostId })[] {
    return this.execHosts.list().flatMap(({ handle, displayName }) => handle === this.localAlias
      ? []
      : [{ alias: handle, host: brandString<ToolHostId>(handle), displayName }])
  }

  /**
   * List the machines one Session may use: the local machine and the registered execution hosts its allowed hosts
   * hold. A registered execution host whose handle equals the local alias is left out; {@link resolve} reports the
   * conflict.
   * @param allowed - the machines of the Session.
   * @returns the local host, then the registered execution hosts in registration order, each only when allowed.
   */
  list(allowed: readonly AllowedHost[]): readonly ExecHostAlias[] {
    const local: ExecHostAlias = { alias: this.localAlias, host: undefined, displayName: LOCAL_DISPLAY_NAME }
    return [local, ...this.registered()].filter(({ host }) => holdsMachine(allowed, host))
  }

  /**
   * Find the machine the model named among those its Session may use.
   * @param alias - name the model passed.
   * @param allowed - the machines of the calling Session.
   * @returns the named machine.
   * @throws ToolArgsError when no allowed machine has the name, listing the allowed names.
   * @throws ExecHostAliasConflictError when a registered handle equals the local alias.
   */
  resolve(alias: string, allowed: readonly AllowedHost[]): ExecHostAlias {
    this.assertNoConflict()
    const found = this.list(allowed).find(entry => entry.alias === alias)
    if (found !== undefined) return found
    throw new ToolArgsError([`unknown host ${JSON.stringify(alias)}; available hosts: ${this.names(allowed)}`])
  }

  /**
   * List the names of {@link list} for a diagnostic.
   * @param allowed - the machines of the Session.
   * @returns the quoted names, in list order; `none` when the Session's only hosts are not registered.
   */
  names(allowed: readonly AllowedHost[]): string {
    return this.list(allowed).map(entry => JSON.stringify(entry.alias)).join(', ') || 'none'
  }

  private assertNoConflict(): void {
    if (this.execHosts.list().some(({ handle }) => handle === this.localAlias)) throw new ExecHostAliasConflictError(this.localAlias)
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
