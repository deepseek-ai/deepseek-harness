/** Browser-safe state of the worktree surfaces and the Remote error codes of their Host. */

import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { SessionWorktreeBlocker, SessionWorktreeState } from '@deepseek-ai/dsh-experimental-worktree/types'

/** Inspection result for the checkout a Session works in, as the source of a new worktree. */
export type WorktreeUiCheckout =
  /**
   * No result: before the first inspection and after a directory change. A Session whose worktree request can no
   * longer change is not inspected, so it keeps the result it had, or stays in this state.
   */
  | { readonly state: 'pending' }
  /** The current directory is not inside a Git checkout. */
  | { readonly state: 'none' }
  /** Git could not run or reported an error. */
  | { readonly state: 'failed'; readonly message: string }
  /** The checked-out branch, or null when HEAD is detached, and the abbreviated commit HEAD names, or null without a commit. */
  | { readonly state: 'ready'; readonly checkout: { readonly branch: string | null; readonly commit: string | null } }

/** Why the Session's checkout cannot host a new worktree. */
export type WorktreeUiBlocker =
  /** The current directory is not inside a Git checkout. */
  | 'not-git'
  | SessionWorktreeBlocker

/** Worktree facts of one Session as the surfaces read them. */
export interface WorktreeUiWorktree extends SessionWorktreeState {
  /** Why the checkout cannot host a worktree, or null when it can, before the first inspection, and after a failed one. */
  readonly blocker: WorktreeUiBlocker | null
}

/** Everything the worktree surfaces show for one Session. */
export interface WorktreeUiState {
  /** Current working directory of the Session. */
  readonly directory: string
  /** Inspection result for `directory`. */
  readonly checkout: WorktreeUiCheckout
  /** Worktree request and creation state. */
  readonly worktree: WorktreeUiWorktree
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A turn of the Session has started, or its worktree was created, so its worktree request can no longer change. */
    'worktreeUi/session-started': Record<string, never>
    /** The requested base branch name is empty. */
    'worktreeUi/invalid-branch': Record<string, never>
    /** The new branch name breaks a branch-name rule. */
    'worktreeUi/invalid-name': Record<string, never>
    /** The checkout already has a local branch of the requested name. */
    'worktreeUi/branch-exists': Record<string, never>
    /** The Session's directory is not inside a Git checkout. */
    'worktreeUi/not-a-checkout': Record<string, never>
    /** The Session has no created worktree. */
    'worktreeUi/no-worktree': Record<string, never>
    /** The Session's Agent is not loaded or has other work, or its worktree is being created. */
    'worktreeUi/session-busy': Record<string, never>
    /** No message of the Session waits for another attempt at its worktree, or an attempt is running. */
    'worktreeUi/not-waiting': Record<string, never>
    /** The removed worktree could not be checked out again; the message carries the reason. */
    'worktreeUi/restore-failed': Record<string, never>
  }
}
