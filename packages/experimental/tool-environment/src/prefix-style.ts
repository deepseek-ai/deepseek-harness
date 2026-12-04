/** Prefix style: each environment receives a copy of every bound entry under a prefixed name. @module */
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { RUN_CODE_NAME, ToolCompositionError, type ToolDefinition, type ToolEnvironmentId } from '@deepseek-ai/dsh-tools'
import type { EnvironmentAliases } from './aliases.ts'
import { copyDefinition, type EnvironmentStyle, type TargetIn, type ToolView } from './style.ts'

/** Options of the prefix style. */
export interface PrefixStyleOptions {
  /** Text between the environment name and the tool name. */
  readonly separator: string
}

/** Longest tool name that model APIs accept. */
const MAX_TOOL_NAME_LENGTH = 64

/** One non-local environment with its name prefix. */
interface PrefixedEnvironment {
  readonly environment: ToolEnvironmentId
  readonly prefix: string
}

/**
 * Keeps every entry under its own name in the local environment, and adds, for each registered environment
 * and each entry that declares `environment: 'bound'`, an entry named `<environment><separator><tool>`
 * that runs in that environment. The environment name is its handle with every character outside
 * `[a-zA-Z0-9_-]` replaced by `_`. Queries throw `ToolCompositionError` when two environments receive
 * the same name, when a prefixed name exceeds 64 characters, when a prefixed name equals another entry's name,
 * or when the root includes a PTC program entry, whose role a prefixed name would lose.
 */
export class PrefixStyle implements EnvironmentStyle {
  /** One prefixed copy per inner definition and environment, so repeated queries return the same entry object. */
  private readonly prefixed = new WeakMap<ToolDefinition, Map<ToolEnvironmentId, ToolDefinition>>()

  /**
   * @param aliases - the registered environments.
   * @param options - separator of the prefixed names.
   * @param target - the target of a call to a named environment.
   */
  constructor(
    private readonly aliases: EnvironmentAliases, private readonly options: PrefixStyleOptions, private readonly target: TargetIn,
  ) {}

  rewrite(root: ToolView): ToolView {
    return {
      get: (name, scope) => this.get(root, name, scope),
      getAll: (scope) => {
        const entries = root.getAll(scope)
        if (entries.some(definition => definition.name === RUN_CODE_NAME)) throw programEntry()
        const names = new Set(entries.map(definition => definition.name))
        const bound = entries.filter(definition => definition.environment === 'bound')
        const offered = this.environments().flatMap(target => bound.map(definition => this.offer(definition, target)))
        for (const definition of offered) {
          if (names.has(definition.name)) throw collision(definition.name)
          names.add(definition.name)
        }
        return [...entries, ...offered]
      },
    }
  }

  private get(root: ToolView, name: string, scope: ScopeKey | undefined): ToolDefinition | undefined {
    const matches = this.environments().flatMap((target) => {
      if (!name.startsWith(target.prefix)) return []
      const definition = root.get(name.slice(target.prefix.length), scope)
      return definition?.environment === 'bound' ? [this.offer(definition, target)] : []
    })
    const unprefixed = root.get(name, scope)
    if (matches.length + (unprefixed === undefined ? 0 : 1) > 1) throw collision(name)
    return unprefixed ?? matches[0]
  }

  /**
   * @returns the registered environments with their prefixes.
   * @throws ToolCompositionError when two environments receive the same name.
   */
  private environments(): PrefixedEnvironment[] {
    const seen = new Map<string, ToolEnvironmentId>()
    return this.aliases.list().flatMap(({ environment }) => {
      if (environment === undefined) return []
      const alias = environment.replaceAll(/[^a-zA-Z0-9_-]/gu, '_')
      const other = seen.get(alias)
      if (other !== undefined) {
        throw new ToolCompositionError(`environments "${other}" and "${environment}" both name their tools "${alias}${this.options.separator}<tool>"; change one environment's handle`)
      }
      seen.set(alias, environment)
      return [{ environment, prefix: `${alias}${this.options.separator}` }]
    })
  }

  /**
   * @throws ToolCompositionError when the prefixed name exceeds the length model APIs accept.
   */
  private offer(definition: ToolDefinition, { environment, prefix }: PrefixedEnvironment): ToolDefinition {
    let copies = this.prefixed.get(definition)
    if (copies === undefined) {
      copies = new Map()
      this.prefixed.set(definition, copies)
    }
    let copy = copies.get(environment)
    if (copy === undefined) {
      if (definition.name === RUN_CODE_NAME) throw programEntry()
      const name = `${prefix}${definition.name}`
      if (name.length > MAX_TOOL_NAME_LENGTH) {
        throw new ToolCompositionError(`tool name "${name}" for environment "${environment}" exceeds ${MAX_TOOL_NAME_LENGTH} characters; shorten the environment's handle or the tool-environment separator`)
      }
      copy = copyDefinition(definition, { name, resolveEnvironment: (_args, exec) => this.target(exec, environment) })
      Object.defineProperty(copy, 'description', {
        get: () => `Runs on host ${JSON.stringify(environment)}. ${definition.description}`,
        enumerable: true,
        configurable: true,
      })
      copies.set(environment, copy)
    }
    return copy
  }
}

/** A PTC root's program entry would lose its role under a prefixed name. */
function programEntry(): ToolCompositionError {
  return new ToolCompositionError(`the prefix style cannot offer the PTC program entry "${RUN_CODE_NAME}" under prefixed names; use the switch or parameter style with a PTC root`)
}

/** Two entries have one name. */
function collision(name: string): ToolCompositionError {
  return new ToolCompositionError(`tool name "${name}" names more than one tool once environment names prefix tool names; change an environment's handle or the tool-environment separator`)
}
