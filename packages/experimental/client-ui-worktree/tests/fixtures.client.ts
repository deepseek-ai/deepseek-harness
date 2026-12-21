/** Worktree state builders and hand-fed streams shared by the browser-side tests. */

import { vi } from 'vitest'
import type { Mock } from 'vitest'
import type {
  SessionWorktree, SessionWorktreeCreation, SessionWorktreeFailure,
} from '@deepseek-ai/dsh-experimental-worktree/types'
import type { WorktreeUiState, WorktreeUiWorktree } from '../src/types.ts'

/** The checked-out branch and abbreviated commit of a ready checkout. */
type ReadyCheckout = Extract<WorktreeUiState['checkout'], { state: 'ready' }>['checkout']

/** Worktree a Session created at `/work/repo-dsh` from the checkout `/work/repo`, on a new branch started from `main`. */
export function created(overrides: Partial<SessionWorktree> = {}): SessionWorktree {
  return { path: '/work/repo-dsh', branch: 'dsh/0a1b2c3d', from: 'main', baseCommit: 'c'.repeat(40), repositoryRoot: '/work/repo', ...overrides }
}

/** Running creation of the branch `dsh/0a1b2c3d` from `main`, in its preparation step, that a message waits for. */
export function creation(overrides: Partial<SessionWorktreeCreation> = {}): SessionWorktreeCreation {
  return { phase: 'prepare', branch: 'dsh/0a1b2c3d', from: 'main', fetch: false, held: true, ...overrides }
}

/** Failed attempt to create the branch `dsh/0a1b2c3d` from `main`, in its preparation step. */
export function failure(overrides: Partial<SessionWorktreeFailure> = {}): SessionWorktreeFailure {
  return { branch: 'dsh/0a1b2c3d', from: 'main', fetch: false, phase: 'prepare', message: 'fatal: invalid reference: main', exists: false, ...overrides }
}

/**
 * Worktree facts of a Session that can no longer request a worktree, has no blocker, and has no creation, failure,
 * worktree, or waiting message.
 */
export function worktree(overrides: Partial<WorktreeUiWorktree> = {}): WorktreeUiWorktree {
  return {
    editable: false, blocker: null, namePrefix: 'dsh-', request: null, created: null, creation: null, failure: null, missing: null,
    restoration: null, waiting: null, ...overrides,
  }
}

/** Worktree state of `/work/repo` checked out on `main` at `0a1b2c3`, without a request or a worktree. */
export function ready(overrides: Partial<WorktreeUiState> = {}, checkoutOverrides: Partial<ReadyCheckout> = {}): WorktreeUiState {
  return {
    directory: '/work/repo',
    checkout: { state: 'ready', checkout: { branch: 'main', commit: '0a1b2c3', ...checkoutOverrides } },
    worktree: worktree(),
    ...overrides,
  }
}

/**
 * Worktree state of a Session that waits to start in a worktree requested from `from` on the branch `name`, or on a
 * generated branch for null, with further worktree facts.
 */
export function requested(from: string | null = 'main', overrides: Partial<WorktreeUiWorktree> = {}, name: string | null = null): WorktreeUiState {
  return ready({ worktree: worktree({ editable: true, request: { from, name }, ...overrides }) })
}

/**
 * Worktree state of a Session that works in the worktree it created at `/work/repo-dsh` after that directory was removed.
 * @param branchExists - whether the worktree's branch remains.
 * @param waiting - whether a message waits for the worktree to be restored or left.
 * @param overrides - further worktree facts, such as a running restoration.
 */
export function removed(
  branchExists: boolean | null = true, waiting = false, overrides: Partial<WorktreeUiWorktree> = {},
): WorktreeUiState {
  return ready({
    directory: '/work/repo-dsh',
    checkout: { state: 'pending' },
    worktree: worktree({ created: created(), missing: { branchExists }, waiting: waiting ? 'restoration' : null, ...overrides }),
  })
}

/** A Host stream the test feeds by hand: frames, a failure, an end, and the disposal the reader asks for. */
export interface FedStream<F> extends AsyncIterable<F> {
  /** The signal the reader opened the stream with. */
  readonly signal: AbortSignal | undefined
  /** Called once for each disposal the reader asked for. */
  readonly disposed: Mock<() => void>
  /** Deliver one frame. */
  push(frame: F): void
  /** End the stream with a failure. */
  fail(error: unknown): void
  /** End the stream. */
  close(): void
  /** What the reader calls to close the stream. */
  dispose(): void
}

/**
 * Open a hand-fed Host stream.
 * @param signal - the signal the reader opened the stream with.
 * @returns the stream and its controls.
 */
export function feed<F = WorktreeUiState>(signal?: AbortSignal): FedStream<F> {
  const queue: F[] = []
  let wake: (() => void) | undefined
  let closed = false
  let failed: { readonly error: unknown } | undefined
  const stream: FedStream<F> = {
    signal,
    disposed: vi.fn<() => void>(),
    push(frame: F) { queue.push(frame); wake?.() },
    fail(error: unknown) { failed = { error }; wake?.() },
    close() { closed = true; wake?.() },
    dispose() { stream.disposed(); closed = true; wake?.() },
    async *[Symbol.asyncIterator](): AsyncIterator<F> {
      while (true) {
        const next = queue.shift()
        if (next !== undefined) { yield next; continue }
        if (failed !== undefined) throw failed.error
        if (closed) return
        await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
      }
    },
  }
  return stream
}

/** Let the promise reactions that are ready, and the timers due now, run. */
export async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}
