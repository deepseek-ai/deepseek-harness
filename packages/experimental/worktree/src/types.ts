/**
 * Public requests and results for creating a Git worktree and entering it, for entering an existing one, and
 * for restoring a removed one.
 */

/** A new checkout from a locally available Git commit, branch, or tag, or from a remote branch fetched first. */
export interface CreateWorktreeRequest {
  /** New branch name, also used as the relative checkout directory; omission generates a name. */
  name?: string
  /** Local revision to resolve before creation; omission selects HEAD. */
  from?: string
  /**
   * Fetch `from` from its remote before resolving it. `from` must then be the full name of a remote-tracking
   * branch, `refs/remotes/<remote>/<branch>`, of a configured remote; only that branch is fetched, without tags.
   */
  fetch?: boolean
}

/** Committed Git baseline and the calling Session's resulting working directory. */
export interface CreatedWorktree {
  /** Canonical absolute checkout directory in the filesystem provider's execution world. */
  path: string
  /** Newly created branch name. */
  branch: string
  /** Resolved commit object name; repository-local replacement refs can change its checked-out content. */
  baseCommit: string
  /** Canonical root of the source checkout. */
  repositoryRoot: string
}

/** An existing checkout in the worktree pool of the checkout the calling Session works in. */
export interface EnterWorktreeRequest {
  /** Checkout directory relative to the pool: the name `create` gave the worktree. */
  name: string
}

/** An existing checkout the calling Session entered. */
export interface EnteredWorktree {
  /** Canonical absolute checkout directory in the filesystem provider's execution world. */
  path: string
  /** Branch checked out there at entry; absent on a detached HEAD. */
  branch?: string
  /** Canonical root of the checkout whose pool holds the worktree; `exit` returns the Session there. */
  repositoryRoot: string
}

/**
 * Stage of one creation or restoration, reported before it begins: `fetch`
 * fetches the remote base branch of a creation that asks for it; `prepare`
 * validates the request, allocates the checkout directory, and creates the
 * branch, which a restoration creates again only when it is gone; `checkout`
 * writes the files and, for a creation, enters the checkout.
 */
export type CreateWorktreePhase = 'fetch' | 'prepare' | 'checkout'

/** A removed checkout to check out again at its recorded directory. */
export interface RestoreWorktreeRequest {
  /** Canonical checkout directory the worktree had. */
  path: string
  /** Branch the worktree had checked out. */
  branch: string
  /** Commit the branch started from; a branch that no longer exists is created again here. */
  baseCommit: string
  /** Canonical root of the source checkout. */
  repositoryRoot: string
}

/** Outcome of one restoration. */
export interface RestoredWorktree {
  /** Checkout directory, present again. */
  path: string
  /** Whether the branch no longer existed and was created again at the base commit, without the commits it had gained. */
  branchRecreated: boolean
}

/** One checkout in a Session's log and whether that Session, rather than a fork ancestor, created it. */
export interface WorktreeCreation {
  readonly worktree: CreatedWorktree
  /** False for a creation inside the fork-inherited prefix. */
  readonly owned: boolean
}

/** Process-local state of one archive-triggered cleanup of a checkout. */
export interface WorktreeCleanup {
  /** Monotonic attempt number within this Host lifetime; a Remote waits on a specific one. */
  readonly revision: number
  /**
   * `scheduled` until the background inspection ends; `retained` when a use,
   * policy, or Git state keeps the checkout; `removed` after `git worktree
   * remove`; `failed` when removal threw and may have left a partial directory.
   */
  readonly status: 'scheduled' | 'retained' | 'removed' | 'failed'
}

/** The worktree a Session requested before its first step, created, and entered. */
export interface SessionWorktree {
  /** Canonical checkout directory. */
  readonly path: string
  /** Branch created for the checkout. */
  readonly branch: string
  /**
   * Requested base: the full name of a local or remote-tracking branch, a short branch name that earlier releases
   * recorded, or null when the checkout started from HEAD of the source checkout.
   */
  readonly from: string | null
  /** Commit object name the branch started from. */
  readonly baseCommit: string
  /** Canonical root of the source checkout. */
  readonly repositoryRoot: string
}

