/**
 * Switch style: every call runs on the execution host its Agent's Session selected, and only on a machine the
 * Session's allowed hosts hold.
 * @module
 */
import type { ToolDefinition, ToolExecutionInput, ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { EntryStyle } from './style.ts'

/**
 * Keeps entry names and parameters, and binds each call of an entry that is neither `'explicit'` nor
 * `'independent'` to the execution host its Agent's Session selected. A call without an Agent runs locally. The
 * target comes from `bind`: the execution host the Session selected, or the local machine when it selected none.
 * `bind` refuses either when the Session's allowed hosts lack it. A model step that selects another host, such as
 * through `change_host`, affects the calls prepared after it.
 */
export class SwitchStyle extends EntryStyle {
  /** @param bind - the target its Session selected for one root call; undefined for the local machine. */
  constructor(
    private readonly bind: (exec: Readonly<ToolExecutionInput>) => ToolHostTarget | undefined,
  ) {
    super()
  }

  protected derive(definition: ToolDefinition): ToolDefinition {
    const bind = this.bind
    return this.bound(definition, (_args, exec) => bind(exec))
  }
}
