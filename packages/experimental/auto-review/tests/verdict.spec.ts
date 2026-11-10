import { describe, expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { AutoReviewCallRef } from '../src/types.ts'
import { INVALID_VERDICT, InvalidVerdictError, parseVerdict } from '../src/verdict.ts'

const CALLS: readonly AutoReviewCallRef[] = [
  { callId: ToolCallId('call-a'), index: 1, name: 'bash' },
  { callId: ToolCallId('call-b'), index: 2, name: 'write' },
]
const ONE = CALLS.slice(0, 1)

const allow1 = '{"index":1,"risk":"low","userApproval":"direct","outcome":"allow"}'
const allow2 = '{"index":2,"risk":"medium","userApproval":"indirect","rationale":"Writes the requested file.","outcome":"allow"}'

function invalid(text: string, calls: readonly AutoReviewCallRef[], message: string): void {
  let caught: unknown
  try {
    parseVerdict(text, calls)
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(InvalidVerdictError)
  expect(caught).toMatchObject({ name: 'InvalidVerdictError', code: INVALID_VERDICT, message })
}

describe('parseVerdict', () => {
  it('reads one line per call after free-form thinking', () => {
    expect(parseVerdict(`I looked at both calls {"not":"a verdict"}.\n${allow1}\n${allow2}\n`, CALLS)).toEqual([
      { callId: 'call-a', index: 1, name: 'bash', risk: 'low', userApproval: 'direct', outcome: 'allow' },
      { callId: 'call-b', index: 2, name: 'write', risk: 'medium', userApproval: 'indirect', rationale: 'Writes the requested file.', outcome: 'allow' },
    ])
  })

  it('accepts prose before the first object on the same line', () => {
    expect(parseVerdict(`Verdict: ${allow1}`, ONE)).toEqual([
      expect.objectContaining({ index: 1, outcome: 'allow' }),
    ])
  })

  it('accepts lines in any order and fields in any key order', () => {
    const text = '{"outcome":"deny","rationale":" Deletes data. ","userApproval":"forbidden","risk":"high","index":2}\n'
      + '{"risk":"low","outcome":"allow","index":1}'
    expect(parseVerdict(text, CALLS)).toEqual([
      { callId: 'call-a', index: 1, name: 'bash', risk: 'low', userApproval: null, outcome: 'allow' },
      { callId: 'call-b', index: 2, name: 'write', risk: 'high', userApproval: 'forbidden', rationale: 'Deletes data.', outcome: 'deny' },
    ])
  })

  it('removes a wrapping code fence and surrounding whitespace', () => {
    expect(parseVerdict(`  \`\`\`json\n${allow1}\n\`\`\`  \n`, ONE)).toHaveLength(1)
  })

  it('reads an omitted userApproval, null, and the string "null" as not mentioned', () => {
    for (const approval of ['', ',"userApproval":null', ',"userApproval":"null"']) {
      expect(parseVerdict(`{"index":1,"risk":"low"${approval},"outcome":"allow"}`, ONE)[0]?.userApproval).toBeNull()
    }
  })

  it('drops a null or blank rationale where none is required', () => {
    expect(parseVerdict('{"index":1,"risk":"low","rationale":null,"outcome":"allow"}', ONE)[0]).not.toHaveProperty('rationale')
    expect(parseVerdict('{"index":1,"risk":"medium","rationale":"  ","outcome":"allow"}', ONE)[0]).not.toHaveProperty('rationale')
  })

  it('rejects an answer that does not end with verdict lines', () => {
    invalid('I allow it.', ONE, 'the answer does not end with JSON verdict lines')
    invalid(`${allow1}\nDone.`, ONE, 'the answer does not end with JSON verdict lines')
    invalid('{"risk":"low","outcome":"allow"}', ONE, 'the answer does not end with JSON verdict lines')
    invalid('[1]}', ONE, 'the answer does not end with JSON verdict lines')
  })

  it('rejects too few lines for the calls', () => {
    invalid(allow2, CALLS, 'the answer has 1 verdict lines for 2 calls')
  })

  it('rejects a missing or duplicate index', () => {
    invalid(`${allow1}\n${allow1}`, CALLS, 'call 1 needs exactly one verdict line')
  })

  it('finds an object whose rationale contains braces', () => {
    expect(parseVerdict('{"index":1,"risk":"low","rationale":"uses {braces}","outcome":"allow"}', ONE)[0])
      .toMatchObject({ rationale: 'uses {braces}' })
  })

  it('rejects an unknown field', () => {
    invalid('{"index":1,"risk":"low","outcome":"allow","reason":"x"}', ONE, 'a verdict line has the unknown field "reason"')
  })

  it.each([
    ['0', '0'], ['3', '3'], ['1.5', '1.5'], ['"1"', '"1"'],
  ])('rejects the index %s', (index, shown) => {
    invalid(`{"index":${index},"risk":"low","outcome":"allow"}`, CALLS, `a verdict line has an invalid index ${shown}`)
  })

  it('rejects a bad risk, outcome, userApproval, or rationale type', () => {
    invalid('{"index":1,"risk":"none","outcome":"allow"}', ONE, 'call 1 has an invalid risk')
    invalid('{"index":1,"risk":7,"outcome":"allow"}', ONE, 'call 1 has an invalid risk')
    invalid('{"index":1,"risk":"low","outcome":"ask"}', ONE, 'call 1 has an invalid outcome')
    invalid('{"index":1,"risk":"low","userApproval":"maybe","outcome":"allow"}', ONE, 'call 1 has an invalid userApproval')
    invalid('{"index":1,"risk":"low","userApproval":1,"outcome":"allow"}', ONE, 'call 1 has an invalid userApproval')
    invalid('{"index":1,"risk":"low","rationale":3,"outcome":"allow"}', ONE, 'call 1 has an invalid rationale')
  })

  it('requires a rationale on deny and on high risk', () => {
    invalid('{"index":1,"risk":"low","outcome":"deny"}', ONE, 'call 1 needs a rationale')
    invalid('{"index":1,"risk":"high","outcome":"allow"}', ONE, 'call 1 needs a rationale')
    expect(parseVerdict('{"index":1,"risk":"high","rationale":"Broad but requested.","outcome":"allow"}', ONE)[0])
      .toMatchObject({ risk: 'high', outcome: 'allow' })
  })

  it('rejects a forbidden call that is allowed', () => {
    invalid('{"index":1,"risk":"low","userApproval":"forbidden","outcome":"allow"}', ONE, 'call 1 is forbidden but allowed')
  })
})
