/** Prefix style: each execution host receives a copy of every bound entry under a prefixed name. @module */
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { RUN_CODE_NAME, ToolCompositionError, type ToolDefinition, type ToolHostId } from '@deepseek-ai/dsh-tools'
import type { ExecHostAliases } from './aliases.ts'
import { holdsMachine, type AllowedHost } from './selection.ts'
import { copyDefinition, EntryStyle, hostNotAllowed, type AllowedOf, type ExecHostStyle, type TargetIn, type ToolView } from './style.ts'

/** Options of the prefix style. */
export interface PrefixStyleOptions {
  /** Text between the execution host name and the tool name. */
  readonly separator: string
}

/** Longest tool name that model APIs accept. */
const MAX_TOOL_NAME_LENGTH = 64

/** One non-local execution host with its name prefix. */
interface PrefixedHost {
  readonly host: ToolHostId
  readonly prefix: string
}

/**
 * The machines the Agent of one viewing scope may use.
 * @param scope - the viewing scope.
 * @returns the allowed hosts of the scope's Session; the local machine alone for a scope that is no live Agent.
 */
export type AllowedIn = (scope: ScopeKey | undefined) => readonly AllowedHost[]

/**
 * Binds the calls of the unprefixed entries to the local machine, which their Session must be allowed to use. The
 * refusal points to a prefixed name only for an entry that has prefixed copies.
 */
class LocalEntries extends EntryStyle {
  /**
   * @param aliases - names of the machines.
   * @param allowed - the machines a call under an unprefixed name may run on.
   */
  constructor(private readonly aliases: ExecHostAliases, private readonly allowed: AllowedOf) {
    super()
  }

  protected derive(definition: ToolDefinition): ToolDefinition {
    const advice = definition.host === 'bound' ? 'Call the tool under the name that starts with an allowed host.' : ''
    return this.bound(definition, (_args, exec) => {
      const allowed = this.allowed(exec)
      if (holdsMachine(allowed, undefined)) return undefined
      throw hostNotAllowed(this.aliases, allowed, undefined, advice)
    })
  }
}

/**
 * Keeps every entry under its own name on the local host, and adds, for each registered execution host and each
 * entry that declares `host: 'bound'`, an entry named `<host><separator><tool>` that runs on that host; a query
 * returns the copies of the execution hosts the viewing Agent's Session may use. A call runs only on a machine its
 * Session may use. The host name is its handle with every character outside `[a-zA-Z0-9_-]` replaced by `_`.
 * Queries throw `ToolCompositionError` when two execution hosts receive the same name, when a prefixed name exceeds
 * 64 characters, when a prefixed name equals another entry's name, or when the root includes a PTC program entry,
 * whose role a prefixed name would lose; the first three hold for every registered execution host, also one no
 * Session may use.
 */
export class PrefixStyle implements ExecHostStyle {
  /** One prefixed copy per inner definition and execution host, so repeated queries return the same entry object. */
  private readonly prefixed = new WeakMap<ToolDefinition, Map<ToolHostId, ToolDefinition>>()
  private readonly local: LocalEntries

  /**
   * @param aliases - the registered execution hosts.
   * @param options - separator of the prefixed names.
   * @param target - the target of a call to a named execution host.
   * @param allowed - the machines a call under an unprefixed name may run on.
   * @param allowedIn - the machines the Agent of a viewing scope may use; a call resolves its entry through it, so
   *   a prefixed name of another host names no tool.
   */
  constructor(
    private readonly aliases: ExecHostAliases, private readonly options: PrefixStyleOptions, private readonly target: TargetIn,
    allowed: AllowedOf, private readonly allowedIn: AllowedIn,
  ) {
    this.local = new LocalEntries(aliases, allowed)
  }

  rewrite(root: ToolView): ToolView {
    return {
      get: (name, scope) => this.get(root, name, scope),
      getAll: scope => this.getAll(root, scope),
    }
  }