/** Payload of the `plugin:worktree/request` record. */
export type SessionWorktreeRecord =
  /**
   * Create a worktree before the Session's first step, starting from `from`, or from HEAD when it is null, on the
   * branch `name`, or on a generated branch name when `name` is absent.
   */
  | { readonly action: 'request'; readonly from: string | null; readonly name?: string }
  /** Withdraw the open request. */
  | { readonly action: 'cancel' }
  /** The requested worktree was created and became the Session's working directory; only earlier releases wrote it. */
  | { readonly action: 'created'; readonly worktree: SessionWorktree }
  /** Restoration started; the checkout stays unavailable until restoration completes. */
  | { readonly action: 'restoring' }
  /** The recorded worktree was completely restored. */
  | { readonly action: 'restored' }

/** One open worktree request. */
export interface SessionWorktreeRequest {
  /**
   * Base: the full name of a local or remote-tracking branch, a short branch name that earlier releases recorded, or
   * null for HEAD of the source checkout. A remote-tracking branch is fetched before each attempt that does not skip it.
   */
  readonly from: string | null
  /** New branch name the user chose, which every attempt uses, or null for a generated name per attempt. */
  readonly name: string | null
}

/** Host-only state of the `forgeWorktree` projection. */
export interface SessionWorktreeProjectionState {
  /** Open request, or null without one. */
  readonly request: SessionWorktreeRequest | null
  /** Created worktree, or null before creation. */
  readonly created: SessionWorktree | null
  /** Whether a turn has started; requests and withdrawals recorded afterwards are ignored. */
  readonly locked: boolean
  /** Whether a step has started; no worktree is created afterwards. */
  readonly stepped: boolean
  /** The Session's working directory as its log last recorded it, or null when none is recorded. */
  readonly cwd: string | null
  /** Whether a restoration started without a successful completion, including across reloads. */
  readonly restoring: boolean
}

/** Why the checkout a Session works in cannot host a new worktree. */
export type SessionWorktreeBlocker =
  /** The Session's sandbox cannot write the checkout or its Git directory, as for a linked worktree outside the writable root. */
  | 'outside-writable-root'
  /** The Session runs read-only. */
  | 'read-only'

/** One running creation of a requested worktree. */
export interface SessionWorktreeCreation {
  /**
   * Running step: `fetch` fetches a remote base branch, `prepare` validates and creates the branch, then
   * `checkout` writes the files.
   */
  readonly phase: CreateWorktreePhase
  /** Branch the attempt creates. */
  readonly branch: string
  /** Base as the request names it, or null for HEAD. */
  readonly from: string | null
  /** Whether the attempt fetches its remote base branch first. */
  readonly fetch: boolean
  /**
   * Whether a message waits for the creation before its turn starts. Only
   * such a creation can be stopped, after which the message keeps waiting; a
   * creation at the first step serves a message the Session already holds.
   */
  readonly held: boolean
}

/** One running restoration of the removed worktree a Session works in. */
export interface SessionWorktreeRestoration {
  /** Running step: `prepare` registers the checkout again, creating a missing branch, then `checkout` writes the files. */
  readonly phase: Exclude<CreateWorktreePhase, 'fetch'>
}

/** The last attempt to create the requested worktree for a message, which failed. */
export interface SessionWorktreeFailure {
  /** Branch the attempt created, or null when it failed before naming one. */
  readonly branch: string | null
  /** Base of the attempt as the request names it, or null for HEAD. */
  readonly from: string | null
  /** Whether the attempt fetched, or tried to fetch, its remote base branch first. */
  readonly fetch: boolean
  /** Step that failed. */
  readonly phase: CreateWorktreePhase
  /** Failure text. */
  readonly message: string
  /** Whether the branch or the checkout directory of that name already existed, which another name avoids. */
  readonly exists: boolean
}

/**
 * What a message waits for before its turn starts: the creation of the
 * requested worktree, or the restoration or leaving of the removed worktree
 * the Session works in.
 */
