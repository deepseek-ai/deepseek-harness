# Git Worktrees

English | [中文](worktrees.zh.md)

The experimental [`dsh-experimental-worktree`](../../packages/experimental/worktree/README.md) service provides `ctx.worktrees`. Its [`enter_worktree`](../../packages/experimental/tool-worktree/README.md) consumer selects a checkout of the pool through the [working-directory service](working-directory.md), creating a new Git branch and checkout when none has the requested name, and `exit_worktree` returns to the checkout the Session came from. The [Change requests & worktrees bundle](../../packages/experimental/forge-bundle/README.md#use-this-package) loads both packages through the GUI plugin manager and ships switched off. Other profiles can select the [standalone worktree bundle](../../packages/experimental/tool-worktree/README.md#use-this-package) or mount the two packages explicitly.

## Creation and retention

The calling Session's current directory selects the source repository. Creation pins the requested local commit, branch, or tag before allocating the checkout; omission selects `HEAD`. A request may instead ask to fetch a remote-tracking branch of a configured remote first, which fetches only that branch and pins the fetched commit. Each name must identify a new branch and an unused checkout path. The operation neither fetches other commits or missing objects nor copies staged, unstaged, untracked, or ignored files from the source checkout.

The default destination is `<current checkout root>/.agents/worktrees/<name>`. `repositoryRoot` is the top-level directory of the caller’s current checkout; a linked checkout therefore contains its own pool. The service writes a `.gitignore` containing `*` and a trailing newline only when its allocation creates the configured pool directory. Existing files and ignore rules are preserved. The calling Session’s existing sandbox policy must permit writes to the destination and shared Git administration directory; a Session that works in a linked worktree holds the latter through the [linked-worktree grant](../../packages/experimental/sandbox-policy-git/README.md). Successful Git setup precedes the working-directory change.

`ctx.worktrees.enter(agent, { name })` moves the Session into an existing worktree in the pool of the checkout it works in. The `enter_worktree` tool calls it first for a named request without a start revision, and calls `create` only when it reports `WORKTREE_NOT_FOUND`. The directory must lie inside that pool and be a registered worktree of the repository: a missing name, an unregistered directory, and a link that leaves the pool fail with `WORKTREE_NOT_FOUND`. Entry changes neither Git state nor files and records itself in the Session log.

`ctx.worktrees.exit(agent)`, which the `exit_worktree` tool calls, returns the Session from the recorded worktree that contains its current directory to the checkout it created or entered that worktree from; the checkout and branch remain. Nested worktrees exit one level at a time. Cancellation or failure can also retain partial artifacts; the error identifies their location. Worktree failures throw `WorktreeError` with a `WORKTREE_*` code; a failure after allocation keeps the wrapped error's `name` and `code`, and caller cancellation stays an `AbortError`. The service aborts and drains pending operations on disposal. The [package README](../../packages/experimental/worktree/README.md) owns configuration and Git requirements.

## Request and result

The creation request selects only the new name and local revision. The result identifies the created checkout and exact commit; it does not change the Session's original project or write permissions. An entry request names a worktree inside the pool; its result identifies the checkout, the branch checked out there, and the checkout the Session entered from. An optional callback receives each stage of the creation before it begins. A restoration checks a removed checkout out again at its recorded directory, from its branch or, when the branch is gone, from its base commit.

```ts type-equiv
/** A new checkout from a locally available Git commit, branch, or tag, or from a remote branch fetched first. */
interface CreateWorktreeRequest {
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
```

```ts type-equiv
/** Committed Git baseline and the calling Session's resulting working directory. */
interface CreatedWorktree {
  /** Canonical absolute checkout directory in the filesystem provider's execution world. */
  path: string
  /** Newly created branch name. */
  branch: string
  /** Resolved commit object name; repository-local replacement refs can change its checked-out content. */
  baseCommit: string
  /** Canonical root of the source checkout. */
  repositoryRoot: string
}
```

```ts type-equiv
/** An existing checkout in the worktree pool of the checkout the calling Session works in. */
interface EnterWorktreeRequest {
  /** Checkout directory relative to the pool: the name `create` gave the worktree. */
  name: string
}
```

```ts type-equiv
/** An existing checkout the calling Session entered. */
interface EnteredWorktree {
  /** Canonical absolute checkout directory in the filesystem provider's execution world. */
  path: string
  /** Branch checked out there at entry; absent on a detached HEAD. */
  branch?: string
  /** Canonical root of the checkout whose pool holds the worktree; `exit` returns the Session there. */
  repositoryRoot: string
}
```

```ts type-equiv
/**
 * Stage of one creation or restoration, reported before it begins: `fetch`
 * fetches the remote base branch of a creation that asks for it; `prepare`
 * validates the request, allocates the checkout directory, and creates the
 * branch, which a restoration creates again only when it is gone; `checkout`
 * writes the files and, for a creation, enters the checkout.
 */
type CreateWorktreePhase = 'fetch' | 'prepare' | 'checkout'
```

```ts type-equiv
/** A removed checkout to check out again at its recorded directory. */
interface RestoreWorktreeRequest {
  /** Canonical checkout directory the worktree had. */
  path: string
  /** Branch the worktree had checked out. */
  branch: string
  /** Commit the branch started from; a branch that no longer exists is created again here. */
  baseCommit: string
  /** Canonical root of the source checkout. */
  repositoryRoot: string
}
```

```ts type-equiv
/** Outcome of one restoration. */
interface RestoredWorktree {
  /** Checkout directory, present again. */
  path: string
  /** Whether the branch no longer existed and was created again at the base commit, without the commits it had gained. */
  branchRecreated: boolean
}
```

```ts type-equiv
/** One checkout in a Session's log and whether that Session, rather than a fork ancestor, created it. */
interface WorktreeCreation {
  readonly worktree: CreatedWorktree
  /** False for a creation inside the fork-inherited prefix. */
  readonly owned: boolean
}
```

```ts type-equiv
/** Process-local state of one archive-triggered cleanup of a checkout. */
interface WorktreeCleanup {
  /** Monotonic attempt number within this Host lifetime; a Remote waits on a specific one. */
  readonly revision: number
  /**
   * `scheduled` until the background inspection ends; `retained` when a use,
   * policy, or Git state keeps the checkout; `removed` after `git worktree
   * remove`; `failed` when removal threw and may have left a partial directory.
   */
  readonly status: 'scheduled' | 'retained' | 'removed' | 'failed'
}
```

<a id="session-worktrees"></a>

## Session worktrees

A new Session can start in a worktree. `ctx.worktrees.request` records the choice as a `plugin:worktree/request` record that names the base branch, or HEAD, and an optional new branch name; until the Session's first turn starts, a later request replaces it and `cancel` withdraws it. A record that an earlier release wrote as `plugin:client-ui-forge/worktree` reads the same way. The `forgeWorktree` [Session projection](session-projection.md) folds these records with the Session's turns, steps, and directory changes, and publishes the created worktree in the Session summary while the Session works inside it.

The service creates the requested worktree at one of two points. A consumer that lets a message wait calls `ctx.worktrees.holdTurn` from its `agent/inbox/inserted` listener, as the [worktree surfaces](#worktree-surfaces) do: while the Agent is idle, the service holds the message's turn with maintenance of the [Agent](../../packages/core/agent/README.md) that starts before the delivery wakes the Agent, creates the worktree, and after a failed or stopped attempt waits for `retry` or for the request's withdrawal. For a Session that works in its created worktree the hold checks that worktree and, when its directory is gone, waits until `restoreMissing` checks it out again or `continueInProject` moves the Session to the source checkout. In a composition without such a consumer no message waits. The first step proposal creates the worktree for a message that no hold took. `request` and `cancel` reject once the first turn has started or the worktree exists. Outside a hold, `restoreMissing` and `continueInProject` run as maintenance of the Session's Agent, so a message from another client waits for them.

`sessionState` reports the open request, the created worktree, a running creation or restoration, the last failed attempt, the missing worktree, and what a message waits for; `worktree/session-changed` announces each change. `inspectSource` reads the checkout a new worktree would start from and whether the Session's sandbox lets one be created there, `checkMissing` records whether the worktree the Session works in is gone, and `baseBranches` lists the branches a worktree can start from. Each query runs Git under the Session's sandbox policy within `queryTimeoutMs`.

```ts type-equiv
/** The worktree a Session requested before its first step, created, and entered. */
interface SessionWorktree {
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
```

```ts type-equiv
/** Payload of the `plugin:worktree/request` record. */
type SessionWorktreeRecord =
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
```

```ts type-equiv
/** One open worktree request. */
interface SessionWorktreeRequest {
  /**
   * Base: the full name of a local or remote-tracking branch, a short branch name that earlier releases recorded, or
   * null for HEAD of the source checkout. A remote-tracking branch is fetched before each attempt that does not skip it.
   */
  readonly from: string | null
  /** New branch name the user chose, which every attempt uses, or null for a generated name per attempt. */
  readonly name: string | null
}
```

```ts type-equiv
/** Why the checkout a Session works in cannot host a new worktree. */
type SessionWorktreeBlocker =
  /** The Session's sandbox cannot write the checkout or its Git directory, as for a linked worktree outside the writable root. */
  | 'outside-writable-root'
  /** The Session runs read-only. */
  | 'read-only'
```

```ts type-equiv
/** One running creation of a requested worktree. */
interface SessionWorktreeCreation {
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
```

```ts type-equiv
/** One running restoration of the removed worktree a Session works in. */
interface SessionWorktreeRestoration {
  /** Running step: `prepare` registers the checkout again, creating a missing branch, then `checkout` writes the files. */
  readonly phase: Exclude<CreateWorktreePhase, 'fetch'>
}
```

```ts type-equiv
/** The last attempt to create the requested worktree for a message, which failed. */
interface SessionWorktreeFailure {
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
```

```ts type-equiv
/**
 * What a message waits for before its turn starts: the creation of the
 * requested worktree, or the restoration or leaving of the removed worktree
 * the Session works in.
 */
type SessionWorktreeWaiting = 'creation' | 'restoration'
```

```ts type-equiv
/** The recorded worktree whose directory is missing, invalid, or incompletely restored. */
interface MissingSessionWorktree {
  /** Whether its branch exists, or null when an incomplete restoration cannot inspect it. */
  readonly branchExists: boolean | null
}
```

```ts type-equiv
/** The request, creation, and restoration of the worktree one Session starts in, as `sessionState` reports them. */
interface SessionWorktreeState {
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
```

```ts type-equiv
/** The checkout a Session works in, as the source of a new worktree. */
interface WorktreeSource {
  /** Checked-out branch, or null when HEAD is detached. */
  readonly branch: string | null
  /** Abbreviated commit HEAD names, or null while the checked-out branch has no commit. */
  readonly commit: string | null
  /** Why the checkout cannot host a new worktree under the Session's sandbox policy, or null when it can. */
  readonly blocker: SessionWorktreeBlocker | null
}
```

```ts type-equiv
/** A branch a new worktree can start from. */
interface WorktreeBaseBranch {
  /** Full ref name: `refs/heads/<branch>` or `refs/remotes/<remote>/<branch>`. */
  readonly ref: string
  /** The ref without `refs/heads/` or `refs/remotes/`, such as `master` or `origin/master`. */
  readonly name: string
}
```

```ts type-equiv
/** A remote's default branch, which `refs/remotes/<remote>/HEAD` names. */
interface WorktreeRemoteDefault extends WorktreeBaseBranch {
  /** Remote the branch belongs to; it may contain `/`. */
  readonly remote: string
}
```

```ts type-equiv
/** Remote-tracking branches of one remote, without its default branch. */
interface WorktreeRemoteBranches {
  /** Remote name such as `origin`; it may contain `/`. */
  readonly name: string
  /** The remote's distinct URLs as Git configures them, fetch URL first; a URL can carry credentials. */
  readonly urls: readonly string[]
  /** Branches named `<remote>/<branch>`, most recently committed first, at most `maxBaseBranches`. */
  readonly branches: readonly WorktreeBaseBranch[]
}
```

```ts type-equiv
/** Branches offered as the base of a new worktree whose names contain a query. */
interface WorktreeBases {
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
```

<a id="worktree-surfaces"></a>

## Worktree surfaces

`ctx.worktreeUi` is the Host Remote of the [worktree surfaces](../../packages/experimental/client-ui-worktree/README.md#use-this-package): the New Session option, the creation card in the conversation, and the worktree settings. Following a Session streams a `WorktreeUiState`: the Session's directory, the checkout a new worktree would start from while the request can still change, why that checkout cannot host one, and the facts `ctx.worktrees.sessionState` reports. The Remote reads the checkout again on `revisit`, which the option calls when the window regains focus, and for `requestFromCheckout`, which records a request from the branch the checkout has when the option is checked. It forwards the option's other requests and the card's actions to the service, gives each `WORKTREE_*` code a surface tells apart a `worktreeUi/*` Remote error, names each remote's repository by the path of its fetch URL, or by the URL without its user information when it has no path, so that credentials in a URL stay on the Host, and calls `ctx.worktrees.holdTurn` for each message that enters a Session's next-turn queue. Stopping the Remote lets waiting messages go on. In the Session list the surfaces mark a Session that works in the worktree it started in with a branch icon in its row and the worktree's branch and base in the row's hover card; both read the `forgeWorktree` value of the Session summary, so a listed Session opens no stream.

```ts type-equiv
/** Inspection result for the checkout a Session works in, as the source of a new worktree. */
type WorktreeUiCheckout =
  /** Not inspected: before the first inspection, and for a Session whose worktree request can no longer change. */
  | { readonly state: 'pending' }
  /** The current directory is not inside a Git checkout. */
  | { readonly state: 'none' }
  /** Git could not run or reported an error. */
  | { readonly state: 'failed'; readonly message: string }
  /** The checked-out branch, or null when HEAD is detached, and the abbreviated commit HEAD names, or null without a commit. */
  | { readonly state: 'ready'; readonly checkout: { readonly branch: string | null; readonly commit: string | null } }
```

```ts type-equiv
/** Why the Session's checkout cannot host a new worktree. */
type WorktreeUiBlocker =
  /** The current directory is not inside a Git checkout. */
  | 'not-git'
  | SessionWorktreeBlocker
```

```ts type-equiv
/** Worktree facts of one Session as the surfaces read them. */
interface WorktreeUiWorktree extends SessionWorktreeState {
  /** Why the checkout cannot host a worktree, or null when it can, before the first inspection, and after a failed one. */
  readonly blocker: WorktreeUiBlocker | null
}
```

```ts type-equiv
/** Everything the worktree surfaces show for one Session. */
interface WorktreeUiState {
  /** Current working directory of the Session. */
  readonly directory: string
  /** Inspection result for `directory`. */
  readonly checkout: WorktreeUiCheckout
  /** Worktree request and creation state. */
  readonly worktree: WorktreeUiWorktree
}
```

```ts type-equiv
/** Remote-tracking branches of one remote, without its default branch. */
interface WorktreeUiRemoteBranches {
  /** Remote name such as `origin`; it may contain `/`. */
  readonly name: string
  /**
   * The path of the remote's fetch URL without scheme, user, host, and a trailing `.git`, such as `owner/name`; a
   * local path as Git configures it; or null without a URL.
   */
  readonly repository: string | null
  /** Branches named `<remote>/<branch>`, most recently committed first. */
  readonly branches: readonly WorktreeBaseBranch[]
}
```

```ts type-equiv
/** Branches offered as the base of a new worktree whose names contain a query. */
interface WorktreeUiBases {
  /** Checked-out branch, or null when HEAD is detached or its name does not contain the query. */
  readonly current: WorktreeBaseBranch | null
  /** Default branch of each remote that names one with `refs/remotes/<remote>/HEAD`, in remote order. */
  readonly defaults: readonly WorktreeRemoteDefault[]
  /** Other local branches, most recently committed first. */
  readonly local: readonly WorktreeBaseBranch[]
  /**
   * Remote-tracking branches of each configured remote in remote order: the remote the checked-out branch tracks,
   * then `origin`, then the others as Git lists them. Remotes without a matching branch are left out.
   */
  readonly remotes: readonly WorktreeUiRemoteBranches[]
}
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworktrees--worktreeservice"></a>

### `ctx.worktrees` — `WorktreeService`

Creates retained Git worktrees under the mounted filesystem and sandbox providers, moves Sessions into and out of them, records each creation and entry in the Session log, and reclaims a clean, unreferenced checkout when the Session that created it is archived. It also keeps the worktree a Session requests before it starts: the request is a log record, the worktree is created while the Session's first message waits or at its first step proposal, and a message waits again while that worktree is gone.

```ts cordis-catalog
/**
 * Create a fresh branch and checkout at a pinned local revision, then enter it. A request that asks to fetch
 * first fetches its remote-tracking branch, only that branch and without tags, then pins the fetched commit.
 * Existing branches or checkout paths fail. Uncommitted files stay in the source checkout.
 * Checkout disables configured clean, smudge, and process filters without changing Git config.
 * Repository-local replacement refs still apply; baseCommit reports the resolved object name.
 * The new checkout becomes current only after Git setup succeeds. Failures may retain newly
 * allocated Git/filesystem artifacts; no branch or checkout is removed automatically.
 * @param agent - caller whose current directory selects the source repository and file policy.
 * @param request - optional new name, local revision, and fetch switch; defaults are generated name, HEAD, and no fetch.
 * @param signal - cancellation of lookup, creation, and working-directory publication.
 * @param onPhase - receives each stage before it begins; it must not throw.
 * @returns canonical checkout path, branch name, pinned commit, and source repository root.
 * @throws {WorktreeError} for an invalid request, a fetch request whose `from` is not a remote-tracking branch of a
 *   configured remote, an existing branch or path, or a failed, oversized, or timed-out command, including the
 *   fetch; a failure after allocation keeps its `name` and `code` and adds retained-artifact context.
 */
async create( agent: Agent, request: CreateWorktreeRequest = {}, signal?: AbortSignal, onPhase?: (phase: CreateWorktreePhase) => void, ): Promise<CreatedWorktree>

/**
 * Check out a removed worktree again at its recorded directory: its branch
 * when the branch still exists, otherwise a new branch of the same name at
 * `baseCommit`. Only the missing target's unlocked registration is removed, and an
 * existing directory fails. Changes that were never committed are not
 * recovered. Checkout disables configured clean, smudge, and process filters,
 * as creation does. The calling Session's working directory does not change.
 * Failures may retain newly allocated Git/filesystem artifacts.
 * @param agent - caller whose sandbox policy confines the commands.
 * @param request - recorded directory, branch, base commit, and source repository root.
 * @param signal - cancellation of the restoration.
 * @param onPhase - receives each stage before it begins, never `fetch`; it must not throw.
 * @returns the directory and whether the branch was created again.
 * @throws {WorktreeError} for an invalid request, an existing path, a locked registration, or a failed, oversized,
 *   or timed-out command; a failure after allocation keeps its `name` and `code` and adds retained-artifact context.
 */
async restore( agent: Agent, request: RestoreWorktreeRequest, signal?: AbortSignal, onPhase?: (phase: Exclude<CreateWorktreePhase, 'fetch'>) => void, ): Promise<RestoredWorktree>

/**
 * Move the calling Session into an existing worktree in the pool of the checkout it works in. The
 * directory `name` selects must lie inside that pool and be a registered worktree of the repository;
 * neither Git state nor files change. The Session's log records the entry, so {@link exit} returns it to
 * the checkout it entered from. Archiving the Session never removes a checkout it only entered.
 * @param agent - caller whose current directory selects the checkout and its pool.
 * @param request - name of the worktree inside the pool.
 * @param signal - cancellation of lookup and of the working-directory change.
 * @returns the entered checkout, its branch, and the checkout the Session entered from.
 * @throws {WorktreeError} `WORKTREE_INVALID_ARGUMENT` for a name that is not a relative path inside the pool,
 *   `WORKTREE_NOT_FOUND` when the pool holds no registered worktree of that name, a command failure, and
 *   `WORKTREE_UNAVAILABLE` after service disposal; or the working-directory service's error when the
 *   registered directory no longer exists.
 */
async enter(agent: Agent, request: EnterWorktreeRequest, signal?: AbortSignal): Promise<EnteredWorktree>

/**
 * Return the calling Session from the worktree it works in to the checkout it entered that worktree
 * from: the source checkout of a creation, or the checkout whose pool holds an entered worktree. The
 * worktree is the recorded creation or entry, the Session's own or fork-inherited, with the longest
 * directory containing the Session's current directory. Its checkout and branch remain.
 * @param agent - caller whose current directory lies in a recorded worktree.
 * @param signal - cancellation of directory validation and of the working-directory change.
 * @returns the worktree the Session left; the Session now works in its `repositoryRoot`.
 * @throws {WorktreeError} `WORKTREE_NOT_ENTERED` when no recorded worktree contains the current directory and
 *   `WORKTREE_UNAVAILABLE` after service disposal, or the working-directory service's error when the source
 *   checkout no longer exists.
 */
async exit(agent: Agent, signal?: AbortSignal): Promise<CreatedWorktree | EnteredWorktree>

/**
 * Read the archive cleanup of a Session's created checkout; waiting never
 * starts one. Absent without the Workspace and query providers.
 * @param sessionId - archived Session whose cleanup is read; reading neither loads nor resumes it.
 * @param revision - null reads at once; a matching revision waits for that attempt to settle.
 * @returns the attempt state, or null when none exists, the revision was superseded, or the service is stopping.
 */
async cleanupOf(sessionId: SessionId, revision: number | null): Promise<WorktreeCleanup | null>

/**
 * Read the request, creation, and restoration of the worktree a Session starts in. Each
 * `worktree/session-changed` event announces that the answer may have changed.
 * @param session - Session to read.
 * @returns the state; `missing` is what the last {@link WorktreeService.checkMissing} found while the Session
 * still works in its worktree.
 */
sessionState(session: Session): SessionWorktreeState

/**
 * Inspect the checkout a Session works in as the source of a new worktree. Git reads refs and configuration
 * under the Session's sandbox policy, each query within `queryTimeoutMs`.
 * @param session - Session whose current directory is inspected.
 * @param signal - cancellation of the inspection.
 * @returns the checked-out branch, the commit, and why the Session's sandbox blocks a new worktree, or undefined
 * outside a Git checkout.
 * @throws {WorktreeError} for a failed, oversized, or timed-out command, and `WORKTREE_UNAVAILABLE` after service disposal.
 */
async inspectSource(session: Session, signal: AbortSignal): Promise<WorktreeSource | undefined>

/**
 * Check whether the worktree a Session started in and works in is gone, and whether its branch still exists.
 * {@link WorktreeService.sessionState} reports the answer until the next check or a restoration replaces it;
 * a change is announced with `worktree/session-changed`. A Session that changes directory during the check gets
 * no answer.
 * @param session - Session to check.
 * @param signal - cancellation of the check.
 * @returns the unavailable worktree, or null for a valid checkout, a Session working elsewhere, and a Session that
 * moved during the check.
 * @throws when the filesystem or Git cannot answer; `sessionState` then reports no missing worktree, so no surface
 * offers a restoration.
 */
async checkMissing(session: Session, signal: AbortSignal): Promise<MissingSessionWorktree | null>

/**
 * List the branches that can start a worktree of the checkout a Session works in: the checked-out branch, each
 * remote's default branch, other local branches, and each remote's other remote-tracking branches, remotes in the
 * order the remote the checked-out branch tracks, `origin`, then the others.
 * @param session - Session whose checkout is read.
 * @param query - text the branch names must contain, ignoring case; empty for every branch.
 * @param signal - cancellation of the listing.
 * @returns the branches, at most `maxBaseBranches` local branches and `maxBaseBranches` per remote, most recently
 * committed first.
 * @throws {WorktreeError} `WORKTREE_NOT_A_CHECKOUT` outside a checkout, `WORKTREE_OUTPUT_TOO_LARGE` when the listed
 *   refs exceed `maxBaseListBytes`, and a failed or timed-out command.
 */
async baseBranches(session: Session, query: string, signal: AbortSignal): Promise<WorktreeBases>

/**
 * Request that a Session start in a new worktree, replacing an open request: the worktree is created on the
 * branch `name`, or on a generated branch per attempt when it is null, from `from`, or from HEAD of the current
 * checkout when it is null, while the Session's first message waits ({@link WorktreeService.holdTurn}) or at its
 * first step proposal; a remote-tracking `from` is fetched first. A message that already waits after a failed or
 * stopped attempt keeps waiting for {@link WorktreeService.retry}.
 * @param session - Session without a started turn.
 * @param from - full name of a local or remote-tracking base branch, or null for HEAD.
 * @param name - new branch name, or null to generate one per attempt.
 * @param signal - cancellation of the branch name check.
 * @throws {WorktreeError} `WORKTREE_INVALID_ARGUMENT` when `from` is empty or `name` is no valid branch name;
 *   `WORKTREE_ALREADY_EXISTS` when the checkout has a local branch named `name`; `WORKTREE_NOT_A_CHECKOUT` when a
 *   name is checked outside a checkout; `WORKTREE_SESSION_STARTED` after a turn started or the worktree was
 *   created; `WORKTREE_SESSION_BUSY` while the worktree is being created.
 */
async request(session: Session, from: string | null, name: string | null, signal: AbortSignal): Promise<void>

/**
 * Withdraw the open worktree request of a Session with its failed attempt, which lets a waiting message go on in
 * the current checkout; without a request the Session is unchanged.
 * @param session - Session without a started turn.
 * @throws {WorktreeError} `WORKTREE_SESSION_STARTED` after a turn started or the worktree was created;
 *   `WORKTREE_SESSION_BUSY` while the worktree is being created.
 */
cancel(session: Session): void

/**
 * Stop the creation a message of the Session waits for; the message keeps waiting with the request still open.
 * Without such a creation the Session is unchanged.
 * @param session - Session whose creation stops.
 */
stopCreation(session: Session): void

/**
 * Make another attempt, on the requested branch name or a new generated one, at the worktree a message of the
 * Session waits for after a failed or stopped attempt.
 * @param session - Session whose message waits.
 * @param fetch - false skips fetching a remote-tracking base branch for this attempt, which then starts from the
 * commit last fetched.
 * @throws {WorktreeError} `WORKTREE_NOT_WAITING` when no message waits or an attempt is running.
 */
retry(session: Session, fetch: boolean): void

/**
 * Check the worktree a Session started in out again at its recorded directory when that directory is gone: its
 * branch when the branch still exists, otherwise a new branch of the same name at the base commit. Changes that
 * were never committed are not recovered. Runs as Agent maintenance, inside the wait of a message that waits for
 * the restoration, which then goes on; a worktree whose directory is usable is left unchanged and is no longer
 * reported as missing.
 * @param agent - Agent of the Session whose worktree directory is gone.
 * @param signal - cancellation, which aborts the restoration.
 * @throws {WorktreeError} `WORKTREE_NOT_REQUESTED` without a created worktree; `WORKTREE_SESSION_BUSY` while the
 *   Agent has other work; {@link WorktreeService.restore}'s failures when Git fails.
 */
async restoreMissing(agent: Agent, signal: AbortSignal): Promise<void>

/**
 * Move a Session from the worktree it started in to the source checkout that worktree came from. Runs as Agent
 * maintenance, inside the wait of a message that waits for the removed worktree, which then goes on.
 * @param agent - Agent of a Session with a created worktree.
 * @param signal - cancellation of the directory change.
 * @throws {WorktreeError} `WORKTREE_NOT_REQUESTED` without a created worktree; `WORKTREE_SESSION_BUSY` while the
 *   Agent has other work; or the working-directory service's error when the source checkout no longer exists.
 */
async continueInProject(agent: Agent, signal: AbortSignal): Promise<void>

/**
 * Hold the turn of a message entering a Session's next-turn queue while the Session's requested worktree does not
 * exist yet, or while the worktree the Session works in is checked and, when gone, until it is restored or left.
 * Call it from an `agent/inbox/inserted` listener: the message is entering, so the delivery has not woken the
 * Agent yet and its wake waits for the hold. The caller offers what ends a wait: {@link WorktreeService.retry},
 * {@link WorktreeService.cancel}, {@link WorktreeService.restoreMissing}, and
 * {@link WorktreeService.continueInProject}. A message for the next step, such as a notice another plugin queues,
 * opens no turn and gets no hold, and neither does a message of an Agent with other work.
 * @param agent - Agent whose inbox receives the message.
 * @param message - the entering message.
 * @param signal - ends the hold when the caller stops, after which the message goes on.
 */
holdTurn(agent: Agent, message: UserMessage, signal: AbortSignal): void
```

Types: [Agent](core.md) · [Session](session.md) · [SessionId](core.md) · [UserMessage](session.md)

Source: [`packages/experimental/worktree/src/index.ts`](../../packages/experimental/worktree/src/index.ts)

<a id="ctxworktreeui--worktreeuicontroller"></a>

### `ctx.worktreeUi` — `WorktreeUiController`

Serves the worktree surfaces. Following a Session reads the request, creation, and restoration of the worktree it starts in from `ctx.worktrees`, inspects the checkout of its current directory using the Session's permissions while its request can still change, and checks whether its worktree is gone, until the last follower of that Session leaves. While the Remote is mounted, a message entering a Session's next-turn queue waits for the requested worktree, or for the restoration or leaving of a removed one, as `ctx.worktrees.holdTurn` describes; stopping the Remote lets waiting messages go on.

```ts cordis-catalog
/**
 * Stream the worktree state of a Session: the current state first, then each later state. Intermediate states may
 * be skipped when the reader is slower than the updates. The stream ends when `signal` aborts or the Remote stops.
 * @param session - Session to follow.
 * @param signal - ends the stream.
 * @returns worktree states in publication order.
 */
@Remote({ mode: 'stream' }) async *follow(session: Session, signal: AbortSignal): AsyncIterable<WorktreeUiState>

/**
 * Inspect the checkout of a followed Session again, which picks up a change made outside the Session, such as a
 * branch switched in a terminal. Followers receive the state it finds.
 * @param session - Session whose state a reader follows.
 * @param signal - request cancellation.
 * @returns the state after the inspection, or null while no reader follows the Session.
 */
@Remote async revisit(session: Session, signal: AbortSignal): Promise<WorktreeUiState | null>

/**
 * Read or await the worktree service's archive cleanup of the Session's checkout.
 * @param sessionId - Session whose cleanup is visible to the caller; reading neither loads nor resumes it.
 * @param revision - null reads now; a matching revision waits for completion.
 * @returns the cleanup state, or null without an attempt or a current revision.
 */
@Remote async worktreeCleanup(sessionId: SessionId, revision: number | null): Promise<WorktreeCleanup | null>

/**
 * List the branches that can start a worktree of the Session's current checkout: the checked-out branch, each
 * remote's default branch, other local branches, and each remote's other remote-tracking branches. A remote's
 * group names its repository by the path of its fetch URL.
 * @param session - Session whose checkout is read.
 * @param query - text the branch names must contain, ignoring case; empty for every branch.
 * @param signal - request cancellation.
 * @returns the branches, most recently committed first within each group, capped as the worktree service is configured.
 * @throws `worktreeUi/not-a-checkout` outside a checkout; the worktree service's error when Git fails or the listed
 * refs exceed its limit.
 */
@Remote async worktreeBases(session: Session, query: string, signal: AbortSignal): Promise<WorktreeUiBases>

/**
 * Request that the Session start in a new worktree, replacing an open request, as `ctx.worktrees.request` does.
 * @param session - Session without a started turn.
 * @param from - full name of a local or remote-tracking base branch, or null for HEAD.
 * @param name - new branch name, or null to generate one per attempt.
 * @param signal - request cancellation.
 * @throws `worktreeUi/invalid-branch` when `from` is empty; `worktreeUi/invalid-name` when `name` breaks
 * a branch-name rule; `worktreeUi/branch-exists` when the checkout has a local branch named `name`;
 * `worktreeUi/not-a-checkout` when a name is checked outside a checkout; `worktreeUi/session-started` after a
 * turn started or the worktree was created; `worktreeUi/session-busy` while the worktree is being created.
 */
@Remote async requestWorktree(session: Session, from: string | null, name: string | null, signal: AbortSignal): Promise<void>

/**
 * Request that the Session start in a new worktree from the branch its checkout has checked out, or from HEAD
 * while HEAD is detached, on a generated branch name, replacing an open request. The checkout is read for this
 * request, so a branch switched outside the Session after the last published state is the base. Followers then
 * receive the checkout the request read.
 * @param session - Session without a started turn.
 * @param signal - request cancellation.
 * @throws `worktreeUi/not-a-checkout` outside a checkout; `worktreeUi/session-started` after a turn started or
 * the worktree was created; `worktreeUi/session-busy` while the worktree is being created; the worktree service's
 * error when Git fails.
 */
@Remote async requestFromCheckout(session: Session, signal: AbortSignal): Promise<void>

/**
 * Withdraw the open worktree request of a Session with its failed attempt, which lets a waiting message go on in
 * the current checkout; without a request the Session is unchanged.
 * @param session - Session without a started turn.
 * @param signal - request cancellation.
 * @throws `worktreeUi/session-started` after a turn started or the worktree was created;
 * `worktreeUi/session-busy` while the worktree is being created.
 */
@Remote async cancelWorktree(session: Session, signal: AbortSignal): Promise<void>

/**
 * Stop the creation a message of the Session waits for; the message keeps waiting with the request still open.
 * Without such a creation the Session is unchanged.
 * @param session - Session whose creation stops.
 * @param signal - request cancellation.
 */
@Remote async stopCreation(session: Session, signal: AbortSignal): Promise<void>

/**
 * Make another attempt, on the requested branch name or a new generated one, at the worktree a message of the
 * Session waits for after a failed or stopped attempt.
 * @param session - Session whose message waits.
 * @param fetch - false skips fetching a remote-tracking base branch for this attempt, which then starts from the
 * commit last fetched.
 * @param signal - request cancellation.
 * @throws `worktreeUi/not-waiting` when no message waits or an attempt is running.
 */
@Remote async retryWorktree(session: Session, fetch: boolean, signal: AbortSignal): Promise<void>

/**
 * Check out the created worktree of a Session again at its recorded directory when that directory is gone, as
 * `ctx.worktrees.restoreMissing` does: inside the wait of a message that waits for the restoration, which then
 * goes on, else as Agent maintenance.
 * @param session - Session whose worktree directory is gone.
 * @param signal - request cancellation, which aborts the restoration.
 * @throws `worktreeUi/no-worktree` without a created worktree; `worktreeUi/session-busy` while the Session's
 * Agent is not loaded or has other work; `worktreeUi/restore-failed` when the restoration itself fails, such as a
 * failed Git command or another directory at the worktree's path.
 */
@Remote async restoreWorktree(session: Session, signal: AbortSignal): Promise<void>

/**
 * Move a Session from its created worktree to the source checkout the worktree came from, as
 * `ctx.worktrees.continueInProject` does.
 * @param session - Session with a created worktree.
 * @param signal - request cancellation.
 * @throws `worktreeUi/no-worktree` without a created worktree; `worktreeUi/session-busy` while the
 * Session's Agent is not loaded or has other work; the working-directory service's error when the
 * source checkout no longer exists.
 */
@Remote async continueInProject(session: Session, signal: AbortSignal): Promise<void>
```

Types: [Session](session.md) · [SessionId](core.md)

Source: [`packages/experimental/client-ui-worktree/src/index.ts`](../../packages/experimental/client-ui-worktree/src/index.ts)

<a id="worktree-events"></a>

### `worktree/*` events

<a id="worktreecleanup--emit"></a>

#### `worktree/cleanup` — emit

A cleanup attempt changed state. Fires once at admission with `scheduled` and once at settlement with the final status.

```ts cordis-catalog
/**
 * A cleanup attempt changed state. Fires once at admission with
 * `scheduled` and once at settlement with the final status.
 * @param info - the archived Session, the checkout, and the attempt state.
 * @mode emit
 */
'worktree/cleanup'(info: { sessionId: SessionId; path: string; cleanup: WorktreeCleanup }): void
```

Types: [SessionId](core.md)

Source: [`packages/experimental/worktree/src/archive.ts`](../../packages/experimental/worktree/src/archive.ts)

<a id="worktreesession-changed--emit"></a>

#### `worktree/session-changed` — emit

What `sessionState` reports for a Session may have changed: its request, its created worktree, a creation or restoration and its step, the failure a waiting message saw, the wait itself, or the missing worktree. A directory change that takes the Session out of its worktree is not announced; `workspace-root/change` reports it.

```ts cordis-catalog
/**
 * What `sessionState` reports for a Session may have changed: its request, its created worktree, a creation or
 * restoration and its step, the failure a waiting message saw, the wait itself, or the missing worktree. A
 * directory change that takes the Session out of its worktree is not announced; `workspace-root/change` reports it.
 * @param session - Session whose state to read again.
 * @mode emit
 */
'worktree/session-changed'(session: Session): void
```

Types: [Session](session.md)

Source: [`packages/experimental/worktree/src/index.ts`](../../packages/experimental/worktree/src/index.ts)
<!-- END GENERATED cordis-surface -->
