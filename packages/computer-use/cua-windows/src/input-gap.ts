/** Cordis defaults for Windows actions that wait for desktop input to pause. */
// Native providers own their input admission configuration independently.
/* jscpd:ignore-start */
import Schema from '@deepseek-ai/schemastery'

function inputGapSchema(quietForMs: number, maxWaitMs: number, events: 'keyboard' | 'all') {
  const milliseconds = () => Schema.number().step(1).min(1).max(2 ** 31 - 1)
  return Schema.object({
    quietForMs: milliseconds().default(quietForMs),
    maxWaitMs: milliseconds().default(maxWaitMs),
    events: Schema.union([Schema.const('keyboard'), Schema.const('all')]).default(events),
  }).default({})
}

/** Resolve the three action policies used by the helper and its model guidance. */
export const InputGapConfig = Schema.object({
  show: Schema.union([Schema.const('off'), inputGapSchema(500, 2000, 'keyboard')]).default('off'),
  activate: inputGapSchema(1000, 4000, 'keyboard'),
  useSystemInput: inputGapSchema(500, 1000, 'all'),
}).default({})
/* jscpd:ignore-end */
