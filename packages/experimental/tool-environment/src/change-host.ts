/** The `change_host` tool. @module */
import type { EnvironmentContext, EnvironmentRegistry, EnvironmentRunner } from '@deepseek-ai/dsh-environment'
import { defineTool, RUN_CODE_NAME, ToolArgsError, ToolContextUnavailableError, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import { z } from 'zod'
import type { EnvironmentAliases } from './aliases.ts'
import type { EnvironmentSelection } from './selection.ts'

/** Model-facing tool name. */
export const CHANGE_HOST_NAME = 'change_host'

/** One directory check request: the host's last directory, or null for the daemon's, and the requested path. */
export interface DirectoryRequest {
  /** The host's last selected directory, or null to start from the daemon's working directory. */
  readonly base: string | null
  /** Path to check, absolute or relative to `base`; null checks `base` itself. */
  readonly path: string | null
}

/** Result of resolving a directory in an environment: its canonical path, and whether it is a directory. */
export const directorySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('directory'), path: z.string() }),
  z.object({ kind: z.literal('missing'), path: z.string() }),
  z.object({ kind: z.literal('not-directory'), path: z.string() }),
])

/** Outcome of one remote directory check. */
export type DirectoryResolution = z.infer<typeof directorySchema>

/** Runner of the remote directory check, shared by `change_host` and `ctx.toolEnvironments`. */
export type DirectoryRunner = EnvironmentRunner<DirectoryRequest, DirectoryResolution>

/**
 * Resolve the directory `change_host` selects. Runs in the environment, so it references only its parameters.
 * @param args - the host's last directory, or null for the daemon's directory, and the requested path, absolute or relative to it.
 * @param env - the environment's filesystem and paths.
 * @returns the canonical directory, or why the path is not one.
 * @internal
 */
export async function resolveDirectory(
  args: { base: string | null; path: string | null },
  env: Pick<EnvironmentContext, 'fs' | 'path' | 'cwd'>,
): Promise<DirectoryResolution> {
  const { base, path } = args
  const from = base ?? env.cwd
  const target = path === null ? from : env.path.resolve(from, path)
  let stats
  try {
    stats = await env.fs.stat(target)
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return { kind: 'missing', path: target }
    throw error
  }
  if (!stats.isDirectory()) return { kind: 'not-directory', path: target }
  return { kind: 'directory', path: await env.fs.realpath(target) }
}

/**
 * Create the `change_host` tool, which selects the environment of the calling Agent's following tool calls.
 * @param environments - registry that runs the directory check in the selected environment.
 * @param aliases - names of the selectable environments.
 * @param selection - per-Session selection the tool records.
 * @param workingDirectory - the Session's local directory, which each selection keeps.
 * @returns the definition; it declares `environment: 'explicit'` and no concurrency safety, so it orders the calls around it.
 */
export function changeHostTool(
  environments: EnvironmentRegistry, aliases: EnvironmentAliases, selection: EnvironmentSelection,
  workingDirectory: Pick<WorkingDirectoryService, 'get'>,
): ToolDefinition {
  const resolve = environments.define(resolveDirectory, { result: directorySchema })

  const definition = defineTool({
    name: CHANGE_HOST_NAME,
    environment: 'explicit',
    description: '',
    parameters: {
      host: { type: 'string', required: true, description: 'Host to run the following tool calls on.' },
      cwd: {
        type: 'string',
        description: 'Directory on the host that relative paths resolve against; relative to the host\'s last directory. Defaults to the last directory used on that host, else the host\'s default directory. Not accepted for the local host.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          host: { type: 'string', required: true },
          displayName: { type: 'string', required: true },
          cwd: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
          deferred: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => {
        const where = `${JSON.stringify(value.host)} (${value.displayName}) in ${value.cwd === null ? 'the working directory' : JSON.stringify(value.cwd)}`
        return [{
          type: 'text',
          text: value.deferred
            ? `Tool calls run on ${where} from the next ${RUN_CODE_NAME} call; this program keeps running on its current host.`
            : `Tool calls now run on ${where}.`,
        }]
      },
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new ToolContextUnavailableError('change_host requires an owning agent session')
      const { session } = agent
      // Checkout records describe local directories, so such a Session stays on this machine: refused here, before any
      // host is contacted, and again by `select()` for every writer of the event.
      selection.assertSelectable(session)
      const target = aliases.resolve(args.host)
      // A program's calls keep the host of their run_code call; the selection binds later root calls.
      const deferred = exec.parent !== undefined
      if (target.environment === undefined) {
        if (args.cwd !== undefined) throw new ToolArgsError(['cwd is not accepted for the local host; it keeps the working directory'])
        if (selection.current(session) !== undefined) selection.select(session, workingDirectory.get(session), undefined)
        return { host: target.alias, displayName: target.displayName, cwd: null, deferred }
      }
      const handle = environments.handle(target.environment)
      const base = selection.cwd(session, handle) ?? null
      const directory = await resolve(handle, { base, path: args.cwd ?? null }, { signal: exec.signal })
      if (directory.kind !== 'directory') {
        throw new ToolArgsError([`${JSON.stringify(directory.path)} ${directory.kind === 'missing' ? 'does not exist' : 'is not a directory'} on host ${JSON.stringify(target.alias)}`])
      }
      exec.signal.throwIfAborted()
      if (selection.current(session) !== target.environment || selection.cwd(session, handle) !== directory.path) {
        selection.select(session, workingDirectory.get(session), { environment: handle, cwd: directory.path })
      }
      return { host: target.alias, displayName: target.displayName, cwd: directory.path, deferred }
    },
    presentCall: args => ({ card: 'generic', title: `Change host to ${args.host}`, kind: 'other', rawInput: args }),
  })
  // The host list follows registrations, so the description is read at each schema projection.
  Object.defineProperty(definition, 'description', {
    enumerable: true,
    configurable: true,
    get: () => [
      'Select the host that your following tool calls run on; tool names and parameters stay the same.',
      'Tools that do not support the selected host fail; select the local host to use them again.',
      `Called from a ${RUN_CODE_NAME} program, the selection applies from the next ${RUN_CODE_NAME} call, and the program keeps running on its current host.`,
      `Available hosts: ${aliases.list().map(({ alias, displayName }) => `${JSON.stringify(alias)} (${displayName})`).join(', ')}.`,
    ].join(' '),
  })
  return definition
}
