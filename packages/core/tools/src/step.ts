/** Entries one model step declared, shared by its direct calls and program calls. @module */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from './contracts.ts'
import type { ToolRegistry } from './registry.ts'
import { resolveToolList, type ToolEntries } from './entries.ts'

/**
 * The root entries one model step declares to its model. Calls from that step
 * execute only the exact declared entries; a PTC registry also pins the
 * program bindings it declared for the step. Additions and replacements made
 * while the model responds take effect in the next step; a declared tool that
 * is removed or withdrawn for the Agent fails the step's unstarted calls as
 * `UNKNOWN_TOOL`.
 */
export class ToolStep {
  private readonly entries: ReadonlyMap<string, ToolDefinition>
  private readonly bindings = new Map<ToolDefinition, { declared: ReadonlyMap<string, ToolDefinition>; source: ToolEntries }>()

  private constructor(readonly agent: Agent, private readonly tools: Pick<ToolRegistry, 'getAll'>) {
    const declarations = resolveToolList(tools.getAll(agent))
    this.entries = new Map(declarations.map(definition => [definition.name, definition]))
  }

  /**
   * Capture the entries a registry offers an Agent now; `ctx.tools` answers from the Agent's selected root.
   * @param tools - registry whose entries the step declares.
   * @param agent - Agent whose model step this is.
   * @returns the captured step.
   * @throws ToolRegistryUnavailableError when `ctx.tools` has no available root for the Agent.
   * @throws ToolCompositionError when the registry offers several definitions under one name.
   */
  static capture(tools: Pick<ToolRegistry, 'getAll'>, agent: Agent): ToolStep {
    return new ToolStep(agent, tools)
  }

  /**
   * Pin a program's SDK on its first declaration or execution in this step.
   * @param program - Program entry that owns the bindings.
   * @param source - Registry entries used for nested calls.
   * @returns The same named definitions for each subsequent lookup by that program.
   */
  bindingsFor(program: ToolDefinition, source: ToolEntries): ReadonlyMap<string, ToolDefinition> {
    let bindings = this.bindings.get(program)
    if (bindings === undefined) {
      const declared = new Map(source.resolveAll(this.agent).map(definition => [definition.name, definition]))
      bindings = { declared, source }
      this.bindings.set(program, bindings)
    }
    return bindings.declared
  }

  /**
   * Check whether a declared tool is still available for this model request.
   * @param definition - Exact tool definition.
   * @returns Whether a current root entry or one of its SDK bindings matches the exact declaration.
   */
  offers(definition: ToolDefinition): boolean {
    return this.tools.getAll(this.agent).some((root) => {
      if (!this.declares(root)) return false
      if (root === definition) return true
      const bindings = this.bindings.get(root)
      return bindings?.declared.get(definition.name) === definition && bindings.source.get(definition.name, this.agent) === definition
    })
  }

  /** Declared root entries in declaration order. */
  get declarations(): readonly ToolDefinition[] {
    return [...this.entries.values()]
  }

  /**
   * Test whether this step declared one exact entry.
   * @param definition - entry resolved by a registry.
   * @returns whether the step declared this definition under its name.
   */
  declares(definition: ToolDefinition): boolean {
    return this.entries.get(definition.name) === definition
  }
}

declare module '@deepseek-ai/dsh-agent' {
  interface PreStepContext {
    /** Declarations captured for the model request, when preparing a model step. */
    toolStep?: ToolStep
  }
}
