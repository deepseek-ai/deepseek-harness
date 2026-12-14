/** Parameter style: each call names its execution host in an optional argument. @module */
import { ToolArgsError, ToolCompositionError, type ToolDefinition, type ToolExecutionInput, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import type { ExecHostAliases } from './aliases.ts'
import { copyDefinition, EntryStyle, hostNotAllowed, type AllowedOf, type TargetIn } from './style.ts'

/** Options of the parameter style. */
export interface ParameterStyleOptions {
  /** Name of the optional argument that names the execution host of a call. */
  readonly parameter: string
}

/**
 * Adds an optional string argument, named by `parameter`, to entries that declare `host: 'bound'`;
 * the argument names the execution host of the call, and an omitted argument runs locally. A call runs only on a
 * machine its Session may use; the refusal of an omitted argument tells the model to name a host only for an entry
 * that has the argument. Entries that do not declare host support keep their schema but read the same
 * argument, so a call that names a non-local host fails as `HOST_UNSUPPORTED`. Every rewritten entry removes the
 * argument before its tool sees the arguments. `'explicit'` and `'independent'` entries stay unchanged. An entry
 * without host support whose own schema declares the argument keeps its schema and arguments, and its calls run on
 * the local machine.
 */
export class ParameterStyle extends EntryStyle {
  /**
   * @param aliases - names of the execution hosts the argument accepts.
   * @param options - name of the argument.
   * @param target - the target of a call to a named execution host.
   * @param allowed - the machines a call may run on.
   */
  constructor(
    private readonly aliases: ExecHostAliases, private readonly options: ParameterStyleOptions,
    private readonly target: TargetIn, private readonly allowed: AllowedOf,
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
    // A parameter of that name on a tool without host support is the tool's own: the call runs on the local machine.
    if (declared && definition.host !== 'bound') {
      return copyDefinition(definition, {
        resolveHost: (_args, exec) => {
          this.assertLocalAllowed(exec, '')
          return undefined
        },
      })
    }
    if (declared) {
      throw new ToolCompositionError(`tool "${definition.name}" already declares the parameter "${parameter}" that names its execution host; change the exec-host-policy parameter`)
    }
    const added = { type: 'string', description: `Host to run this call on. Omit it, or pass ${JSON.stringify(this.aliases.localAlias)}, to run on the local machine.` }
    const schema = definition.host === 'bound'
      ? { parameters: { ...definition.parameters, properties: { ...properties, [parameter]: added } } }
      : {}
    // Only an entry that received the argument can follow the advice to name a host in it.
    const advice = definition.host === 'bound' ? `Name one in the ${JSON.stringify(parameter)} parameter.` : ''
    return copyDefinition(definition, {
      ...schema,
      ...wrapCallbacks(definition, args => strip(args, parameter)),
      resolveHost: (args, exec) => this.bind(args, exec, advice),
    })
  }

  /**
   * @param advice - what the model does instead of omitting the argument, or an empty string.
   * @throws ToolArgsError when the argument is not a string or names no machine the Session may use.
   * @throws HostNotAllowedError when the argument is omitted and the Session may not use the local machine.
   */
  private bind(args: unknown, exec: Readonly<ToolExecutionInput>, advice: string): ToolHostTarget | undefined {
    const { parameter } = this.options
    const value = isRecord(args) ? args[parameter] : undefined
    if (value === undefined) {
      this.assertLocalAllowed(exec, advice)
      return undefined
    }
    if (typeof value !== 'string') throw new ToolArgsError([`${parameter}: expected a string`])
    const { host } = this.aliases.resolve(value, this.allowed(exec))
    return host === undefined ? undefined : this.target(exec, host)
  }

  /**
   * Require that a call may run on the local machine.
   * @throws HostNotAllowedError when the Session may not use the local machine; `next` says what the model does instead.
   */
  private assertLocalAllowed(exec: Readonly<ToolExecutionInput>, next: string): void {
    const allowed = this.allowed(exec)
    if (!allowed.some(entry => entry.kind === 'local')) throw hostNotAllowed(this.aliases, allowed, undefined, next)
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
