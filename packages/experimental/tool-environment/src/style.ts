/** Environment styles and the environment registry that offers the selected root's entries through one. @module */
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition, ToolEnvironmentId, ToolEnvironmentTarget, ToolExecutionInput, ToolRegistry } from '@deepseek-ai/dsh-tools'

/** The entry lookups of a registry. */
export type ToolView = Pick<ToolRegistry, 'get' | 'getAll'>

/**
 * How the model chooses the execution target of a call. A style rewrites the entries of a root, giving each a
 * `resolveEnvironment` or deriving entries whose `origin` names the root's definition, and leaves `'explicit'` and
 * `'independent'` entries unchanged.
 */
export interface EnvironmentStyle {
  /**
   * View the root's entries as the model calls them. The view reads `root` at every query and returns the same
   * object for the same definition and environment, because a model step admits only the entry objects it declared.
   * @param root - the selected root.
   * @returns the rewritten entries.
   */
  rewrite(root: ToolView): ToolView
}

/**
 * The environment registry `ctx.tools.setEnvironments()` selects: it has no tools of its own and offers the
 * entries of the root view `ctx.tools` includes, as its style rewrites them.
 */
export class EnvironmentToolRegistry implements ToolRegistry {
  private view: ToolView | undefined

  /** @param style - the rewriting of the root's entries. */
  constructor(private readonly style: EnvironmentStyle) {}

  /**
   * @throws Error always: the registry offers only the entries of the roots it includes.
   */
  register(): () => void {
    throw new Error('an environment registry has no tools of its own')
  }

  /**
   * Include the roots view; `ctx.tools` includes it once.
   * @param roots - the root each viewing scope selects, resolved at every query.
   * @returns the disposer that removes the inclusion.
   * @throws Error when a view is already included.
   */
  include(roots: ToolView): () => void {
    if (this.view !== undefined) throw new Error('an environment registry includes one roots view')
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
 * The execution target of one call that names an environment: the environment, and the directory the
 * calling Agent's Session last used there.
 * @param exec - the call.
 * @param environment - the environment the call names.
 * @returns the target; without a recorded directory, it uses the environment's default directory.
 */
export type TargetIn = (exec: Readonly<ToolExecutionInput>, environment: ToolEnvironmentId) => ToolEnvironmentTarget

/**
 * A style that offers each root entry at most once, rewritten by `derive()`. `'explicit'` and `'independent'`
 * entries stay unchanged, and each derived copy is created once per root definition.
 */
export abstract class EntryStyle implements EnvironmentStyle {
  /** The entry offered for each inner definition. */
  private readonly offered = new WeakMap<ToolDefinition, ToolDefinition>()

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

  private offer(definition: ToolDefinition): ToolDefinition {
    if (definition.environment === 'explicit' || definition.environment === 'independent') return definition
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
