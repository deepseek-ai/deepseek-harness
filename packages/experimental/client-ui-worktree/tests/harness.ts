import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createToolResultMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { repository } from '../../worktree/tests/harness.ts'
import { open, scratch } from '../../worktree/tests/session-harness.ts'
import type { Opened, SandboxRecord } from '../../worktree/tests/session-harness.ts'
import WorktreeUiController from '../src/index.ts'
import type { WorktreeUiState } from '../src/index.ts'

export { git } from '../../worktree/tests/harness.ts'
export { commitAt, queued, rejectionOf, sendPrompt, settle, startInWorktree, startTurn } from '../../worktree/tests/session-harness.ts'

/**
 * Count the checkout inspections that reached the sandbox: each starts with one `rev-parse --show-toplevel`
 * for a Session that works outside a created worktree.
 * @param record - sandbox record.
 * @returns the number of inspections.
 */
export function inspections(record: SandboxRecord): number {
  return record.calls.filter(call => call.argv.includes('--show-toplevel')).length
}

/**
 * Append one tool result, as the Agent loop does after a tool of the step ran.
 * @param session - live Session receiving the event.
 * @param callId - id of the answered tool call.
 */
export function toolResult(session: Session, callId: string): void {
  session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({ callId: brandString<ToolCallId>(callId), content: [{ type: 'text', text: '' }], isError: false }),
  }, { surfaceOp: 'append' })
}

/**
 * The worktree service's test composition with the worktree surfaces' Remote, which holds the turn of each entering
 * message in place of the service harness's own holder.
 */
export interface Bench extends Opened {
  /** Fiber of the worktree surfaces' Remote. */
  readonly ui: ReturnType<Context['plugin']>
}

/** A stream reader of the worktree surfaces' Remote that keeps every state it has pulled. */
export interface Follower {
  readonly states: WorktreeUiState[]
  /** Pull states until one satisfies `predicate`, checking the states already pulled first. */
  until: (predicate: (state: WorktreeUiState) => boolean) => Promise<WorktreeUiState>
  /** Pull states until one that this call pulls satisfies `predicate`. */
  next: (predicate: (state: WorktreeUiState) => boolean) => Promise<WorktreeUiState>
  /** Abort the stream and wait for it to end. */
  stop: () => Promise<void>
}

/**
 * Start reading `ctx.worktreeUi.follow(session)`.
 * @param ctx - composition that provides `worktreeUi`.
 * @param session - Session to follow.
 * @returns the reader.
 */
export function follow(ctx: Context, session: Session): Follower {
  const controller = new AbortController()
  const iterator = ctx.worktreeUi.follow(session, controller.signal)[Symbol.asyncIterator]()
  const states: WorktreeUiState[] = []
  const pull = async (predicate: (state: WorktreeUiState) => boolean): Promise<WorktreeUiState> => {
    while (true) {
      const next = await iterator.next()
      if (next.done === true) throw new Error('worktree stream ended')
      states.push(next.value)
      if (predicate(next.value)) return next.value
    }
  }
  return {
    states,
    async until(predicate) {
      for (const state of states) if (predicate(state)) return state
      return await pull(predicate)
    },
    next: pull,
    async stop() {
      controller.abort()
      await iterator.return?.()
    },
  }
}

/** Fixture factories of one spec file; `cleanup` disposes and removes what they made, newest first. */
export interface Fixtures {
  /** Dispose every composition and stream and remove every directory the factories made. */
  readonly cleanup: () => Promise<void>
  /** A repository with one commit on `main`, inside a private directory. */
  readonly project: () => Promise<string>
  /** A private directory outside any checkout. */
  readonly plain: () => Promise<string>
  /** A {@link Bench} rooted at `cwd`. */
  readonly open: (cwd: string) => Promise<Bench>
  /** A {@link follow} reader of the composition's Session. */
  readonly reader: (opened: Bench) => Follower
}

/**
 * Create the fixture factories of one spec file, which runs `cleanup` after each test.
 * @returns the factories.
 */
export function fixtures(): Fixtures {
  const cleanups: (() => Promise<void>)[] = []
  const directory = async (prefix: string): Promise<string> => {
    const { path, remove } = await scratch(prefix)
    cleanups.push(remove)
    return path
  }
  return {
    async cleanup() {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
    },
    project: async () => await repository(await directory('dsh-worktree-ui-')),
    plain: () => directory('dsh-worktree-ui-plain-'),
    async open(cwd) {
      const opened = await open(cwd, { holds: false })
      cleanups.push(() => opened.ctx.fiber.dispose())
      const ui = opened.ctx.plugin(WorktreeUiController)
      await ui
      return { ...opened, ui }
    },
    reader(opened) {
      const follower = follow(opened.ctx, opened.session)
      cleanups.push(follower.stop)
      return follower
    },
  }
}
