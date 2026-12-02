/** Host-only projection of the authority inputs committed in a Session's open turn. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { GoalId } from '@deepseek-ai/dsh-goal/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z as zod } from 'zod'

/** Goal identity carried by one goal-sourced `user/message`. */
export interface GoalRoundIdentity {
  readonly goalId: GoalId
  readonly revision: number
  readonly round: number
}

/** Authority inputs committed after the open turn's `turn/start`. */
export interface OpenTurnAuthority {
  /** Whether a `user/message` with source kind `user` was committed in the turn. */
  readonly directHuman: boolean
  /** Distinct identities of the turn's goal-sourced messages, in first-commit order. */
  readonly goalRounds: readonly GoalRoundIdentity[]
}

/** Open-turn authority inputs, or `null` before the first turn and after a `turn/end`. */
export type GoalToolTurnState = OpenTurnAuthority | null

const goalToolTurnStateSchema: zod.ZodType<GoalToolTurnState> = zod.object({
  directHuman: zod.boolean(),
  goalRounds: zod.array(zod.object({
    goalId: zod.string().transform(goalId => brandString<GoalId>(goalId)),
    revision: zod.number(),
    round: zod.number(),
  }).strict()),
}).strict().nullable()

const TURN_STARTED: OpenTurnAuthority = { directHuman: false, goalRounds: [] }

/**
 * Fold one committed event into the open-turn authority inputs. `turn/start`
 * resets the inputs and `turn/end` clears them; messages committed between
 * turns are not recorded.
 * @param state - inputs covering all prior events.
 * @param event - next committed event.
 * @returns the next inputs; the same reference when the event changes nothing.
 */
function applyGoalToolTurn(state: GoalToolTurnState, event: SessionEvent): GoalToolTurnState {
  switch (event.type) {
    case 'turn/start':
      return TURN_STARTED
    case 'turn/end':
      return null
    case 'user/message': {
      if (state === null) return state
      const source = event.data.source
      if (source.kind === 'user') return state.directHuman ? state : { ...state, directHuman: true }
      if (source.kind !== 'goal') return state
      // Session loading validates only the source kind. A loaded goal source without a string id
      // and numeric revision and round matches no goal; skipping it keeps the state schema-valid.
      if (typeof source.goalId !== 'string'
        || !Number.isFinite(source.revision) || !Number.isFinite(source.round)) return state
      if (state.goalRounds.some(seen => seen.goalId === source.goalId
        && seen.revision === source.revision && seen.round === source.round)) return state
      return {
        ...state,
        goalRounds: [...state.goalRounds, { goalId: source.goalId, revision: source.revision, round: source.round }],
      }
    }
    default:
      return state
  }
}

/** Host-only unit read by the goal tools' execution-time authority checks. */
export const goalToolTurnProjectionDefinition = {
  key: 'goalToolTurn',
  stateVersion: 1,
  stateSchema: goalToolTurnStateSchema,
  init: (): GoalToolTurnState => null,
  apply: applyGoalToolTurn,
} satisfies ProjectionDefinition<'goalToolTurn', GoalToolTurnState>
