/** Switch style: every call runs on the execution host its Agent's Session selected. @module */
import type { ToolDefinition, ToolExecutionInput, ToolHostTarget } from '@deepseek-ai/dsh-tools'
import type { ExecHostAliases } from './aliases.ts'
import { EntryStyle, type AllowedOf } from './style.ts'

/**
 * Keeps entry names and parameters, and binds each call of an entry that is neither `'explicit'` nor
 * `'independent'` to the execution host its Agent's Session selected. A call without an Agent runs locally. A
 * model step that selects another host, such as through `change_host`, affects the calls prepared
 * after it.
 */
export class SwitchStyle extends EntryStyle {
  /**
   * @param aliases - names of the machines.
   * @param allowed - the machines a call may run on.
   * @param bind - the target its Session selected for one root call; undefined for the local machine.
   */
  constructor(
    aliases: ExecHostAliases, allowed: AllowedOf,
    private readonly bind: (exec: Readonly<ToolExecutionInput>) => ToolHostTarget | undefined,
  ) {
    super(aliases, allowed)
  }

  protected derive(definition: ToolDefinition): ToolDefinition {
    const bind = this.bind
    return this.bound(definition, (_args, exec) => bind(exec))
  }
}
