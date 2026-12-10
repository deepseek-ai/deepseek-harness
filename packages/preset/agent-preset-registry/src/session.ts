/**
 * The session-log record of which preset a session actually runs.
 *
 * The creation header names the preset a session STARTED with, and it is
 * deep-frozen because that is a creation fact. A session may still change
 * preset while it is blank, and the effect of that change outlives the blank
 * window: the first turn — and every turn after it — runs under the newly
 * mounted composition. Recording the change is what keeps the log honest, and
 * it is required outright by the repo's model-visible ⟺ logged rule, since the
 * preset decides the tool schemas and prompt sections the model sees.
 *
 * Reconstruction reads the `agentPreset` Session projection, never the header
 * alone.
 *
 * A Session whose log records no preset was written without a roster, for
 * example by an importer or an SDK profile. Its composition is recorded once
 * its Agent starts a turn under a preset, and its preset stays selectable until
 * a turn starts under the recorded one; `agentPresetSelectable` folds that.
 * @module @deepseek-ai/dsh-agent-preset-registry/session
 */

import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * The session's agent preset was recorded after creation: chosen before a
     * turn started under the previously recorded preset, or recorded when a
     * Session without one started a turn. Log-only: it records the composition
     * later turns ran under, so a resumed or forked session rebuilds the same
     * one instead of the header's creation-time value. Subagent restoration
     * reads this saved selection independently of its creator (`dsh-subagent`
     * README, "Restoring child composition").
     */
    'agent-preset/selected': { agentPreset: string }
  }
}

const agentPresetSchema = z.union([z.string(), z.null()])

/** Current Session preset, initialized from its header and advanced by selection events. */
export const agentPresetProjectionDefinition = {
  key: 'agentPreset',
  stateSchema: agentPresetSchema,
  init: header => header.agentPreset ?? null,
  apply: (state, event) => event.type === 'agent-preset/selected'
    ? event.data.agentPreset
    : state,
  wire: { viewSchema: agentPresetSchema, view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'agentPreset', string | null>

/**
 * How far a Session's log has committed to a preset: none recorded, one
 * recorded with no turn started since, or a turn started under the recorded one.
 */
const agentPresetCommitmentSchema = z.enum(['unrecorded', 'recorded', 'started'])

/**
 * Whether the Session's preset can still change. A turn that starts under a
 * recorded preset fixes it for good; a turn that starts while none is recorded
 * fixes nothing, because the log does not name the composition it ran under.
 */
export const agentPresetSelectableProjectionDefinition = {
  key: 'agentPresetSelectable',
  stateSchema: agentPresetCommitmentSchema,
  init: header => header.agentPreset === undefined ? 'unrecorded' : 'recorded',
  apply: (state, event) => {
    if (state === 'started') return state
    if (event.type === 'agent-preset/selected') return 'recorded'
    return event.type === 'turn/start' && state === 'recorded' ? 'started' : state
  },
  wire: { viewSchema: z.boolean(), view: state => state !== 'started' },
  stateVersion: 1,
} satisfies ProjectionDefinition<'agentPresetSelectable', z.infer<typeof agentPresetCommitmentSchema>>
