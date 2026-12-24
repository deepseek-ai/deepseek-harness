/** Shared field definitions for the profile default and its independent task rows. */
import z from '@deepseek-ai/schemastery'

/** A task's preference row appends its declared name to this prefix. */
export const SLOT_PREFIX = 'auxiliary-model-'

/** A fixed route requires both provider and model identifiers. */
export const exact = z.object({ provider: z.string().min(1).required(), model: z.string().min(1).required() })

/** An omitted effort delegates to the task's inherited policy. */
export const reasoningEffort = z.string().min(1)
