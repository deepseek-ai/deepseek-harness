/** Execution-host styles and the host registry that offers the selected root's entries through one. @module */
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition, ToolExecutionInput, ToolHostId, ToolHostTarget, ToolRegistry } from '@deepseek-ai/dsh-tools'
import type { ExecHostAliases } from './aliases.ts'
import { HostNotAllowedError, type AllowedHost } from './selection.ts'

/** The entry lookups of a registry. */
export type ToolView = Pick<ToolRegistry, 'get' | 'getAll'>

/**
 * How the model chooses the execution target of a call. A style rewrites the entries of a root, giving each a
 * `resolveHost` or deriving entries whose `origin` names the root's definition, and leaves `'explicit'` and
 * `'independent'` entries unchanged.
 */
export interface ExecHostStyle {
  /**
   * View the root's entries as the model calls them. The view reads `root` at every query and returns the same
   * object for the same definition and execution host, because a model step admits only the entry objects it declared.
   * @param root - the selected root.
   * @returns the rewritten entries.
   */
  rewrite(root: ToolView): ToolView
}

/**
 * The execution-host registry `ctx.tools.setHosts()` selects: it has no tools of its own and offers the
 * entries of the root view `ctx.tools` includes, as its style rewrites them.
 */
export class ExecHostToolRegistry implements ToolRegistry {
  private view: ToolView | undefined

  /** @param style - the rewriting of the root's entries. */
  constructor(private readonly style: ExecHostStyle) {}

  /**
   * @throws Error always: the registry offers only the entries of the roots it includes.
   */
  register(): () => void {
    throw new Error('an execution-host registry has no tools of its own')
  }

  /**
   * Include the roots view; `ctx.tools` includes it once.
   * @param roots - the root each viewing scope selects, resolved at every query.
   * @returns the disposer that removes the inclusion.
   * @throws Error when a view is already included.
   */
  include(roots: ToolView): () => void {
    if (this.view !== undefined) throw new Error('an execution-host registry includes one roots view')
    const view = this.style.rewrite(roots)
    this.view = view
    return () => { if (this.view === view) this.view = undefined }
  }

  get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
    return this.view?.get(name, scope)
  }

  getAll(scope?: ScopeKey): readonly ToolDefinition[] {
    return this.view?.getAll(scope) ?? []
  }
}

/**
 * The execution target of one call that names an execution host: the host, and the directory the
 * calling Agent's Session uses there.
 * @param exec - the call.
 * @param host - the execution host the call names.
 * @returns the target, with the directory the Session last used on the host, at first the one its allowed hosts name.
 * @throws HostNotAllowedError when the call's Session may not use the host, as when another Session's view prepared
 *   the entry, and for a call without an Agent.
 */
export type TargetIn = (exec: Readonly<ToolExecutionInput>, host: ToolHostId) => ToolHostTarget

/**
 * The machines one call may run on.
 * @param exec - the call.
 * @returns the allowed hosts of the calling Agent's Session; the local machine alone for a call without an Agent.
 */
export type AllowedOf = (exec: Readonly<ToolExecutionInput>) => readonly AllowedHost[]

/**
 * Describe a call that targets a machine its Session may not use.
 * @param aliases - names of the machines.
 * @param allowed - the machines the Session may use.
 * @param host - the refused execution host, or undefined for the local machine.
 * @param next - what the model does instead, as one sentence, or an empty string. It is left out when none of the
 *   allowed machines is registered, since no name the model could pass would reach one.
 * @returns the refusal, naming the refused machine and the allowed ones.
 */
export function hostNotAllowed(
  aliases: ExecHostAliases, allowed: readonly AllowedHost[], host: ToolHostId | undefined, next: string,
): HostNotAllowedError {
  const where = host === undefined ? `the local machine, host ${JSON.stringify(aliases.localAlias)}` : `host ${JSON.stringify(host)}`
  if (aliases.list(allowed).length === 0) {
    return new HostNotAllowedError(`Tool calls of this session cannot run on ${where}. None of its allowed hosts is available.`)
  }
  return new HostNotAllowedError(`Tool calls of this session cannot run on ${where}. Allowed hosts: ${aliases.names(allowed)}.${next === '' ? '' : ` ${next}`}`)
}

/**
 * A style that offers each root entry at most once, rewritten by `derive()`. `'explicit'` and `'independent'`
 * entries stay unchanged, and each derived copy is created once per root definition.
 */
export abstract class EntryStyle implements ExecHostStyle {
  /** The entry offered for each inner definition. */
  private readonly offered = new WeakMap<ToolDefinition, ToolDefinition>()

  /**
   * Copy one root entry as the entry the model calls, whose target `resolve` chooses.
   * @param definition - the inner entry.
   * @param resolve - the target of one root call of the copy; undefined for the local machine.
   * @param overrides - other properties of the copy.
   * @returns the copy, whose `origin` is `definition`.
   */
  protected bound(
    definition: ToolDefinition, resolve: NonNullable<ToolDefinition['resolveHost']>, overrides: Partial<ToolDefinition> = {},
  ): ToolDefinition {
    return copyDefinition(definition, { ...overrides, resolveHost: resolve })
  }

  rewrite(root: ToolView): ToolView {
    return {
      get: (name, scope) => {
        const definition = root.get(name, scope)
        return definition === undefined ? undefined : this.offer(definition)
      },
      getAll: scope => root.getAll(scope).map(definition => this.offer(definition)),
    }
  }

  /**
   * Rewrite one root entry that is neither `'explicit'` nor `'independent'`.
   * @param definition - the inner entry.
   * @returns the entry the model calls; `definition` itself to offer it unchanged.
   */
  protected abstract derive(definition: ToolDefinition): ToolDefinition

  /**
   * Read the entry offered for one root entry.
   * @param definition - the inner entry.
   * @returns the same object for the same definition: the definition itself when it is `'explicit'` or
   *   `'independent'`, otherwise its derived entry.
   */
  offer(definition: ToolDefinition): ToolDefinition {
    if (definition.host === 'explicit' || definition.host === 'independent') return definition
    let offered = this.offered.get(definition)
    if (offered === undefined) {
      offered = this.derive(definition)
      this.offered.set(definition, offered)
    }
    return offered
  }
}

/**
 * Copy a definition with its prototype and own property descriptors, then override some properties.
 * Getters, such as a description that follows current state, keep working on the copy, and `origin`
 * names the copied definition.
 * @param definition - definition to copy; it stays unchanged.
 * @param overrides - properties that replace or add to the copy's own properties.
 * @returns the copy.
 */
export function copyDefinition(definition: ToolDefinition, overrides: Partial<ToolDefinition>): ToolDefinition {
  const descriptors = Object.getOwnPropertyDescriptors(definition)
  for (const [key, value] of Object.entries({ ...overrides, origin: definition })) {
    descriptors[key] = { value, enumerable: true, configurable: true, writable: false }
  }
  return Object.create(Object.getPrototypeOf(definition) as object | null, descriptors) as ToolDefinition
}
