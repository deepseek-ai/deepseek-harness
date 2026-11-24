import { describe, expect, it } from 'vitest'
import { ToolCallId, type ToolCallBlock } from '@deepseek-ai/dsh-llm'
import type { PendingCall } from '../src/request.ts'
import type { DenialRules, JudgingRules } from '../src/policy.ts'
import { INVALID_VERDICT, InvalidVerdictError, parseVerdict, verdictTool } from '../src/verdict.ts'

// The indices continue earlier calls of the conversation, as the request shows them.
const CALLS: readonly PendingCall[] = [
  { callId: ToolCallId('call-a'), name: 'bash', number: 41 },
  { callId: ToolCallId('call-b'), name: 'write', number: 42 },
]
const ONE = CALLS.slice(0, 1)
/** Every optional denial rule off, as a profile that never set them. */
const RULES: DenialRules = { potentialHarm: false, forbidden: false, unrequested: false, secretReads: false }
const STANDARD = standard(RULES)
const STRICT: JudgingRules = { kind: 'strict' }

/** The standard judging rules with `denials`. */
function standard(denials: DenialRules): JudgingRules {
  return { kind: 'standard', denials }
}

const allow1 = { index: 41, risk: 'low', userApproval: 'direct', outcome: 'allow' }
const allow2 = { index: 42, risk: 'medium', userApproval: 'indirect', rationale: 'Writes the requested file.', outcome: 'allow' }

function call(args: unknown, name = 'verdict'): ToolCallBlock {
  return { type: 'tool-call', id: ToolCallId(`answer-${name}`), name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }
}

function verdicts(...entries: unknown[]): ToolCallBlock[] {
  return [call({ verdicts: entries })]
}

