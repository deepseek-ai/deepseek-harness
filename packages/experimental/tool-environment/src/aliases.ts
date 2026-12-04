/** Model-visible names of the local and registered environments. @module */
import type { EnvironmentRegistry } from '@deepseek-ai/dsh-environment'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolArgsError, type ToolEnvironmentId } from '@deepseek-ai/dsh-tools'

/** One environment as the model names it. */
export interface EnvironmentAlias {
  /** Name the model passes; a registered environment's handle, or the configured local alias. */
  readonly alias: string
  /** The environment; undefined for the local environment. */
  readonly environment: ToolEnvironmentId | undefined
  /** User-facing name. */
  readonly displayName: string
}

/** Display name of the local environment. */
const LOCAL_DISPLAY_NAME = 'Local machine'

/** A registered environment handle equals the configured local alias. */
export class EnvironmentAliasConflictError extends HarnessError {
  /** @param alias - the conflicting name. */
  constructor(alias: string) {
    super(`environment "${alias}" has the name of the local environment; change the tool-environment localAlias or the environment's handle`, 'ENVIRONMENT_ALIAS_CONFLICT')
    this.name = 'EnvironmentAliasConflictError'
  }
}

/** Names of the local environment and of every currently registered environment, read at each call. */
export class EnvironmentAliases {
  /**
   * @param environments - registry of the non-local environments.
   * @param localAlias - name of the local environment.
   */
  constructor(private readonly environments: Pick<EnvironmentRegistry, 'list'>, readonly localAlias: string) {}

  /**
   * List the selectable environments. A registered environment whose handle equals the local alias is
   * left out; {@link resolve} reports the conflict.
   * @returns the local environment, then the registered environments in registration order.
   */
  list(): readonly EnvironmentAlias[] {
    const registered = this.environments.list().flatMap(({ handle, displayName }) => handle === this.localAlias
      ? []
      : [{ alias: handle, environment: brandString<ToolEnvironmentId>(handle), displayName }])
    return [{ alias: this.localAlias, environment: undefined, displayName: LOCAL_DISPLAY_NAME }, ...registered]
  }

  /**
   * Find the environment the model named.
   * @param alias - name the model passed.
   * @returns the named environment.
   * @throws ToolArgsError when no environment has the name, listing the available names.
   * @throws EnvironmentAliasConflictError when a registered handle equals the local alias.
   */
  resolve(alias: string): EnvironmentAlias {
    const found = this.find(alias)
    if (found !== undefined) return found
    throw new ToolArgsError([`unknown host ${JSON.stringify(alias)}; available hosts: ${this.names()}`])
  }

  /**
   * Find the environment one name selects.
   * @param alias - name the caller passed.
   * @returns the named environment, or undefined when no environment has the name.
   * @throws EnvironmentAliasConflictError when a registered handle equals the local alias.
   */
  find(alias: string): EnvironmentAlias | undefined {
    if (this.environments.list().some(({ handle }) => handle === this.localAlias)) throw new EnvironmentAliasConflictError(this.localAlias)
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
   * Name a non-local environment for the model.
   * @param environment - a non-local environment.
   * @returns its model-visible name and display name; a registered environment that has been removed keeps its handle as both.
   */
  describe(environment: ToolEnvironmentId): EnvironmentAlias {
    const info = this.environments.list().find(entry => entry.handle as string === environment)
    return { alias: environment, environment, displayName: info?.displayName ?? environment }
  }
}