export type SessionWorktreeWaiting = 'creation' | 'restoration'

/** The recorded worktree whose directory is missing, invalid, or incompletely restored. */
export interface MissingSessionWorktree {
  /** Whether its branch exists, or null when an incomplete restoration cannot inspect it. */
  readonly branchExists: boolean | null
}

/** The request, creation, and restoration of the worktree one Session starts in, as `sessionState` reports them. */
export interface SessionWorktreeState {
  /** Whether the Session can still request or withdraw a worktree: no turn has started, and none was created. */
  readonly editable: boolean
  /** Prefix of generated branch names, the Config `namePrefix`, which a name the user types starts from. */
  readonly namePrefix: string
  /** Open request, or null without one. */
  readonly request: SessionWorktreeRequest | null
  /** Created worktree, or null before creation. */
  readonly created: SessionWorktree | null
  /** Running creation, or null. */
  readonly creation: SessionWorktreeCreation | null
  /**
   * The last failed attempt of the creation a message waits for, or null. It
   * clears when another attempt starts, when the request changes or is
   * withdrawn, and when the wait ends.
   */
  readonly failure: SessionWorktreeFailure | null
  /** The created worktree the Session works in when the last `checkMissing` found its directory gone, or null. */
  readonly missing: MissingSessionWorktree | null
  /** Running restoration of the removed worktree, or null. */
  readonly restoration: SessionWorktreeRestoration | null
  /** What a message of the Session waits for before its turn starts, or null while none waits. */
  readonly waiting: SessionWorktreeWaiting | null
}

/** The checkout a Session works in, as the source of a new worktree. */
export interface WorktreeSource {
  /** Checked-out branch, or null when HEAD is detached. */
  readonly branch: string | null
  /** Abbreviated commit HEAD names, or null while the checked-out branch has no commit. */
  readonly commit: string | null
  /** Why the checkout cannot host a new worktree under the Session's sandbox policy, or null when it can. */
  readonly blocker: SessionWorktreeBlocker | null
}

/** A branch a new worktree can start from. */
export interface WorktreeBaseBranch {
  /** Full ref name: `refs/heads/<branch>` or `refs/remotes/<remote>/<branch>`. */
  readonly ref: string
  /** The ref without `refs/heads/` or `refs/remotes/`, such as `master` or `origin/master`. */
  readonly name: string
}

/** A remote's default branch, which `refs/remotes/<remote>/HEAD` names. */
export interface WorktreeRemoteDefault extends WorktreeBaseBranch {
  /** Remote the branch belongs to; it may contain `/`. */
  readonly remote: string
}

/** Remote-tracking branches of one remote, without its default branch. */
export interface WorktreeRemoteBranches {
  /** Remote name such as `origin`; it may contain `/`. */
  readonly name: string
  /** The remote's distinct URLs as Git configures them, fetch URL first; a URL can carry credentials. */
  readonly urls: readonly string[]
  /** Branches named `<remote>/<branch>`, most recently committed first, at most `maxBaseBranches`. */
  readonly branches: readonly WorktreeBaseBranch[]
}

/** Branches offered as the base of a new worktree whose names contain a query. */
export interface WorktreeBases {
  /** Checked-out branch, or null when HEAD is detached or its name does not contain the query. */
  readonly current: WorktreeBaseBranch | null
  /** Default branch of each remote that names one with `refs/remotes/<remote>/HEAD`, in remote order. */
  readonly defaults: readonly WorktreeRemoteDefault[]
  /** Other local branches, most recently committed first, at most `maxBaseBranches`. */
  readonly local: readonly WorktreeBaseBranch[]
  /**
   * Remote-tracking branches of each configured remote in remote order: the remote the checked-out branch tracks,
   * then `origin`, then the others as Git lists them. Remotes without a matching branch are left out.
   */
  readonly remotes: readonly WorktreeRemoteBranches[]
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** The worktree a Session requested and started in, while the Session works in it, else null. */
    forgeWorktree: SessionWorktree | null
  }
}