  private getAll(root: ToolView, scope: ScopeKey | undefined): readonly ToolDefinition[] {
    const entries = root.getAll(scope)
    if (entries.some(definition => definition.name === RUN_CODE_NAME)) throw programEntry()
    const names = new Set(entries.map(definition => definition.name))
    const bound = entries.filter(definition => definition.host === 'bound')
    // The copies of every registered host are checked, so a collision or an over-long name fails the load instead of
    // the first query of a Session that may use the host. The query returns the copies of its Session's hosts.
    const offered = this.hosts().flatMap(target => bound.map(definition => ({ target, definition: this.offer(definition, target) })))
    for (const { definition } of offered) {
      if (names.has(definition.name)) throw collision(definition.name)
      names.add(definition.name)
    }
    const allowed = this.allowedIn(scope)
    return [
      ...entries.map(definition => this.local.offer(definition)),
      ...offered.filter(({ target }) => holdsMachine(allowed, target.host)).map(({ definition }) => definition),
    ]
  }

  private get(root: ToolView, name: string, scope: ScopeKey | undefined): ToolDefinition | undefined {
    // Every registered host contributes candidates, so a name that two of them would offer fails here too, also when
    // the viewing Session may use neither host.
    const matches = this.hosts().flatMap((target) => {
      if (!name.startsWith(target.prefix)) return []
      const definition = root.get(name.slice(target.prefix.length), scope)
      return definition?.host === 'bound' ? [{ host: target.host, definition: this.offer(definition, target) }] : []
    })
    const unprefixed = root.get(name, scope)
    if (matches.length + (unprefixed === undefined ? 0 : 1) > 1) throw collision(name)
    if (unprefixed !== undefined) return this.local.offer(unprefixed)
    const [only] = matches
    // A prefixed name of a machine the Session may not use names no tool.
    if (only === undefined || !holdsMachine(this.allowedIn(scope), only.host)) return undefined
    return only.definition
  }

  /**
   * @returns every registered execution host with its prefix.
   * @throws ToolCompositionError when two execution hosts receive the same name.
   */
  private hosts(): PrefixedHost[] {
    const seen = new Map<string, ToolHostId>()
    return this.aliases.registered().map(({ host }) => {
      const alias = host.replaceAll(/[^a-zA-Z0-9_-]/gu, '_')
      const other = seen.get(alias)
      if (other !== undefined) {
        throw new ToolCompositionError(`execution hosts "${other}" and "${host}" both name their tools "${alias}${this.options.separator}<tool>"; change one execution host's handle`)
      }
      seen.set(alias, host)
      return { host, prefix: `${alias}${this.options.separator}` }
    })
  }

  /**
   * @throws ToolCompositionError when the prefixed name exceeds the length model APIs accept.
   */
  private offer(definition: ToolDefinition, { host, prefix }: PrefixedHost): ToolDefinition {
    let copies = this.prefixed.get(definition)
    if (copies === undefined) {
      copies = new Map()
      this.prefixed.set(definition, copies)
    }
    let copy = copies.get(host)
    if (copy === undefined) {
      if (definition.name === RUN_CODE_NAME) throw programEntry()
      const name = `${prefix}${definition.name}`
      if (name.length > MAX_TOOL_NAME_LENGTH) {
        throw new ToolCompositionError(`tool name "${name}" for execution host "${host}" exceeds ${MAX_TOOL_NAME_LENGTH} characters; shorten the execution host's handle or the exec-host-policy separator`)
      }
      copy = copyDefinition(definition, { name, resolveHost: (_args, exec) => this.target(exec, host) })
      Object.defineProperty(copy, 'description', {
        get: () => `Runs on host ${JSON.stringify(host)}. ${definition.description}`,
        enumerable: true,
        configurable: true,
      })
      copies.set(host, copy)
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
  return new ToolCompositionError(`tool name "${name}" names more than one tool once execution host names prefix tool names; change an execution host's handle or the exec-host-policy separator`)
}
