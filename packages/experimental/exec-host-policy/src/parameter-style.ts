/** Parameter style: each call names its execution host in an optional argument. @module */
import { ToolArgsError, ToolCompositionError, type ToolDefinition, type ToolExecutionInput, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import type { ExecHostAliases } from './aliases.ts'
import { copyDefinition, EntryStyle, type TargetIn } from './style.ts'

/** Options of the parameter style. */
export interface ParameterStyleOptions {
  /** Name of the optional argument that names the execution host of a call. */
  readonly parameter: string
}

/**
 * Adds an optional string argument, named by `parameter`, to entries that declare `host: 'bound'`;
 * the argument names the execution host of the call, and an omitted argument runs locally. Entries that do
 * not declare host support keep their schema but read the same argument, so a call that names a
 * non-local host fails as `HOST_UNSUPPORTED`. Every rewritten entry removes the argument
 * before its tool sees the arguments. `'explicit'` and `'independent'` entries, and entries without
 * host support whose own schema declares the argument, stay unchanged.
 */
export class ParameterStyle extends EntryStyle {
  /**
   * @param aliases - names of the execution hosts the argument accepts.
   * @param options - name of the argument.
   * @param target - the target of a call to a named execution host.
   */
  constructor(
    private readonly aliases: ExecHostAliases, private readonly options: ParameterStyleOptions, private readonly target: TargetIn,
  ) {
    super()
  }

  /**
   * @throws ToolCompositionError when a bound entry's schema already declares the argument.
   */
  protected derive(definition: ToolDefinition): ToolDefinition {
    const { parameter } = this.options
    const properties = isRecord(definition.parameters.properties) ? definition.parameters.properties : {}
    const declared = Object.hasOwn(properties, parameter)
    if (declared && definition.host !== 'bound') return definition
    if (declared) {
      throw new ToolCompositionError(`tool "${definition.name}" already declares the parameter "${parameter}" that names its execution host; change the exec-host-policy parameter`)
    }
    const added = { type: 'string', description: `Host to run this call on. Omit it, or pass ${JSON.stringify(this.aliases.localAlias)}, to run on the local machine.` }
    const schema = definition.host === 'bound'
      ? { parameters: { ...definition.parameters, properties: { ...properties, [parameter]: added } } }
      : {}
    return copyDefinition(definition, {
      ...schema,
      ...wrapCallbacks(definition, args => strip(args, parameter)),
      resolveHost: (args, exec) => this.bind(args, exec),
    })
  }

  /**
   * @throws ToolArgsError when the argument is not a string or names no execution host.
   */
  private bind(args: unknown, exec: Readonly<ToolExecutionInput>): ToolHostTarget | undefined {
    const { parameter } = this.options
    const value = isRecord(args) ? args[parameter] : undefined
    if (value === undefined) return undefined
    if (typeof value !== 'string') throw new ToolArgsError([`${parameter}: expected a string`])
    const { host } = this.aliases.resolve(value)
    return host === undefined ? undefined : this.target(exec, host)
  }
}

/**
 * The callbacks of a definition that receive call arguments, each calling the original with converted arguments.
 * @param definition - definition whose callbacks are wrapped; each runs with it as `this`.
 * @param convert - conversion applied to the arguments before each callback.
 * @returns the wrapped callbacks, for the callbacks the definition declares.
 */
function wrapCallbacks(definition: ToolDefinition, convert: (args: unknown) => unknown): Partial<ToolDefinition> {
  const { output } = definition
  const presentationMeta = output.presentationMeta?.bind(output)
  const isConcurrencySafe = definition.isConcurrencySafe?.bind(definition)
  const presentCall = definition.presentCall?.bind(definition)
  const presentResult = definition.presentResult?.bind(definition)
  const projectContent = definition.projectContent?.bind(definition)
  const finalizeContent = definition.finalizeContent?.bind(definition)
  return {
    execute: (args, exec) => definition.execute(convert(args), exec),
    output: {
      ...output,
      render: (args, value) => output.render(convert(args), value),
      ...presentationMeta === undefined ? {} : { presentationMeta: (args, value) => presentationMeta(convert(args), value) },
    },
    ...isConcurrencySafe === undefined ? {} : { isConcurrencySafe: args => isConcurrencySafe(convert(args)) },
    ...presentCall === undefined ? {} : { presentCall: args => presentCall(convert(args)) },
    ...presentResult === undefined ? {} : { presentResult: (args, result) => presentResult(convert(args), result) },
    // Content callbacks key per-call state by the execution object, so they receive the original one.
    ...projectContent === undefined ? {} : { projectContent },
    ...finalizeContent === undefined ? {} : { finalizeContent },
  }
}

/** Arguments without the execution-host argument; other values are returned unchanged. */
function strip(args: unknown, parameter: string): unknown {
  if (!isRecord(args) || !Object.hasOwn(args, parameter)) return args
  const { [parameter]: _removed, ...rest } = args
  return Object.freeze(rest)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
