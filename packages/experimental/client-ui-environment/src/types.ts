/**
 * Values the execution-environment option exchanges with the Host, and the failures its Remote reports. The Host half
 * writes the selection of one Session; the browser half reads the environments, browses their directories, and asks for
 * one.
 * @module
 */

/** One execution environment a Session's tool calls can run on; the local machine is never listed. */
export interface EnvironmentHost {
  /** Environment handle the option passes back to select the environment. */
  readonly handle: string
  /** User-facing environment name. */
  readonly displayName: string
}

/** The execution environment and directory one Session's tool calls run in. */
export interface EnvironmentSelection {
  /** Handle of {@link EnvironmentHost}. */
  readonly host: string
  /** Absolute directory in that environment, which relative tool paths resolve against. */
  readonly cwd: string
}

/** One direct subdirectory of a listed directory, or one crumb of its ancestry. */
export interface EnvironmentDirectory {
  /** Basename inside the listed directory; a root crumb carries its full path. */
  readonly name: string
  /** Absolute directory path in the environment. */
  readonly path: string
  /** Hidden by the environment's platform convention, such as a dot-prefixed name on POSIX. */
  readonly hidden: boolean
}

/** One directory of one execution environment, as the browser dialog lists it. */
export interface EnvironmentListing {
  /** Canonical absolute path of the listed directory. */
  readonly path: string
  /** Absolute root of that path in the environment's own syntax, which roots the breadcrumb trail. */
  readonly root: string
  /** Ancestors from that root to the listed directory, inclusive; each is a jump target. */
  readonly crumbs: readonly EnvironmentDirectory[]
  /** Direct subdirectories, in name order. */
  readonly directories: readonly EnvironmentDirectory[]
  /** True when the environment cut the listing at its bound, so further subdirectories exist but are not reported. */
  readonly truncated: boolean
}

/** What the option shows for one Session. */
export interface EnvironmentState {
  /** Execution environments the Session's tool calls can run on, in registration order. */
  readonly hosts: readonly EnvironmentHost[]
  /** The Session's selection, or null while its tool calls run on the local machine. */
  readonly selection: EnvironmentSelection | null
  /** Absolute directory the directory menu starts at: the Session's local directory. */
  readonly startDirectory: string
}

/** Setup and connection failures for which the option can offer specific recovery instructions. */
export type EnvironmentUnavailableReason = 'unreachable' | 'nodeNotFound' | 'nodeUnsupported' | 'sshDependencyMissing'
  | 'sshHostKeyUntrusted' | 'daemonIncompatible' | 'bootstrapFailed'

/** Reasons the tool-environment service refuses a selection, each with its own recovery instructions. */
export type EnvironmentRefusedReason = 'sessionLocked' | 'invalidSelection' | 'aliasConflict'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The handle names no execution environment the Host has registered. */
    'environmentOption/unknown-host': { readonly handle: string }
    /**
     * The path is missing or is not a directory in the named environment. `parent` is the directory above it in that
     * environment's own path syntax, which the menu offers as its way up, or null at the environment's root.
     */
    'environmentOption/not-a-directory': { readonly path: string; readonly parent: string | null }
    /**
     * The environment or a required Host service is unavailable. `host` is null when no environment is named.
     * `reason` identifies a known connection or setup failure so the Client can localize its recovery instructions.
     */
    'environmentOption/unavailable': { readonly host: string | null; readonly reason?: EnvironmentUnavailableReason }
    /**
     * The Host refused the selection. `host` is null for a return to the local machine. `reason` identifies the refusal
     * so the Client can localize its recovery instructions.
     */
    'environmentOption/refused': { readonly host: string | null; readonly reason: EnvironmentRefusedReason }
  }
}