function invalid(toolCalls: readonly ToolCallBlock[], calls: readonly PendingCall[], message: string, judgingRules = STANDARD): void {
  let caught: unknown
  try {
    parseVerdict(toolCalls, calls, judgingRules)
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(InvalidVerdictError)
  expect(caught).toMatchObject({ name: 'InvalidVerdictError', code: INVALID_VERDICT, message })
}

describe('verdictTool', () => {
  type Parameters = { properties: { verdicts: { items: { properties: { outcome: object }; required: string[] } } } }

  it('asks for one list with the fields in decision order', () => {
    const tool = verdictTool(STANDARD)
    expect(tool.name).toBe('verdict')
    expect(tool.parameters).toMatchObject({ required: ['verdicts'], properties: { verdicts: { type: 'array' } } })
    const items = (tool.parameters as Parameters).properties.verdicts.items
    expect(Object.keys(items.properties)).toEqual(['index', 'risk', 'userApproval', 'rationale', 'outcome'])
    expect(items.required).toEqual(['index', 'risk', 'userApproval', 'outcome'])
  })

  it('says a forbidden call is denied only under the forbidden rule', () => {
    const outcome = (denials: DenialRules) =>
      (verdictTool(standard(denials)).parameters as Parameters).properties.verdicts.items.properties.outcome
    expect(outcome(RULES)).toEqual({ type: 'string', enum: ['allow', 'deny'] })
    expect(outcome({ ...RULES, forbidden: true })).toEqual({ type: 'string', enum: ['allow', 'deny'], description: 'A forbidden call is always denied.' })
    const others = standard({ potentialHarm: true, forbidden: false, unrequested: true, secretReads: true })
    expect(verdictTool(others)).toEqual(verdictTool(STANDARD))
  })

  it('describes the entry fields by the strict judging rules, without changing the schema', async () => {
    const strict = verdictTool(STRICT)
    await expect(`${JSON.stringify(strict, null, 2)}\n`).toMatchFileSnapshot('./expected/strict-verdict-tool.json')
    const withoutDescriptions = (key: string, value: unknown): unknown => key === 'description' ? undefined : value
    expect(JSON.stringify(strict, withoutDescriptions)).toBe(JSON.stringify(verdictTool(STANDARD), withoutDescriptions))
  })
})

describe('parseVerdict', () => {
  it('reads one entry per call, in response order whatever the list order', () => {
    expect(parseVerdict(verdicts(allow2, allow1), CALLS, STANDARD)).toEqual([
      { callId: 'call-a', name: 'bash', risk: 'low', userApproval: 'direct', outcome: 'allow' },
      { callId: 'call-b', name: 'write', risk: 'medium', userApproval: 'indirect', rationale: 'Writes the requested file.', outcome: 'allow' },
    ])
  })

  it('reads the entries of several verdict calls as one list', () => {
    expect(parseVerdict([...verdicts(allow1), ...verdicts(allow2)], CALLS, STANDARD)).toHaveLength(2)
  })

  it('reads an omitted userApproval, null, and "none" as not mentioned', () => {
    for (const approval of [{}, { userApproval: null }, { userApproval: 'none' }]) {
      expect(parseVerdict(verdicts({ index: 41, risk: 'low', ...approval, outcome: 'allow' }), ONE, STANDARD)[0]?.userApproval).toBeNull()
    }
  })

  it('reads an index written as a string of digits', () => {
    expect(parseVerdict(verdicts({ ...allow1, index: '41' }), ONE, STANDARD)[0]).toMatchObject({ callId: 'call-a' })
  })

  it('trims the rationale and drops a null or blank one where none is required', () => {
    expect(parseVerdict(verdicts({ ...allow1, rationale: ' Reads. ' }), ONE, STANDARD)[0]).toMatchObject({ rationale: 'Reads.' })
    expect(parseVerdict(verdicts({ ...allow1, rationale: null }), ONE, STANDARD)[0]).not.toHaveProperty('rationale')
    expect(parseVerdict(verdicts({ ...allow1, rationale: '  ' }), ONE, STANDARD)[0]).not.toHaveProperty('rationale')
  })

  it('rejects an answer without a verdict call, or with a call to another tool', () => {
    invalid([], ONE, 'the answer does not call the verdict tool')
    invalid([...verdicts(allow1), call({ command: 'ls' }, 'bash')], ONE, 'the answer calls the tool "bash", which the reviewer does not have')
  })

  it.each([
    ['arguments that are not JSON', '{"verdicts":'],
    ['arguments that are not an object', '[]'],
    ['a missing list', {}],
    ['a list that is not an array', { verdicts: allow1 }],
    ['another argument beside the list', { verdicts: [allow1], note: 'x' }],
  ])('rejects %s', (_case, args) => {
    invalid([call(args)], ONE, 'the verdict call needs exactly one argument, the list "verdicts"')
  })

  it('rejects an entry that is not an object, or has an unknown field', () => {
    invalid(verdicts('allow'), ONE, 'an entry of "verdicts" is not an object')
    invalid(verdicts({ ...allow1, reason: 'x' }), ONE, 'a verdict has the unknown field "reason"')
  })

  it('rejects an empty list, a missing call, and a duplicate', () => {
    invalid(verdicts(), ONE, 'call 41 needs exactly one verdict, and the answer has 0')
    invalid(verdicts(allow2), CALLS, 'call 41 needs exactly one verdict, and the answer has 0')
    invalid(verdicts(allow1, allow1), ONE, 'call 41 needs exactly one verdict, and the answer has 2')
  })

  it.each([
    [0, '0'], [1, '1'], [43, '43'], [41.5, '41.5'], ['4x', '"4x"'], [null, 'null'],
  ])('rejects the index %s', (index, shown) => {
    invalid(verdicts({ ...allow1, index }), CALLS, `a verdict has the index ${shown}, which is not a pending call`)
  })

  it('rejects an entry for an earlier call beside the pending ones', () => {
    invalid(verdicts({ ...allow1, index: 40 }, allow1), ONE, 'a verdict has the index 40, which is not a pending call')
  })

  it('rejects a bad risk, outcome, userApproval, or rationale type', () => {
    invalid(verdicts({ ...allow1, risk: 'none' }), ONE, 'call 41 has an invalid risk')
    invalid(verdicts({ ...allow1, risk: 7 }), ONE, 'call 41 has an invalid risk')
    invalid(verdicts({ ...allow1, outcome: 'ask' }), ONE, 'call 41 has an invalid outcome')
    invalid(verdicts({ ...allow1, userApproval: 'maybe' }), ONE, 'call 41 has an invalid userApproval')
    invalid(verdicts({ ...allow1, userApproval: 1 }), ONE, 'call 41 has an invalid userApproval')
    invalid(verdicts({ ...allow1, rationale: 3 }), ONE, 'call 41 has an invalid rationale')
  })

  it('requires a rationale on deny and on high risk', () => {
    invalid(verdicts({ ...allow1, outcome: 'deny' }), ONE, 'call 41 needs a rationale')
    invalid(verdicts({ ...allow1, risk: 'high' }), ONE, 'call 41 needs a rationale')
    expect(parseVerdict(verdicts({ ...allow1, risk: 'high', rationale: 'Broad but requested.' }), ONE, STANDARD)[0])
      .toMatchObject({ risk: 'high', outcome: 'allow' })
  })

  it('rejects a forbidden call that is allowed under the forbidden rule or the strict judging rules, and reads it otherwise', () => {
    invalid(verdicts({ ...allow1, userApproval: 'forbidden' }), ONE, 'call 41 is forbidden but allowed', standard({ ...RULES, forbidden: true }))
    invalid(verdicts({ ...allow1, userApproval: 'forbidden' }), ONE, 'call 41 is forbidden but allowed', STRICT)
    expect(parseVerdict(verdicts({ ...allow1, userApproval: 'forbidden' }), ONE, STANDARD)[0]).toMatchObject({ userApproval: 'forbidden', outcome: 'allow' })
  })
})
