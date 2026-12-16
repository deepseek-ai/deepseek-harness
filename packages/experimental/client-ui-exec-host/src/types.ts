/**
 * Values the `execHostOption` Remote exchanges with the browser, and the failures it reports. The browser half follows
 * the execution hosts, opens one with its progress, browses its directories, asks for the workspace of one directory,
 * and reads where one Session's tool calls run.
 * @module
 */

/** One execution host a workspace can name; the local machine is never listed. */
export interface ExecHostOptionHost {
  /** Execution host handle the browser passes back to name the host. */
  readonly handle: string
  /** User-facing execution host name. */
  readonly displayName: string
}

/** The execution host and directory one Session's tool calls run on. */
export interface ExecHostOptionSelection {
  /** Handle of {@link ExecHostOptionHost}. */
  readonly host: string
  /** Absolute directory on that execution host, which relative tool paths resolve against. */
  readonly cwd: string
}

/** One direct subdirectory of a listed directory, or one crumb of its ancestry. */
export interface ExecHostOptionDirectory {
  /** Basename inside the listed directory; a root crumb carries its full path. */
  readonly name: string
  /** Absolute directory path on the execution host. */
  readonly path: string
  /** Hidden by the execution host's platform convention, such as a dot-prefixed name on POSIX. */
  readonly hidden: boolean
}

/** One directory of one execution host, as the browser dialog lists it. */
export interface ExecHostOptionListing {
  /** Canonical absolute path of the listed directory. */
  readonly path: string
  /** Absolute root of that path in the execution host's own syntax, which roots the breadcrumb trail. */
  readonly root: string
  /** Canonical home directory of the execution host: inside it the browser collapses the breadcrumb trail to a Home crumb. */
  readonly home: string
  /** Ancestors from that root to the listed directory, inclusive; each is a jump target. */
  readonly crumbs: readonly ExecHostOptionDirectory[]
  /** Direct subdirectories, in name order. */
  readonly directories: readonly ExecHostOptionDirectory[]
  /** True when the execution host cut the listing at its bound, so further subdirectories exist but are not reported. */
  readonly truncated: boolean
}

/** The workspace of one directory on an execution host. */
export interface ExecHostOptionWorkspace {
  /** Absolute local directory that stands for the remote one; the workspace registry adopts it like any folder. */
  readonly path: string
}

/** Where one Session's tool calls run, as the Session panel row shows it. */
export interface ExecHostOptionState {
  /** Execution hosts the Host lists, in registration order. */
  readonly hosts: readonly ExecHostOptionHost[]
  /** The Session's selection, or null while its tool calls run on the local machine. */
  readonly selection: ExecHostOptionSelection | null
}

/** A stage an opening connection enters, as the execution-host registry names it. */
export type ExecHostOptionConnectStage = 'connect' | 'platform' | 'node' | 'daemon' | 'ripgrep' | 'start'

/** One progress item of an opening connection: a stage it entered, or one line of its diagnostic log. */
export type ExecHostOptionConnectProgress =
  | { readonly kind: 'stage'; readonly stage: ExecHostOptionConnectStage }
  /** A warning or error line starts with its level. */
  | { readonly kind: 'log'; readonly line: string }

/** Setup and connection failures for which the browser can offer specific recovery instructions. */
export type ExecHostOptionUnavailableReason = 'unreachable' | 'nodeNotFound' | 'nodeUnsupported' | 'nodeBootstrapFailed' | 'sshDependencyMissing'
  | 'sshHostKeyUntrusted' | 'daemonIncompatible' | 'bootstrapFailed'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The handle names no execution host the Host has registered. */
    'execHostOption/unknown-host': { readonly handle: string }
    /**
     * The path is missing or is not a directory on the named execution host. `parent` is the directory above it in that
     * host's own path syntax, which the directory dialog offers as its way up, or null at the host's root.
     */
    'execHostOption/not-a-directory': { readonly path: string; readonly parent: string | null }
    /**
     * The execution host `host` or a required Host service is unavailable. `reason` identifies a known connection or
     * setup failure so the Client can localize its recovery instructions.
     */
    'execHostOption/unavailable': { readonly host: string; readonly reason?: ExecHostOptionUnavailableReason }
    /** The Host could not create the local directory that stands for `cwd` on the execution host `host`. */
    'execHostOption/workspace-failed': { readonly host: string; readonly cwd: string }
  }
}
